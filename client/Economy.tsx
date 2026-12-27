import React, { useEffect, useState } from 'react'
import type { Job, KimiQuota, Row, StudioRole } from '../shared'

export type Mode = NonNullable<Job['mode']>
export type Estimate = {
  modes: { mode: Mode; roles: string[]; tokens: number; reason: string }[]
  tools: string[]
  files: number
  hits: number
}

export const modes: Mode[] = ['ECO', 'STANDARD', 'MAX']
const fmt = (value: number) => value.toLocaleString('ru-RU')
const period = [1, 7, 30]
const keys = ['total', 'input', 'cached', 'output', 'reasoning'] as const
const labels = ['Всего', 'Вход', 'Из кеша', 'Выход', 'Рассуждения']
type Key = (typeof keys)[number]
function counters() {
  return { total: 0, input: 0, cached: 0, output: 0, reasoning: 0 }
}
function stats() {
  return {
    usage: counters(),
    count: counters(),
    jobs: new Set<string>(),
    events: 0,
    before: 0,
    after: 0,
    requests: 0,
  }
}
type Stats = ReturnType<typeof stats>
function countUsage(data: Stats, e: Row) {
  data.events++
  if (e.task) data.jobs.add(e.task)
  for (const k of keys) {
    const value = e.usage?.[k]
    if (value != null) {
      data.usage[k] += value
      data.count[k]++
    }
  }
}
function display(data: Stats, key: Key) {
  if (!data.count[key]) return '—'
  return (data.count[key] === data.events ? '' : '≥ ') + fmt(data.usage[key])
}
function difference(data: Stats) {
  const amount = data.before - data.after
  return amount > 0
    ? 'Меньше на ' + fmt(amount) + ' токенов'
    : amount < 0
      ? 'Больше на ' + fmt(-amount) + ' токенов'
      : 'Без изменений'
}
export function Suggestions({
  estimate,
  roles,
  apply,
  busy,
}: {
  estimate: Estimate
  roles: StudioRole[]
  apply: (mode: Mode, ids: string[]) => void
  busy: boolean
}) {
  return (
    <div className="stack suggestions" aria-live="polite">
      <h3>Сравнение команд</h3>
      <small>«Применить» заменит выбранную команду. Роли можно изменить вручную.</small>
      <small className="muted">
        Оценка учитывает только текст поручений. Служебные инструкции Codex, вызовы инструментов и ответы
        добавят расход.
      </small>
      {estimate.modes.map((item) => (
        <div className="stage" key={item.mode}>
          <div className="row spread">
            <b>{item.mode}</b>
            <span>≈ {fmt(item.tokens)} токенов</span>
          </div>
          <span>{item.roles.map((id) => roles.find((r) => r.id === id)?.name || id).join(' → ')}</span>
          <small className="muted">{item.reason}</small>
          <button disabled={busy || !item.roles.length} onClick={() => apply(item.mode, item.roles)}>
            Применить {item.mode}
          </button>
        </div>
      ))}
      <small className="muted">
        Карта проекта · файлов {fmt(estimate.files)} · совпадений {fmt(estimate.hits)}
        {estimate.tools.length ? ' · ' + estimate.tools.join(', ') : ''}
      </small>
    </div>
  )
}

export default function Economy({ events, jobs, quota }: { events: Row[]; jobs: Job[]; quota?: KimiQuota }) {
  const [days, setDays] = useState(7)
  const [clock, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [])
  const since = clock - days * 86400000
  const data = stats()
  const local = counters()
  const kimi = stats()
  const groups = new Map([...modes, 'Без режима'].map((mode) => [mode, stats()] as const))
  const byJob = new Map(jobs.map((j) => [j.project + '/' + j.id, j]))
  const tools = new Set<string>()
  for (const e of events) {
    if (e.localUsage && e.task && Date.parse(e.time) >= since && byJob.has(e.project + '/' + e.task)) {
      local.total += e.localUsage.total
      local.input += e.localUsage.input
      local.output += e.localUsage.output
    }
    if (!e.usage || e.type !== 'usage' || !e.task || Date.parse(e.time) < since) continue
    const j = byJob.get(e.project + '/' + e.task)
    if (!j) continue
    if (e.source === 'Студия · Kimi') {
      countUsage(kimi, e)
      continue
    }
    if (e.source !== 'Студия · App Server') continue
    countUsage(data, e)
    countUsage(groups.get(j.mode || 'Без режима')!, e)
  }
  for (const j of jobs) {
    for (const entry of j.optimization || []) {
      if (Date.parse(entry.time) < since) continue
      for (const group of [data, groups.get(j.mode || 'Без режима')!]) {
        group.before += entry.before
        group.after += entry.after
        group.requests++
      }
      entry.tools.forEach((tool) => tools.add(tool))
    }
  }
  const max = Math.max(1, ...Array.from(groups.values(), (d) => d.usage.total))
  const kimiRun = { stages: 0, requests: 0, tokens: 0, limitStops: 0, hours: new Map<string, number>() }
  for (const e of events) {
    if (Date.parse(e.time) < since) continue
    if (e.source !== 'Студия · Kimi' && e.source !== 'Студия · Kimi Code') continue
    if (e.type === 'start') kimiRun.stages++
    if (e.type === 'usage' && e.usage) {
      kimiRun.requests++
      kimiRun.tokens += e.usage.total ?? 0
      const hour = e.time.slice(0, 13)
      kimiRun.hours.set(hour, (kimiRun.hours.get(hour) ?? 0) + 1)
    }
    if (e.type === 'error' && /лимит|429|квот|quota|rate/i.test(e.title + ' ' + (e.text || '')))
      kimiRun.limitStops++
  }
  const peakHour = Math.max(0, ...kimiRun.hours.values())
  const perStage = kimiRun.stages ? Math.round(kimiRun.tokens / kimiRun.stages) : null
  return (
    <div className="stack economy">
      <div className="row spread">
        <h2>Расход токенов студии</h2>
        <div className="economySwitch" role="group" aria-label="Период расхода">
          {period.map((d) => (
            <button
              key={d}
              aria-pressed={days === d}
              onClick={() => {
                tick(Date.now())
                setDays(d)
              }}
            >
              {d === 1 ? 'За сутки' : d + ' дней'}
            </button>
          ))}
        </div>
      </div>
      <section className="panel stack">
        <h3>Qwen · на этом компьютере</h3>
        <div className="tokenStats">
          {(['total', 'input', 'output'] as const).map((k) => (
            <div key={k}>
              <small>{labels[keys.indexOf(k)]}</small>
              <strong>{fmt(local[k])}</strong>
            </div>
          ))}
        </div>
        <small>Локальные токены не расходуют лимит Codex. Это объём работы Qwen, а не оценка экономии.</small>
      </section>
      <section className="panel stack">
        <h3>Kimi · API</h3>
        <div className="tokenStats">
          {(['total', 'input', 'output'] as const).map((k) => (
            <div key={k}>
              <small>{labels[keys.indexOf(k)]}</small>
              <strong>{display(kimi, k)}</strong>
            </div>
          ))}
        </div>
        <small className="muted">
          {kimi.events
            ? 'Задач с данными · ' +
              kimi.jobs.size +
              '. Расход списывается с квоты подписки Kimi Code или баланса платформы.'
            : 'За этот период нет записей расхода Kimi. Запустите задачу с исполнителями Kimi.'}
        </small>
      </section>
      <section className="panel stack">
        <h3>Kimi · активность и лимиты</h3>
        {quota && quota.windows.length > 0 && (
          <>
            <div className="tokenStats">
              {quota.windows.map((w) => (
                <div
                  key={w.label}
                  title={w.reset ? 'Сброс · ' + new Date(w.reset).toLocaleString('ru-RU') : ''}
                >
                  <small>{w.label}</small>
                  <strong>
                    {w.ratio !== undefined
                      ? Math.round(w.ratio * 100) + '%'
                      : fmt(w.used ?? 0) + ' из ' + fmt(w.limit ?? 0)}
                  </strong>
                </div>
              ))}
            </div>
            <small className="muted">
              Квота запрошена у Kimi · обновлено {new Date(quota.time).toLocaleTimeString('ru-RU')}
              {quota.error ? ' · ' + quota.error : ''}
            </small>
          </>
        )}
        <div className="tokenStats">
          <div>
            <small>Этапов</small>
            <strong>{fmt(kimiRun.stages)}</strong>
          </div>
          <div>
            <small>Запросов модели</small>
            <strong>{fmt(kimiRun.requests)}</strong>
          </div>
          <div>
            <small>Пик запросов в час</small>
            <strong>{fmt(peakHour)}</strong>
          </div>
          <div>
            <small>Средний расход этапа</small>
            <strong>{perStage == null ? '—' : fmt(perStage)}</strong>
          </div>
          <div>
            <small>Остановок по лимиту</small>
            <strong>{fmt(kimiRun.limitStops)}</strong>
          </div>
        </div>
        <small className="muted">
          Окна квоты выше опрашиваются у Kimi каждые 5 минут (кодинг-API сам остаток не отдаёт). Остановки по
          лимиту — ошибки с признаками 429 или исчерпания квоты. После перезапуска сервера статистика
          обнуляется.
        </small>
      </section>
      <section className="panel stack">
        <h3>По данным Codex</h3>
        <div className="tokenStats">
          {keys.map((key, i) => (
            <div key={key}>
              <small>{labels[i]}</small>
              <strong>{display(data, key)}</strong>
            </div>
          ))}
        </div>
        <small className="muted">
          {data.events
            ? 'Задач с данными · ' +
              data.jobs.size +
              '. Кеш входит во входные токены, рассуждения входят в выходные. Знак ≥ означает неполные данные.'
            : 'За этот период нет записей расхода по задачам студии. Выберите другой период или запустите задачу.'}
        </small>
      </section>
      <div className="grid">
        <section className="panel stack">
          <h3>Фактический расход по режимам</h3>
          {Array.from(groups, ([mode, group]) =>
            mode === 'Без режима' && !group.events ? null : (
              <div key={mode} className="loadItem">
                <div className="row spread">
                  <b>{mode}</b>
                  <span>{display(group, 'total')}</span>
                </div>
                <div className="barTrack">
                  <div
                    style={{ width: (group.usage.total / max) * 100 + '%', background: 'var(--accent)' }}
                  />
                </div>
                {group.events > 0 && (
                  <small>
                    Задач · {group.jobs.size}　Вход · {display(group, 'input')}　Выход ·{' '}
                    {display(group, 'output')}
                  </small>
                )}
              </div>
            ),
          )}
          <small className="muted">
            Суммы зависят от количества и сложности задач. Прочерк означает отсутствие данных.
          </small>
        </section>
        <section className="panel stack">
          <h3>Оценка экономии на поручениях</h3>
          {data.requests ? (
            <>
              <div className="tokenStats pair">
                <div>
                  <small>До обработки</small>
                  <strong>{fmt(data.before)}</strong>
                </div>
                <div>
                  <small>После обработки</small>
                  <strong>{fmt(data.after)}</strong>
                </div>
              </div>
              <strong>
                {difference(data)}
                {data.before
                  ? ' · ' +
                    ((100 * Math.abs(data.before - data.after)) / data.before).toLocaleString('ru-RU', {
                      maximumFractionDigits: 1,
                    }) +
                    '%'
                  : ''}
              </strong>
              {Array.from(groups, ([mode, d]) =>
                d.requests ? (
                  <div key={mode} className="row spread">
                    <b>{mode}</b>
                    <span>
                      {fmt(d.before)} → {fmt(d.after)}
                    </span>
                  </div>
                ) : null,
              )}
              <small className="muted">
                Поручений · {fmt(data.requests)}
                {tools.size ? ' · ' + [...tools].join(', ') : ''}
              </small>
            </>
          ) : (
            <p>После запуска новых задач здесь появится сравнение объёма текста до и после обработки.</p>
          )}
          <small className="muted">
            Оценка касается только текста, подготовленного студией. По ней нельзя определить экономию денег
            или лимита аккаунта.
          </small>
        </section>
      </div>
    </div>
  )
}
