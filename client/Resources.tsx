import { isKimiEvent } from './executionModels'
import React, { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Activity, CalendarDays, Cpu, Database, HardDrive, MemoryStick, Sparkles } from 'lucide-react'
import type { Row } from '../shared'
import type { Props } from './contract'
import { codexWindowName } from './format'
import './resources.css'

type Usage = NonNullable<Row['usage']>
const fmt = (n?: number) => (n == null ? '—' : n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }))
const pct = (n?: number) => (n == null ? '—' : fmt(n) + ' %')
const date = (ms: number) => new Date(ms).toLocaleString('ru-RU')
const duration = (ms?: number) =>
  ms == null
    ? '—'
    : ms < 60000
      ? fmt(ms / 1000) + ' с'
      : ms < 3600000
        ? fmt(ms / 60000) + ' мин'
        : fmt(ms / 3600000) + ' ч'
const dateInput = (d: Date) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
const periods = [
  'Сегодня',
  'Вчера',
  'Последние 7 дней',
  'Последние 30 дней',
  'Текущий месяц',
  'Текущая сессия',
  'Свой период',
  'Всё время',
]
const dimensions = ['Проекты', 'Агенты', 'Модели', 'Сессии', 'Чаты', 'Задачи', 'Режимы']
const measures = ['Токены', 'Вход и выход', 'Доля кеша', 'Активные агенты', 'Длительность задач', 'Доработки']
const unknown = 'Нет привязки'
const usageKeys = ['total', 'input', 'output', 'cached', 'reasoning', 'write'] as const
function add(u: Usage, r: Row) {
  for (const k of usageKeys) {
    const n = r.usage?.[k]
    if (n != null) u[k] = (u[k] ?? 0) + n
  }
}
function ratio(u: Usage) {
  return u.input && u.cached != null ? (100 * u.cached) / u.input : undefined
}
function boundaries(period: string, from: string, to: string) {
  const d = new Date()
  const day = (delta: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta).getTime()
  switch (period) {
    case 'Сегодня':
      return [day(0), day(1)]
    case 'Вчера':
      return [day(-1), day(0)]
    case 'Последние 7 дней':
      return [day(-6), day(1)]
    case 'Последние 30 дней':
      return [day(-29), day(1)]
    case 'Текущий месяц':
      return [new Date(d.getFullYear(), d.getMonth(), 1).getTime(), day(1)]
    case 'Свой период': {
      const end = new Date(to + 'T00:00:00')
      return [Date.parse(from + 'T00:00:00'), end.setDate(end.getDate() + 1)]
    }
    default:
      return [0, Infinity]
  }
}

function analyze(rows: Row[], all: Row[], dimension: string, projects: Props['projects']) {
  const names = new Map(projects.map((p) => [p.id, p.name]))
  const parents = new Map<string, string>(),
    modes = new Map<string, string>()
  for (const r of all) {
    if (r.documented?.mode) modes.set(r.session, r.documented.mode)
    if (r.parent) parents.set(r.session, r.parent)
    if (r.type === 'prompt') {
      const m = r.text?.match(/^\s*(ECO|MAX|STANDARD)\b/i)
      if (m) modes.set(r.session, m[1].toUpperCase())
    }
  }
  function root(session: string) {
    const seen = new Set<string>()
    while (parents.has(session) && !seen.has(session)) {
      seen.add(session)
      session = parents.get(session)!
    }
    return session
  }
  const taskKey = (r: Row) => r.project + '/' + r.task
  const groups = new Map<string, { key: string; label: string; row: Row; usage: Usage }>()
  const tasks = new Map<string, Usage>(),
    starts = new Map<string, number>(),
    spans = new Map<number, number>()
  const edits = new Set<string>(),
    fixed = new Set<string>(),
    repeated = new Map<string, Set<string>>()
  const totals: Usage = {},
    cacheBase: Usage = {}
  const samples: number[] = []
  let reworks = 0,
    repair: number | undefined
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i],
      t = taskKey(r)
    if (r.task) {
      if (r.type === 'task' && r.title.endsWith('· В работе') && !starts.has(t))
        starts.set(t, Date.parse(r.time))
      if (r.type === 'rework') {
        reworks++
        edits.add(t)
      }
      if (r.type === 'done') {
        if (starts.has(t)) spans.set(r.id, Date.parse(r.time) - starts.get(t)!)
        starts.delete(t)
        edits.delete(t)
        fixed.add(t)
      }
      if (r.type === 'assignment') {
        const s = repeated.get(t) ?? new Set<string>()
        s.add(r.session)
        repeated.set(t, s)
      }
    }
    if (!r.usage) continue
    add(totals, r)
    if (r.usage.cached != null && r.usage.input != null) add(cacheBase, r)
    if (r.usage.total != null) samples.push(r.usage.total)
    if (r.task) {
      const u = tasks.get(t) ?? {}
      add(u, r)
      tasks.set(t, u)
      if (edits.has(t) && r.usage.total != null) repair = (repair ?? 0) + r.usage.total
    }
    const name = names.get(r.project) ?? 'Проект'
    const chat = root(r.session)
    const [key, label] = (
      {
        Проекты: [r.project, name],
        Агенты: [r.session, (r.name || r.role || 'Руководитель') + ' · ' + r.session.slice(-6)],
        Модели: [r.model || unknown, r.model || unknown],
        Сессии: [r.session, r.session],
        Чаты: [chat, chat],
        Задачи: r.task ? [t, r.task + ' · ' + name] : [unknown, unknown],
        Режимы: [modes.get(chat) || unknown, modes.get(chat) || unknown],
      } as Record<string, string[]>
    )[dimension]
    const group = groups.get(key) ?? { key, label, row: r, usage: {} }
    add(group.usage, r)
    groups.set(key, group)
  }
  const mean = (values: number[]) =>
    values.length ? values.reduce((a, b) => a + b) / values.length : undefined
  const taskTotals = [...tasks.values()].flatMap((u) => (u.total == null ? [] : [u.total]))
  const hints: string[] = []
  const duplicate = [...repeated].filter(([, s]) => s.size > 1)
  if (duplicate.length)
    hints.push(
      'Одинаковые ID поручений в разных сессиях (' +
        duplicate.length +
        '). Возможна параллельная работа над одной задачей.',
    )
  const median = samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]
  if (samples.length >= 10 && median > 0 && samples.at(-1)! > median * 3)
    hints.push(
      'Пиковый расход за ответ превышает медиану более чем втрое (' +
        fmt(samples.at(-1)) +
        ' против ' +
        fmt(median) +
        ').',
    )
  if (reworks >= 3 && reworks > fixed.size)
    hints.push('Возвратов больше, чем закрытых задач. Проверьте критерии приёмки.')
  return {
    totals,
    cache: ratio(cacheBase),
    spans,
    reworks,
    repair,
    hints,
    avgTime: mean([...spans.values()]),
    avgTokens: mean(taskTotals),
    groups: [...groups.values()].sort((a, b) => (b.usage.total ?? -1) - (a.usage.total ?? -1)),
  }
}

function Chart({ rows, spans }: { rows: Row[]; spans: Map<number, number> }) {
  const [measure, setMeasure] = useState(measures[0])
  const data = useMemo(() => {
    if (!rows.length) return []
    const min = Date.parse(rows.at(-1)!.time),
      max = Date.parse(rows[0].time)
    const step =
      [60000, 300000, 900000, 3600000, 21600000, 86400000, 604800000, 2592000000].find(
        (n) => (max - min) / n <= 45,
      ) ?? Math.ceil((max - min) / 45)
    const start = Math.floor(min / step) * step
    const buckets = Array.from({ length: Math.floor((max - start) / step) + 1 }, (_, i) => ({
      time: start + step * i,
      u: {} as Usage,
      cache: {} as Usage,
      agents: new Set<string>(),
      duration: [] as number[],
      reworks: 0,
    }))
    for (const r of rows) {
      const b = buckets[Math.floor((Date.parse(r.time) - start) / step)]
      add(b.u, r)
      if (r.usage?.cached != null && r.usage.input != null) add(b.cache, r)
      if (r.session && r.type !== 'limits') b.agents.add(r.session)
      if (spans.has(r.id)) b.duration.push(spans.get(r.id)!)
      if (r.type === 'rework') b.reworks++
    }
    return buckets.map((b) => ({
      time: b.time,
      label: new Date(b.time).toLocaleString(
        'ru-RU',
        step >= 86400000
          ? { day: '2-digit', month: '2-digit' }
          : {
              hour: '2-digit',
              minute: '2-digit',
              ...(max - min >= 86400000 ? { day: '2-digit', month: '2-digit' } : {}),
            },
      ),
      Токены: b.u.total,
      Входящие: b.u.input,
      Исходящие: b.u.output,
      'Кеш, %': ratio(b.cache),
      Агенты: b.agents.size,
      'Среднее, мин': b.duration.length
        ? b.duration.reduce((a, b) => a + b) / 60000 / b.duration.length
        : undefined,
      Доработки: b.reworks,
    }))
  }, [rows, spans])
  const keys = [
    ['Токены'],
    ['Входящие', 'Исходящие'],
    ['Кеш, %'],
    ['Агенты'],
    ['Среднее, мин'],
    ['Доработки'],
  ][measures.indexOf(measure)]
  const available = data.some((b) => keys.some((k) => b[k as keyof typeof b] != null))
  return (
    <section className="panel rs-chart">
      <div className="rs-line">
        <h2>Динамика</h2>
        <select aria-label="Показатель графика" value={measure} onChange={(e) => setMeasure(e.target.value)}>
          {measures.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      {available ? (
        <>
          <div className="rs-plot">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} accessibilityLayer>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
                <XAxis
                  dataKey="time"
                  tickFormatter={(_, i) => data[i]?.label || ''}
                  minTickGap={18}
                  tickLine={false}
                  axisLine={false}
                  stroke="var(--muted)"
                  fontSize={11}
                />
                <YAxis
                  width={53}
                  tickFormatter={(n) => Number(n).toLocaleString('ru-RU', { notation: 'compact' })}
                  tickLine={false}
                  axisLine={false}
                  stroke="var(--muted)"
                  fontSize={11}
                />
                <Tooltip
                  cursor={{ fill: 'var(--panel2)' }}
                  labelFormatter={(v) => date(Number(v))}
                  formatter={(v) => fmt(Number(v))}
                  contentStyle={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                  }}
                />
                {keys.map((k, i) => (
                  <Bar
                    key={k}
                    dataKey={k}
                    stackId="usage"
                    isAnimationActive={false}
                    fill={i ? 'var(--blue)' : 'var(--accent)'}
                    maxBarSize={42}
                    radius={[3, 3, 0, 0]}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <small className="muted">
            {
              [
                'Сообщённые облачные токены Codex, Kimi и OpenCode',
                'Бирюзовый — входящие, синий — исходящие',
                'Кешированные входящие / все входящие с данными о кеше',
                'Уникальные сессии с событиями в интервале',
                'От «В работе» до «Готово» в пределах периода',
                'Из «На проверке» обратно в «В работе»',
              ][measures.indexOf(measure)]
            }
          </small>
        </>
      ) : (
        <div className="empty">Нет измерений за период</div>
      )}
    </section>
  )
}

function Limits({ row, total }: { row?: Pick<Row, 'time' | 'limits'>; total?: number }) {
  const l = row?.limits
  return (
    <section className="panel rs-limits">
      <div className="rs-line">
        <h2>Лимиты подписки</h2>
        <span className="badge">{l?.plan_type || 'Тариф неизвестен'}</span>
      </div>
      <div className="rs-line">
        <span>Codex · токены сегодня</span>
        <strong>{fmt(total)}</strong>
      </div>
      {row ? (
        <small className="muted">Снимок Codex · {date(Date.parse(row.time))}</small>
      ) : (
        <p className="muted">Codex не передал данные лимитов.</p>
      )}
      {[l?.primary, l?.secondary].map((w, i) => {
        if (!w) return null
        const reset = w.resets_at * 1000
        return (
          <div key={i} className="rs-window">
            <div className="rs-line">
              <b>{codexWindowName(w.window_minutes, i)}</b>
              <span>{pct(w.used_percent)} использовано</span>
            </div>
            <progress value={w.used_percent} max={100} aria-label="Доля использованного лимита" />
            <small className="muted">
              Остаток {pct(100 - w.used_percent)}
              {reset > 0 &&
                (reset > Date.now()
                  ? ' · сброс через ' + duration(reset - Date.now())
                  : ' · срок снимка истёк')}
            </small>
          </div>
        )
      })}
      <div className="rs-line">
        <span>Доступные кредиты</span>
        <strong>{l?.credits?.balance ?? '—'}</strong>
      </div>
      <small className="muted">Нет данных о списаниях кредитов, платежах и стоимости API.</small>
    </section>
  )
}

export default function Resources({ state, events, projects, go, search }: Props) {
  const [period, setPeriod] = useState(periods[0]),
    [dimension, setDimension] = useState(dimensions[0])
  const [from, setFrom] = useState(dateInput(new Date())),
    [to, setTo] = useState(from)
  const [limit, setLimit] = useState(12)
  const [start, end] = boundaries(period, from, to)
  const current = events.find((e) => e.session)?.session
  const rows = useMemo(
    () =>
      events.filter((r) => {
        const ms = Date.parse(r.time)
        return ms >= start && ms < end && (period !== 'Текущая сессия' || r.session === current)
      }),
    [events, period, start, end, current],
  )
  const info = useMemo(() => analyze(rows, events, dimension, projects), [rows, events, dimension, projects])
  const { totals: u } = info,
    last = rows.find((r) => r.usage)
  const system = state.system
  const kimiHours = new Map<string, number>()
  let kimiRequests = 0,
    kimiStops = 0
  for (const e of events) {
    if (Date.parse(e.time) < new Date().setHours(0, 0, 0, 0)) continue
    if (!isKimiEvent(e)) continue
    if (e.type === 'usage' && e.usage) {
      kimiRequests++
      const hour = e.time.slice(0, 13)
      kimiHours.set(hour, (kimiHours.get(hour) ?? 0) + 1)
    }
    if (e.type === 'error' && /лимит|429|квот|quota|rate/i.test(e.title + ' ' + (e.text || ''))) kimiStops++
  }
  const kimiPeak = Math.max(0, ...kimiHours.values())
  const groups = info.groups.filter((g) => g.label.toLowerCase().includes(search.trim().toLowerCase()))
  const hasDocs = rows.some((r) => r.source === 'docs/TASKS.md')
  const calculated = rows.some((r) => r.usage && r.source?.includes('расчёт'))
  return (
    <div className="stack rs">
      <div className="rs-line">
        <div className="rs-filters">
          <CalendarDays size={16} />
          <select aria-label="Период статистики" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {periods.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          {period === 'Свой период' && (
            <>
              <input
                aria-label="Начало периода"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
              —
              <input
                aria-label="Конец периода"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </>
          )}
          {period === 'Текущая сессия' && <small>Последняя активная · {current || 'нет данных'}</small>}
        </div>
        <small className="muted">
          Облачные отчёты Codex, Kimi и OpenCode ·{' '}
          {calculated ? 'включая разности счётчиков' : 'отчёты об использовании'} ·{' '}
          {fmt(rows.filter((r) => r.usage).length)} записей
        </small>
      </div>
      {!(start < end) && (
        <div className="danger" role="alert">
          Укажите корректные даты начала и окончания.
        </div>
      )}
      {state.events.length < state.count && (
        <div role="status">
          Показана только загруженная часть истории ({fmt(state.events.length)} из {fmt(state.count)}{' '}
          событий).
        </div>
      )}
      <div className="rs-cards">
        {[
          ['Всего токенов', fmt(u.total), 'Сумма поля total_tokens'],
          ['Входящие', fmt(u.input), 'Из кеша · ' + fmt(u.cached)],
          ['Исходящие', fmt(u.output), 'Рассуждения · ' + fmt(u.reasoning)],
          ['Доля кеша', pct(info.cache), 'Запись в кеш · ' + fmt(u.write)],
        ].map(([label, value, note]) => (
          <section className="panel" key={label}>
            <span className="muted">{label}</span>
            <strong>{value}</strong>
            <small className="muted">{note}</small>
          </section>
        ))}
      </div>
      <div className="rs-pair">
        <Chart rows={rows} spans={info.spans} />
        <Limits row={state.codexQuota} total={state.codexTokensToday} />
      </div>
      <section className="panel rs-groups">
        <div className="rs-line">
          <h2>Распределение токенов</h2>
          <select
            aria-label="Группировка"
            value={dimension}
            onChange={(e) => {
              setDimension(e.target.value)
              setLimit(12)
            }}
          >
            {dimensions.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </div>
        {dimension === 'Режимы' && (
          <small className="muted">
            Источник · docs/MONITOR.json или префикс ECO, STANDARD или MAX в заданиях корневого чата.
          </small>
        )}
        {dimension === 'Чаты' && (
          <small className="muted">
            Родительские сессии вместе с дочерними. Каждая запись учитывается один раз.
          </small>
        )}
        {dimension === 'Задачи' && (
          <small className="muted">
            Привязка по ID из поручений или явной связи сессии из docs/MONITOR.json. Расход без ID показан
            отдельно.
          </small>
        )}
        {groups.length === 0 ? (
          <div className="empty">Нет подходящих записей</div>
        ) : (
          <div className="rs-table" role="region" aria-label="Расход по группам" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {[dimension, 'Всего', 'Входящие', 'Исходящие', 'Из кеша', 'Рассуждения', 'Запись кеша'].map(
                    (k) => (
                      <th key={k}>{k}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {groups.slice(0, limit).map((g) => {
                  const link =
                    ['Проекты', 'Задачи', 'Сессии', 'Агенты', 'Чаты'].includes(dimension) && g.key !== unknown
                  return (
                    <tr key={g.key}>
                      <td>
                        {link ? (
                          <button
                            title={g.label}
                            onClick={() =>
                              go(
                                dimension === 'Проекты'
                                  ? 'Проекты'
                                  : dimension === 'Задачи'
                                    ? 'Задачи'
                                    : 'Агенты',
                                g.row.project,
                                dimension === 'Проекты' ? '' : dimension === 'Задачи' ? g.row.task : g.key,
                              )
                            }
                          >
                            {g.label}
                          </button>
                        ) : (
                          g.label
                        )}
                        {u.total != null && u.total > 0 && g.usage.total != null && (
                          <progress
                            value={g.usage.total}
                            max={u.total}
                            title={pct((g.usage.total * 100) / u.total)}
                            aria-label={'Доля ' + g.label}
                          />
                        )}
                      </td>
                      {usageKeys.map((k) => (
                        <td key={k}>{fmt(g.usage[k])}</td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {groups.length > limit && <button onClick={() => setLimit((n) => n + 25)}>Ещё группы</button>}
        <small className="muted">
          Суммы по известным значениям. Кеш входит во входящие, рассуждения — в исходящие. Прочерк означает
          отсутствие данных.
        </small>
        {last && (
          <small className="muted">
            Последний ответ · {date(Date.parse(last.time))} · окно {fmt(last.usage?.window)} · оценка
            контекста по входу {fmt(last.usage?.context)}
          </small>
        )}
      </section>
      <section className="panel rs-groups">
        <h2>Эффективность</h2>
        <div className="rs-cards">
          {[
            ['Токенов на задачу', fmt(info.avgTokens)],
            ['Среднее время задачи', duration(info.avgTime)],
            ['Возвраты', hasDocs ? fmt(info.reworks) : '—'],
            ['Токены при доработке', fmt(info.repair)],
          ].map(([k, v]) => (
            <div key={k}>
              <span className="muted">{k}</span>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
        <small className="muted">
          Расчёт по ID поручений и переходам в TASKS.md за период. После возврата до закрытия ·{' '}
          {pct(info.repair != null && u.total ? (info.repair / u.total) * 100 : undefined)} всех токенов.
          Точное время ожидания и затраты на исправление ошибок неизвестны.
        </small>
        {info.hints.map((s) => (
          <div className="rs-hint" key={s}>
            Гипотеза · {s}
          </div>
        ))}
      </section>
      <section className="panel rs-groups">
        <div className="rs-line">
          <h2>Локальные ресурсы</h2>
          <small className="muted">Сейчас · весь компьютер</small>
        </div>
        <div className="rs-cards">
          <div>
            <Cpu /> CPU<strong>{pct(system.cpu)}</strong>
          </div>
          <div>
            <MemoryStick /> RAM<strong>{pct(system.ram)}</strong>
            <small>из {fmt(system.total / 2 ** 30)} ГиБ</small>
          </div>
          <div>
            <HardDrive /> Свободно на диске БД<strong>{fmt(system.free / 2 ** 30)} ГиБ</strong>
          </div>
          <div>
            <Activity /> Монитор<strong>{pct(system.self)} CPU</strong>
            <small>{fmt(system.rss / 2 ** 20)} МиБ RAM</small>
          </div>
          <div title="Остаток квоты не выводится из числа токенов; показана наблюдаемая активность Kimi за сегодня.">
            <Sparkles /> Kimi · сегодня
            <strong>{kimiRequests ? fmt(kimiRequests) + ' запросов' : '—'}</strong>
            <small>
              {kimiRequests
                ? 'пик ' +
                  fmt(kimiPeak) +
                  '/ч' +
                  (kimiStops ? ' · стопы ' + kimiStops : '') +
                  ' · квоту не сообщает'
                : 'нет данных'}
            </small>
          </div>
          {system.gpus &&
            system.gpus.map((gpu, i) => (
              <div key={i}>
                <span className="muted">GPU {i + 1}</span>
                <strong>{pct(gpu.load)}</strong>
                <small>{gpu.name}</small>
              </div>
            ))}
        </div>
        <div className="rs-pair">
          {[system.processes, system.ports].map((list, i) => (
            <details key={i}>
              <summary>
                {i ? 'Слушающие порты TCP' : 'Процессы разработки'} ·{' '}
                {state.diagnostics.Windows ? '—' : list.length}
              </summary>
              <div className="rs-list">
                {state.diagnostics.Windows || list.join('\n') || 'Записи отсутствуют'}
              </div>
            </details>
          ))}
        </div>
        <small className="muted">
          <Database size={13} /> Метрики Node.js и Windows. Процессы и порты показаны без привязки к проекту.
        </small>
      </section>
    </div>
  )
}
