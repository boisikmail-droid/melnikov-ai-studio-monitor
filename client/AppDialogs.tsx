import type { ReactNode } from 'react'
import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Activity, ArrowUpRight, Bot, FileCode2, Folders, Kanban, X } from 'lucide-react'
import type { State, Project, Row } from '../shared'
import type { Props } from './contract'
import { agents } from './model'
import { stamp } from './format'
import { matchesProject } from './Projects'

const matches = (s: string, q: string) => s.toLowerCase().includes(q.trim().toLowerCase())
const eventText = (e: Row) => [e.title, e.session, e.file, e.name, e.role, e.task, e.text].join(' ')
export type Modal =
  'add' | 'menu' | 'find' | { kind: 'edit' | 'remove'; p: Project } | { kind: 'event'; e: Row }
export type Open = (modal?: Modal) => void
export function Popup({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="veil" />
        <Dialog.Content className="popup stack" aria-describedby={undefined}>
          <div className="row spread">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="icon" aria-label="Закрыть">
              <X />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Find({ state, go, open }: { state: State; go: Props['go']; open: Open }) {
  const [q, setQ] = useState('')
  const projects = state.projects.filter((p) => matchesProject(p, q)).slice(0, 6)
  const tasks = state.projects
    .flatMap((p) => p.tasks)
    .filter((t) => matches([t.title, t.id, t.text, t.owner].join(' '), q))
    .slice(0, 6)
  const team = agents(state.events)
    .filter((a) => matches(a.name + ' ' + a.role + ' ' + a.id, q))
    .slice(0, 6)
  const entries = state.events.filter((e) => matches(eventText(e), q)).slice(0, 12)
  return (
    <Popup title="Глобальный поиск" close={() => open()}>
      <input
        autoFocus
        aria-label="Поиск"
        placeholder="Проекты, агенты, задачи, события…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="results">
        {projects.map((p) => (
          <button key={p.id} onClick={() => go('Проекты', p.id)}>
            <Folders />
            {p.name}
          </button>
        ))}
        {team.map((a) => (
          <button key={a.project + '/' + a.id} onClick={() => go('Агенты', a.project, a.id)}>
            <Bot />
            {a.name} · {a.role}
          </button>
        ))}
        {tasks.map((t) => (
          <button key={t.project + t.id} onClick={() => go('Задачи', t.project, t.id)}>
            <Kanban />
            {t.id} · {t.title}
          </button>
        ))}
        {entries.map((e) => (
          <button key={e.id} onClick={() => open({ kind: 'event', e })}>
            <Activity />
            {e.title} · {stamp(e.time)}
          </button>
        ))}
        {!projects.length && !team.length && !tasks.length && !entries.length && (
          <div className="empty">Ничего не найдено</div>
        )}
      </div>
    </Popup>
  )
}

export function Detail({ e, state, go, open }: { e: Row; state: State; go: Props['go']; open: Open }) {
  return (
    <Popup title={e.title} close={() => open()}>
      <div className="muted">
        {stamp(e.time)} · {e.source}
      </div>
      <div className="row wrap">
        <button onClick={() => go('Проекты', e.project)}>
          <Folders />
          {state.projects.find((p) => p.id === e.project)?.name}
        </button>
        {e.session && (
          <button onClick={() => go('Агенты', e.project, e.session)}>
            <Bot />
            {e.name || e.role || 'Руководитель'}
          </button>
        )}
        {e.task && (
          <button onClick={() => go('Задачи', e.project, e.task)}>
            <Kanban />
            {e.task}
          </button>
        )}
        {e.file && (
          <button onClick={() => go('Файлы', e.project, e.file)}>
            <FileCode2 />
            {e.file}
          </button>
        )}
      </div>
      {e.text && <pre>{e.text}</pre>}
      {e.session && <small className="muted">Сессия {e.session}</small>}
      <button onClick={() => go('События', e.project, e.title)}>
        К событиям проекта <ArrowUpRight />
      </button>
    </Popup>
  )
}
