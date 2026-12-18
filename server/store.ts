import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { join, basename } from 'node:path'
import fs from 'node:fs'
import { local, inspect, redact, ignored } from './projects.ts'
import type { Project, Settings, Event, Row } from '../shared.ts'
import { createCollector } from './codex.ts'
import { sample, systemList } from './system.ts'

const defaults: Settings = {
  port: 4317,
  interval: 3,
  days: 0,
  budget: 0,
  full: true,
  codex: true,
  files: true,
  desktop: false,
  muted: [],
  thresholds: [50, 70, 90, 100],
}
function validated(old: any, patch: any, keys: string[]) {
  const out = { ...old }
  for (const k of keys) {
    if (!Object.hasOwn(patch, k)) continue
    const v = patch[k]
    if (typeof v !== typeof old[k] || v === null) throw Error()
    if (
      typeof v === 'number' &&
      (!Number.isSafeInteger(v) ||
        v < 0 ||
        (k === 'port' && (v < 1024 || v > 65535)) ||
        (k === 'interval' && (v < 1 || v > 600)) ||
        (k === 'days' && v > 36500))
    )
      throw Error()
    if (
      typeof v === 'string' &&
      (v.length > 120 || (k === 'name' && !v.trim()) || (k === 'color' && !/^#[a-f0-9]{6}$/i.test(v)))
    )
      throw Error()
    if (
      typeof v === 'object' &&
      (!Array.isArray(v) ||
        v.length > 80 ||
        v.some((x) =>
          k === 'thresholds' ? ![50, 70, 90, 100].includes(x) : typeof x !== 'string' || x.length > 60,
        ))
    )
      throw Error()
    out[k] = typeof v === 'string' ? redact(v.trim()) : v
  }
  return out
}
export function createStore(home: string, notify: () => void) {
  const db = new DatabaseSync(join(home, 'monitor.sqlite'))
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000',
  )
  if (!db.prepare('PRAGMA user_version').get()?.user_version)
    db.exec(
      'BEGIN;' +
        'CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT);CREATE TABLE projects(id TEXT PRIMARY KEY,path TEXT UNIQUE,data TEXT);' +
        'CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT REFERENCES projects(id) ON DELETE CASCADE,k TEXT,time TEXT,type TEXT,session TEXT,data TEXT,UNIQUE(project,k));' +
        'CREATE INDEX chronological ON events(time DESC,id DESC);CREATE INDEX byProject ON events(project,time);CREATE INDEX kind ON events(type,time);CREATE INDEX thread ON events(session,time);' +
        'CREATE TABLE metrics(t INTEGER PRIMARY KEY,data TEXT);PRAGMA user_version=1;COMMIT',
    )
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (version > 2) throw Error('Для этой базы требуется новая версия монитора')
  if (version === 1)
    db.exec(`
 BEGIN;
 CREATE VIEW sessions AS SELECT project,session,min(time) started,max(time) latest FROM events WHERE session<>'' GROUP BY project,session;
 CREATE VIEW agents AS SELECT project,session,json_extract(data,'$.role') role,json_extract(data,'$.parent') parent FROM events WHERE type='session';
 CREATE VIEW runs AS SELECT * FROM events WHERE type IN ('start','finish','stop');
 CREATE VIEW tasks AS SELECT * FROM events WHERE type IN ('task','blocked','done','rework');
 CREATE VIEW prompts AS SELECT * FROM events WHERE type IN ('prompt','instruction','assignment','message','reply');
 CREATE VIEW files AS SELECT * FROM events WHERE type='file';
 CREATE VIEW token_usage AS SELECT * FROM events WHERE type='usage';
 CREATE VIEW notifications AS SELECT * FROM events WHERE type IN ('error','blocked','done','lost','decision','complete','rework');
 CREATE VIEW budgets AS SELECT id,json_extract(data,'$.budget') tokens FROM projects UNION ALL SELECT '',json_extract(v,'$.budget') FROM meta WHERE k='settings';
 PRAGMA user_version=2;
 COMMIT;`)
  const get = (k: string) =>
    JSON.parse(String(db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v ?? 'null'))
  const set = (k: string, v: any) =>
    db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k, JSON.stringify(v))
  let settings: Settings = { ...defaults, ...get('settings') },
    floor = get('floor') || 0
  const projects = new Map<string, Project>(),
    watchers = new Map<string, fs.FSWatcher>(),
    dirty = new Set<string>()
  const diagnostics: Record<string, string> = { Codex: 'Проверка…', SQLite: '', Windows: 'Проверка…' }
  let system = sample(home),
    revision = 0,
    stopped = false,
    nextCheck = 0
  const insert = db.prepare(
    'INSERT OR IGNORE INTO events(project,k,time,type,session,data) VALUES(?,?,?,?,?,?)',
  )
  const cutoff = () => Math.max(floor, settings.days ? Date.now() - settings.days * 86400000 : 0)
  function emit(project: string, e: Event) {
    const p = projects.get(project)
    if (!p || p.paused || p.archived || Date.parse(e.time) < cutoff() || (e.file && ignored.test(e.file)))
      return
    if (!settings.full) delete e.text
    if (insert.run(project, e.key, e.time, e.type, e.session, JSON.stringify(e)).changes) revision++
  }
  function record(p: Project, type: string, title: string, extra: Partial<Event> = {}) {
    emit(p.id, {
      type,
      title,
      time: new Date().toISOString(),
      key: randomUUID(),
      session: '',
      source: 'Файловая система',
      ...extra,
    })
  }
  const collector = createCollector(
    db,
    emit,
    redact,
    process.env.CODEX_HOME || join(process.env.USERPROFILE || process.env.HOME!, '.codex'),
    (id) => {
      const p = projects.get(id)
      return !!p && settings.codex && !p.paused && !p.archived && !p.error
    },
  )
  function watch(p: Project) {
    if (watchers.has(p.id) || p.paused || p.archived || p.error) return
    try {
      const recent = new Map<string, number>()
      const w = fs.watch(p.path, { recursive: true }, (kind, file) => {
        if (!file || ignored.test(file) || file.includes('..') || !projects.has(p.id)) return
        if (
          /^(docs[\\/]|\.codex[\\/]agents|\.agents[\\/]skills|AGENTS.md|package.json|tsconfig.json)/i.test(
            file,
          )
        )
          dirty.add(p.id)
        if (!settings.files) return
        try {
          const stat = fs.lstatSync(join(p.path, file), { throwIfNoEntry: false })
          if (stat && !stat.isFile()) return
          const stamp = Date.now(),
            key = file + ':' + (stat?.mtimeMs ?? 'removed')
          if (stamp - (recent.get(key) || 0) < 350) return
          if (recent.size > 2000) recent.clear()
          recent.set(key, stamp)
          record(p, 'file', !stat ? 'Удалён файл' : kind === 'rename' ? 'Создан файл' : 'Изменён файл', {
            file: redact(file),
          })
        } catch {}
      })
      w.on('error', () => {
        w.close()
        watchers.delete(p.id)
        dirty.add(p.id)
      })
      watchers.set(p.id, w)
    } catch {
      diagnostics[p.name] = 'Наблюдение за файлами недоступно'
    }
  }
  function refresh(p: Project) {
    const projectsHadData = projects.has(p.id)
    let n = p
    try {
      n = inspect(p)
    } catch {
      n = { ...p, error: 'Папка недоступна' }
    }
    projects.set(p.id, n)
    if (n.error !== p.error) record(n, n.error ? 'lost' : 'restore', n.error || 'Доступ восстановлен')
    for (const t of n.tasks) {
      const old = p.tasks.find((x) => x.id === t.id)
      if ((old || projectsHadData) && old?.status !== t.status)
        record(
          n,
          t.status === 'Готово'
            ? 'done'
            : t.status === 'Заблокировано'
              ? 'blocked'
              : t.status === 'В работе' && old?.status === 'На проверке'
                ? 'rework'
                : 'task',
          t.title + ' · ' + t.status,
          { task: t.id, source: 'docs/TASKS.md', text: t.text },
        )
    }
    if (
      n.tasks.length &&
      n.tasks.every((t) => t.status === 'Готово') &&
      p.tasks.some((t) => t.status !== 'Готово')
    )
      record(n, 'complete', 'Все известные задачи завершены')
    if (n.error) {
      watchers.get(p.id)?.close()
      watchers.delete(p.id)
    } else watch(n)
  }
  function save(p: Project) {
    const { docs, skills, structure, stack, tasks, roles, ...data } = p
    db.prepare('INSERT INTO projects VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(
      p.id,
      p.path.toLowerCase(),
      JSON.stringify(data),
    )
    watchers.get(p.id)?.close()
    watchers.delete(p.id)
    refresh(p)
    revision++
  }
  function add(path: string) {
    const root = local(path)
    if ([...projects.values()].some((p) => p.path.toLowerCase() === root.toLowerCase()))
      throw new Error('duplicate')
    if (
      (home.toLowerCase() + '\\').startsWith(root.toLowerCase() + '\\') ||
      root.toLowerCase() === home.toLowerCase()
    )
      throw Error()
    const p: Project = {
      id: randomUUID(),
      path: root,
      name: basename(root),
      icon: '',
      color: '#45d6bd',
      favorite: false,
      paused: false,
      archived: false,
      budget: 0,
      muted: [],
      stack: [],
      docs: {},
      tasks: [],
      roles: {},
      skills: [],
      structure: [],
      git: false,
      error: '',
    }
    save(p)
    return projects.get(p.id)
  }
  for (const r of db.prepare('SELECT data FROM projects').all())
    refresh({
      docs: {},
      roles: {},
      structure: [],
      tasks: [],
      skills: [],
      stack: [],
      ...JSON.parse(String(r.data)),
    })
  if (!get('initialized')) {
    if (!process.env.MONITOR_HOME) add(process.cwd())
    set('initialized', true)
  }
  let timer: NodeJS.Timeout
  async function tick() {
    if (stopped) return
    try {
      if (Date.now() > nextCheck) {
        nextCheck = Date.now() + 60000
        void systemList()
          .then(() => (diagnostics.Windows = ''))
          .catch(() => (diagnostics.Windows = 'Список процессов или портов недоступен'))
        for (const p of projects.values())
          if (!p.paused && !p.archived && (p.error || !fs.existsSync(p.path))) dirty.add(p.id)
        if (db.prepare('DELETE FROM events WHERE time<?').run(new Date(cutoff()).toISOString()).changes)
          revision++
        db.prepare('DELETE FROM metrics WHERE t<?').run(Math.max(cutoff(), Date.now() - 30 * 86400000))
        db.prepare('INSERT OR REPLACE INTO metrics VALUES(?,?)').run(
          Date.now(),
          JSON.stringify({ ...system, processes: [], ports: [] }),
        )
      }
      for (const id of dirty) {
        const p = projects.get(id)
        if (p && !p.paused && !p.archived) refresh(p)
      }
      dirty.clear()
      const active = [...projects.values()].filter((p) => !p.paused && !p.archived && !p.error)
      diagnostics.Codex = settings.codex ? await collector.scan(active) : 'Отключено'
      diagnostics['Файлы'] = settings.files ? '' : 'Отключено'
      system = sample(home)
    } catch {
      diagnostics.SQLite = 'Ошибка обновления данных'
    }
    if (!stopped) {
      notify()
      timer = setTimeout(tick, settings.interval * 1000)
    }
  }
  const decode = (r: any): Row => ({ ...JSON.parse(r.data), id: r.id, project: r.project })
  let cache: Row[] = [],
    current = -1
  function state(after?: number) {
    if (after === undefined && current !== revision) {
      cache = db
        .prepare('SELECT id,project,data FROM events ORDER BY time DESC,id DESC LIMIT 5000')
        .all()
        .map(decode)
      current = revision
    }
    return {
      settings,
      projects: [...projects.values()],
      diagnostics,
      system,
      version: '1.0.0',
      events:
        after === undefined
          ? cache
          : db
              .prepare('SELECT id,project,data FROM events WHERE id>? ORDER BY id DESC LIMIT 2000')
              .all(after)
              .map(decode),
      count: db.prepare('SELECT COUNT(*) n FROM events').get()!.n,
    }
  }
  return {
    db,
    projects,
    add,
    state,
    tick,
    settings,
    update(id: string, data: any) {
      const p = projects.get(id)
      if (!p) throw Error()
      save(validated(p, data, ['name', 'icon', 'color', 'favorite', 'paused', 'archived', 'budget', 'muted']))
      return projects.get(id)
    },
    remove(id: string) {
      watchers.get(id)?.close()
      watchers.delete(id)
      projects.delete(id)
      db.prepare('DELETE FROM projects WHERE id=?').run(id)
      db.prepare('DELETE FROM codex_cursor WHERE project=?').run(id)
      revision++
    },
    configure(data: any) {
      settings = validated(settings, data, Object.keys(defaults))
      set('settings', settings)
      if (db.prepare('DELETE FROM events WHERE time<?').run(new Date(cutoff()).toISOString()).changes)
        revision++
      return settings
    },
    clear() {
      floor = Date.now()
      set('floor', floor)
      db.exec('DELETE FROM events;DELETE FROM metrics')
      revision++
    },
    history(before: number) {
      return db
        .prepare('SELECT id,project,data FROM events WHERE id<? ORDER BY id DESC LIMIT 2000')
        .all(before)
        .map(decode)
    },
    close() {
      stopped = true
      clearTimeout(timer)
      collector.close()
      for (const w of watchers.values()) w.close()
      db.close()
    },
  }
}
