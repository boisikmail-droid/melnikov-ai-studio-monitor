import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  Bell,
  Bot,
  ChevronDown,
  Coins,
  FileCode2,
  FolderGit2,
  Folders,
  Gauge,
  Kanban,
  Menu,
  MessageSquareText,
  Moon,
  Pencil,
  PanelsTopLeft,
  Plus,
  Search,
  Settings,
  Sun,
  Terminal,
} from 'lucide-react'
import { pages, type Props } from './contract'
import { agents, alerts } from './model'
import { day, enabled, number, short, tokenSum } from './format'
import Projects from './Projects'
import Sections from './Sections'
import { WorkNow } from './WorkNow'
import Studio from './Studio'
import { Detail, Find, Popup } from './AppDialogs'
import ProjectEditor from './ProjectEditor'
import './style.css'
import { useNavigation } from './useNavigation'
import { useMonitor } from './useMonitor'

const icons = [
  PanelsTopLeft,
  Folders,
  Bot,
  Pencil,
  Kanban,
  Activity,
  MessageSquareText,
  FileCode2,
  Gauge,
  Bell,
  Settings,
]
function Brand() {
  return (
    <div className="brand row" aria-label="Melnikov AI Studio Monitor">
      <svg
        width="44"
        height="44"
        viewBox="0 -6 120 120"
        aria-hidden="true"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          stroke="var(--text)"
          strokeWidth="5"
          d="M47 85L40 103H80L73 85M22 103H98M56 103V94Q60 88 64 94V103"
        />
        <g className="mill-rotor" stroke="currentColor" strokeWidth="4">
          {[45, 135, 225, 315].map((angle) => (
            <path key={angle} transform={`rotate(${angle} 60 40)`} d="M60 40V1H71V24H60M61 9H70M61 17H70" />
          ))}
        </g>
        <circle cx="60" cy="40" r="6" fill="var(--text)" />
      </svg>
      <div>
        Melnikov<small>AI Studio Monitor</small>
      </div>
    </div>
  )
}
export default function App() {
  const { state, post, last, error, setError, online, refresh } = useMonitor()
  const { page, project, compose, modal, search, open, go } = useNavigation(state, setError)
  const [theme, setTheme] = useState(localStorage.getItem('theme') === 'light' ? 'light' : 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])
  if (!state)
    return (
      <div className="waiting stack">
        <Brand />
        <p>Подключение к локальному монитору…</p>
        <button onClick={() => refresh.current()}>Повторить</button>
      </div>
    )
  const projects = project ? state.projects.filter((p) => p.id === project) : state.projects
  const events = project ? state.events.filter((e) => e.project === project) : state.events
  const props: Props = {
    state,
    project,
    projects,
    events,
    page,
    go,
    post,
    search,
    theme,
    setTheme,
    refresh: () => refresh.current(),
  }
  const active = agents(events, state).filter(
    (a) => a.status === 'Работает' && projects.some((p) => p.id === a.project && enabled(p)),
  )
  const issues = alerts(state).filter((e) => !project || e.project === project)
  const today = tokenSum(events.filter((e) => Date.parse(e.time) >= day()))
  const nav = (
    <nav aria-label="Основное меню">
      {pages.map((title, i) => {
        const Icon = icons[i]
        return (
          <button
            key={title}
            aria-current={page === title ? 'page' : undefined}
            title={title}
            onClick={() => go(title, i === 1 ? '' : project)}
          >
            <Icon />
            <span>{title}</span>
            {i === 2 && !!active.length && <small>{active.length}</small>}
            {i === 9 && !!issues.length && <small>{issues.length}</small>}
          </button>
        )
      })}
    </nav>
  )
  const themeToggle = (
    <button
      className="icon"
      title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
    >
      {theme === 'dark' ? <Sun /> : <Moon />}
    </button>
  )
  const add = (
    <button className="primary" onClick={() => open('add')}>
      <Plus />
      Добавить проект
    </button>
  )
  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand />
        {nav}
        <div className="sideFoot row">
          <Terminal />
          <span>Локально · v{state.version}</span>
          {themeToggle}
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar row">
          <button className="icon mobile" aria-label="Меню" onClick={() => open('menu')}>
            <Menu />
          </button>
          <div className="switcher row">
            <FolderGit2 />
            <select aria-label="Выбор проекта" value={project} onChange={(e) => go(page, e.target.value)}>
              <option value="">Все проекты</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <ChevronDown />
          </div>
          <button className="finder" title="Поиск" onClick={() => open('find')}>
            <Search />
            <span>Поиск</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div className="row summary">
            <span
              className={online ? 'ok' : 'danger'}
              title={online ? 'Сервер подключён' : 'Потеряно соединение'}
            >
              <i className="dot" />
              {online ? 'В сети' : 'Нет связи'}
            </span>
            <button title="Работающие агенты" onClick={() => go('Агенты')}>
              <Bot />
              {active.length}
            </button>
            <button title={'Токены сегодня · ' + number(today)} onClick={() => go('Ресурсы')}>
              <Coins />
              {short(today)}
            </button>
          </div>
          <button className="icon bell" title="Уведомления" onClick={() => go('Уведомления')}>
            <Bell />
            {!!issues.length && <i className="dot" />}
          </button>
        </header>
        <main>
          {!online && (
            <div className="toolbar panel" role="status">
              Нет связи · Последнее обновление {last}
              <button onClick={() => refresh.current()}>Повторить</button>
            </div>
          )}
          {error && !modal && (
            <div role="alert" className="toolbar panel danger">
              {error}
              <button onClick={() => setError('')}>Закрыть</button>
            </div>
          )}
          <div className="heading row spread">
            <h1>{page === 'Проекты' && project ? projects[0]?.name : page}</h1>
            {(page === 'Задачи' || (page === 'Проекты' && project)) && (
              <button className="primary" onClick={() => go('Студия', project, '', 'compose')}>
                <Plus />
                Поставить задачу
              </button>
            )}
            {page === 'Студия' && add}
            {page === 'Проекты' && !project && add}
            {page === 'Проекты' && project && (
              <button onClick={() => go('Проекты', '')}>
                <ArrowLeft />
                Все проекты
              </button>
            )}
          </div>
          {online && (page === 'Задачи' || (page === 'Проекты' && project)) && (
            <WorkNow p={props} open={(j) => go('Студия', j.project, j.id)} />
          )}
          {page === 'Студия' ? (
            <Studio
              {...props}
              compose={compose}
              key={project + search + compose}
              onEvent={(e) => open({ kind: 'event', e })}
            />
          ) : page === 'Проекты' ? (
            <Projects {...props} open={open} />
          ) : (
            <Sections key={page + project + search} {...props} />
          )}
        </main>
      </div>
      {modal === 'menu' ? (
        <Popup title="Меню" close={() => open()}>
          <Brand />
          {nav}
          {themeToggle}
        </Popup>
      ) : modal === 'find' ? (
        <Find {...props} open={open} />
      ) : modal && modal !== 'add' && modal.kind === 'event' ? (
        <Detail {...props} open={open} e={modal.e} />
      ) : modal ? (
        <ProjectEditor
          modal={modal}
          liveProject={modal === 'add' ? undefined : state.projects.find((p) => p.id === modal.p.id)}
          studio={state.studio}
          post={post}
          open={open}
          error={error}
        />
      ) : null}
    </div>
  )
}
