import { isKimiEvent } from './executionModels'
import React, { useMemo, useState } from 'react'
import {
  Bot,
  CalendarDays,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Coins,
  Cpu,
  FileCode2,
  FolderGit2,
  Folders,
  Gauge,
  Gpu,
  HardDrive,
  Kanban,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Project, Row } from '../shared'
import type { Props } from './contract'
import { agents } from './model'
import { codexWindowName, day, enabled, number, short, stamp, status, tokenSum } from './format'

export function Avatar({ p }: { p: Project }) {
  return (
    <span className="mark" style={{ color: p.color || 'var(--accent)' }}>
      {p.icon || <FolderGit2 />}
    </span>
  )
}

export function Status({ p }: { p: Project }) {
  return (
    <span className={'badge ' + (enabled(p) ? 'ok' : p.error ? 'danger' : 'muted')}>
      <i className="dot" />
      {status(p)}
    </span>
  )
}

function Metric({
  title,
  value,
  detail,
  icon: Icon,
  color,
  click,
  hint,
}: {
  title: string
  value: string
  detail: string
  icon: LucideIcon
  color: string
  click: () => void
  hint?: string
}) {
  return (
    <button className="panel metric" onClick={click} title={hint || title}>
      <span className="row">
        <span className="mark" style={{ color }}>
          <Icon />
        </span>
        {title}
      </span>
      <b>{value}</b>
      <small>{detail}</small>
    </button>
  )
}

function Trend({ events, minutes, change }: { events: Row[]; minutes: number; change: (n: number) => void }) {
  const [tokens, setTokens] = useState(false)
  const step = (minutes * 60000) / 30
  const start = Date.now() - step * 30
  const data = useMemo(() => {
    const bins = Array.from({ length: 30 }, (_, i) => {
      const t = new Date(start + i * step)
      const label =
        minutes > 1440
          ? t.toLocaleString('ru-RU', {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })
          : t.toLocaleTimeString('ru-RU', {
              hour: '2-digit',
              minute: '2-digit',
              second: minutes < 30 ? '2-digit' : undefined,
            })
      return { label, value: 0 }
    })
    for (const e of events) {
      const bin = bins[Math.min(29, Math.floor((Date.parse(e.time) - start) / step))]
      if (bin) bin.value += tokens ? (e.usage?.total ?? 0) : 1
    }
    return bins
  }, [events, start, step, minutes, tokens])
  return (
    <section className="panel trend">
      <div className="toolbar">
        <h2>Активность</h2>
        <div className="tabs">
          {['События', 'Токены'].map((name, i) => (
            <button key={name} className={+tokens === i ? 'active' : ''} onClick={() => setTokens(!!i)}>
              {name}
            </button>
          ))}
        </div>
        <div className="period row">
          <CalendarDays />
          <select
            aria-label="Период активности"
            value={minutes}
            onChange={(e) => change(Number(e.target.value))}
          >
            <option value="15">15 минут</option>
            <option value="60">1 час</option>
            <option value="360">6 часов</option>
            <option value="1440">24 часа</option>
            <option value="10080">7 дней</option>
          </select>
        </div>
      </div>
      <div className="plot">
        {!events.length || (tokens && tokenSum(events) == null) ? (
          <div className="empty">Нет данных за период</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="tint" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.35} />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                minTickGap={30}
                tickMargin={10}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
              />
              <YAxis
                width={tokens ? 60 : 34}
                tickFormatter={short}
                allowDecimals={false}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
              />
              <Tooltip
                contentStyle={{
                  background: 'var(--panel2)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                }}
                formatter={(value) => number(Number(value))}
              />
              <Area
                dataKey="value"
                type="monotone"
                name={tokens ? 'Токены' : 'События'}
                stroke="var(--accent)"
                strokeWidth={2.2}
                fill="url(#tint)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  )
}

function Meter({
  label,
  value,
  color,
  icon: Icon,
}: {
  label: string
  value?: number
  color: string
  icon: LucideIcon
}) {
  return (
    <div>
      <div className="row spread">
        <span className="row muted">
          <Icon />
          {label}
        </span>
        <strong>{value == null ? '—' : Math.round(value) + '%'}</strong>
      </div>
      <div className="track">
        {value != null && (
          <div style={{ width: Math.max(0, Math.min(value, 100)) + '%', background: color }} />
        )}
      </div>
    </div>
  )
}

function Host({ state, go }: Pick<Props, 'state' | 'go'>) {
  const sys = state.system
  const latest = state.codexQuota
  const codexWindows = [latest?.limits?.primary, latest?.limits?.secondary]
  const quota = state.kimiQuota
  const since = day()
  const hours = new Map<string, number>()
  let requests = 0,
    stops = 0
  for (const e of state.events) {
    if (Date.parse(e.time) < since) continue
    if (!isKimiEvent(e)) continue
    if (e.type === 'usage' && e.usage) {
      requests++
      const hour = e.time.slice(0, 13)
      hours.set(hour, (hours.get(hour) ?? 0) + 1)
    }
    if (e.type === 'error' && /лимит|429|квот|quota|rate/i.test(e.title + ' ' + (e.text || ''))) stops++
  }
  const peak = Math.max(0, ...hours.values())
  return (
    <section className="panel host">
      <div className="row spread">
        <h2>Ресурсы</h2>
        <button className="link" onClick={() => go('Ресурсы')}>
          Подробнее <ChevronRight />
        </button>
      </div>
      <Meter label="Процессор" icon={Cpu} color="var(--accent)" value={sys.cpu} />
      <Meter label="Память" icon={Gauge} color="var(--blue)" value={sys.ram} />
      {sys.gpus?.map((gpu, i) => (
        <Meter key={gpu.id || i} label={gpu.name} icon={Gpu} color="var(--green)" value={gpu.load} />
      ))}
      <div title={latest ? 'Codex · ' + stamp(latest.time) : 'Нет сведений о лимите'}>
        <div className="stack">
          {codexWindows.map(
            (window, index) =>
              window && (
                <Meter
                  key={index}
                  label={'Codex · ' + codexWindowName(window.window_minutes, index)}
                  icon={Coins}
                  color="var(--purple)"
                  value={window.used_percent}
                />
              ),
          )}
          {!codexWindows.some(Boolean) && (
            <Meter label="Codex · 5 часов" icon={Coins} color="var(--purple)" />
          )}
        </div>
      </div>
      <div className="row spread">
        <span className="muted">Codex · токены сегодня</span>
        <strong>{number(state.codexTokensToday)}</strong>
      </div>
      {quota && quota.windows.length > 0 && (
        <div className="stack">
          {quota.windows.map((w) =>
            w.ratio !== undefined ? (
              <div key={w.label} title={w.reset ? 'Сброс · ' + stamp(w.reset) : w.label}>
                <Meter
                  label={'Kimi · ' + w.label}
                  icon={Sparkles}
                  color={w.ratio > 0.85 ? 'var(--red)' : w.ratio > 0.6 ? 'var(--yellow)' : 'var(--accent)'}
                  value={Math.round(w.ratio * 100)}
                />
              </div>
            ) : (
              <div
                key={w.label}
                className="row spread muted"
                title={w.reset ? 'Сброс · ' + stamp(w.reset) : ''}
              >
                <span className="row">
                  <Sparkles />
                  {'Kimi · ' + w.label}
                </span>
                <span>
                  {number(w.used)} из {number(w.limit)} · осталось {number(w.remaining)}
                </span>
              </div>
            ),
          )}
          <small className="muted">
            Квота Kimi Code · обновлено {new Date(quota.time).toLocaleTimeString('ru-RU')}
            {quota.error ? ' · ' + quota.error : ''}
          </small>
        </div>
      )}
      <div
        className="row spread muted"
        title="Остаток квоты не выводится из числа токенов. Показана наблюдаемая активность Kimi за сегодня; подробности — в экономии студии."
      >
        <span className="row">
          <Sparkles />
          Kimi · сегодня
        </span>
        {requests
          ? number(requests) + ' запросов · пик ' + number(peak) + '/ч' + (stops ? ' · стопы ' + stops : '')
          : 'нет данных'}
      </div>
      <div className="row spread muted">
        <span className="row">
          <HardDrive />
          Свободно на диске
        </span>
        {sys.free == null ? '—' : short(Math.round(sys.free / 2 ** 30)) + ' ГБ'}
      </div>
    </section>
  )
}

export function Feed({ events, projects, go, onEvent }: Props & { onEvent: (e: Row) => void }) {
  const recent = events.filter((e) => !['usage', 'limits'].includes(e.type)).slice(0, 6)
  return (
    <section className="panel">
      <div className="row spread">
        <h2>Последние события</h2>
        <button className="link" onClick={() => go('События')}>
          Все <ChevronRight />
        </button>
      </div>
      <div className="list">
        {recent.map((e) => {
          const Icon =
            e.type === 'error'
              ? CircleAlert
              : e.type === 'finish'
                ? CircleCheck
                : e.type === 'file'
                  ? FileCode2
                  : e.type === 'tool'
                    ? Terminal
                    : e.type === 'test'
                      ? CheckCheck
                      : Bot
          return (
            <button className="feed" key={e.id} onClick={() => onEvent(e)}>
              <Icon className={e.type === 'error' ? 'danger' : e.type === 'finish' ? 'ok' : 'muted'} />
              <span className="truncate">
                {e.title}
                <small>
                  {[projects.find((p) => p.id === e.project)?.name, e.name || e.role, e.file]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <time title={stamp(e.time)}>{new Date(e.time).toLocaleTimeString('ru-RU')}</time>
            </button>
          )
        })}
        {!recent.length && <div className="empty">Нет событий</div>}
      </div>
    </section>
  )
}

export default function Overview(p: Props & { onEvent: (e: Row) => void }) {
  const { projects, events, go } = p
  const [minutes, setMinutes] = useState(15)
  const period = events.filter((e) => Date.parse(e.time) >= Date.now() - minutes * 60000)
  const tasks = projects.flatMap((p) => p.tasks)
  const ongoing = tasks.filter((t) =>
    ['В работе', 'На проверке', 'Заблокировано', 'Ожидает решения', 'Ожидает ответа'].includes(t.status),
  )
  const count = (status: string) => tasks.filter((t) => t.status === status).length
  const issues = period.filter((e) => e.type === 'error' || e.type === 'decision')
  const attention = projects.filter(
    (p) =>
      p.error ||
      p.tasks.some((t) => ['Заблокировано', 'Ожидает ответа'].includes(t.status)) ||
      issues.some((e) => e.project === p.id),
  )
  const ordered = [...projects].sort(
    (a, b) => Number(b.favorite) - Number(a.favorite) || Number(enabled(b)) - Number(enabled(a)),
  )
  const active = agents(events, p.state).filter(
    (a) => a.status === 'Работает' && projects.some((pp) => pp.id === a.project && enabled(pp)),
  )
  const today = tokenSum(events.filter((e) => Date.parse(e.time) >= day()))
  return (
    <div className="stack">
      <div className="metrics">
        <Metric
          icon={Folders}
          title="Проекты"
          value={number(projects.length)}
          color="var(--blue)"
          detail={'Под наблюдением · ' + projects.filter(enabled).length}
          click={() => go('Проекты')}
        />
        <Metric
          icon={Bot}
          title="Активные агенты"
          value={number(active.length)}
          color="var(--accent)"
          detail={'Запусков · ' + agents(events).length}
          click={() => go('Агенты')}
        />
        <Metric
          icon={Kanban}
          title="Задачи в работе"
          value={number(count('В работе'))}
          color="var(--purple)"
          detail={
            'Готово · ' +
            count('Готово') +
            ' / Блокировки · ' +
            count('Заблокировано') +
            ' / Ответ · ' +
            count('Ожидает ответа')
          }
          click={() => go('Задачи')}
        />
        <Metric
          icon={Coins}
          title="Токены сегодня"
          value={short(today)}
          hint={'Сегодня · ' + number(today) + '; за период · ' + number(tokenSum(period))}
          color="var(--yellow)"
          detail={'За период графика · ' + short(tokenSum(period))}
          click={() => go('Ресурсы')}
        />
      </div>
      <div className="dashgrid">
        <Trend events={period} minutes={minutes} change={setMinutes} />
        <Host state={p.state} go={go} />
      </div>
      <div className="dashlower">
        <div className="stack">
          {!!ongoing.length && (
            <section className="panel">
              <div className="row spread">
                <h2>Текущие задачи</h2>
                <button className="link" onClick={() => go('Задачи')}>
                  Все <ChevronRight />
                </button>
              </div>
              <div className="list">
                {ongoing.slice(0, 4).map((t) => (
                  <button
                    className="feed"
                    key={t.project + t.id}
                    onClick={() =>
                      go(
                        t.status === 'Ожидает ответа' && t.id.startsWith('MS-') ? 'Студия' : 'Задачи',
                        t.project,
                        t.id,
                      )
                    }
                  >
                    <Kanban />
                    <span className="truncate">
                      {t.title}
                      <small>
                        {t.status} · {t.owner}
                      </small>
                      {t.activity && <small>{t.activity}</small>}
                    </span>
                    <ChevronRight />
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="panel">
            <div className="row spread">
              <h2>Проекты</h2>
              <button className="link" onClick={() => go('Проекты', '')}>
                Все проекты <ChevronRight />
              </button>
            </div>
            <div className="list">
              {ordered.slice(0, 4).map((p) => (
                <button key={p.id} className="projectLine" onClick={() => go('Проекты', p.id)}>
                  <Avatar p={p} />
                  <span className="truncate">
                    {p.name}
                    <small>{p.stack.join(' · ') || p.path}</small>
                  </span>
                  <Status p={p} />
                  <ChevronRight />
                </button>
              ))}
            </div>
            {!projects.length && <div className="empty">Добавьте проект для наблюдения</div>}
          </section>
          <section className="panel">
            <div className="row spread">
              <h2>Требуют внимания</h2>
              <button className="link" onClick={() => go('События', '' + p.project, 'Ошибка')}>
                Ошибки · {issues.filter((e) => e.type === 'error').length}
                <ChevronRight />
              </button>
            </div>
            {!attention.length ? (
              <p className="muted">Нет блокировок и ошибок за период</p>
            ) : (
              <div className="list">
                {attention.slice(0, 5).map((p) => (
                  <button className="feed" key={p.id} onClick={() => go('Проекты', p.id)}>
                    <CircleAlert className="warn" />
                    <span className="truncate">
                      {p.name}
                      <small>
                        {p.error ||
                          p.tasks.find((t) => t.status === 'Ожидает ответа')?.title ||
                          p.tasks.find((t) => t.status === 'Заблокировано')?.title ||
                          issues.find((e) => e.project === p.id)?.title}
                      </small>
                    </span>
                    <ChevronRight />
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
        <Feed {...p} />
      </div>
    </div>
  )
}
