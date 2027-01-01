import React, { useEffect, useState } from 'react'
import type { Job, KimiQuota, Row, StudioRole } from '../shared'
import { isGptEvent, isKimiEvent } from './executionModels'
import {
  addUsage,
  usageTotals,
  usageKeys as keys,
  usageLabels,
  usageTotalLabel as display,
  measured,
} from './economyMetrics'
import { SmartEconomy } from './SmartEconomy'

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
function stats() {
  return { ...usageTotals(), jobs: new Set<string>(), before: 0, after: 0, requests: 0 }
}
type Stats = ReturnType<typeof stats>
function countUsage(data: Stats, e: Row) {
  if (e.task) data.jobs.add(e.project + '/' + e.task)
  const usage = e.localUsage || e.usage
  addUsage(data, usage || {})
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
        Оценка учитывает только текст поручений. Служебные инструкции модели, вызовы инструментов и ответы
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
  const local = stats()
  const kimi = stats()
  const other = stats()
  const groups = new Map([...modes, 'Без режима'].map((mode) => [mode, stats()] as const))
  const byJob = new Map(jobs.map((j) => [j.project + '/' + j.id, j]))
  const tools = new Set<string>()
  for (const e of events) {
    const at = Date.parse(e.time)
    const missing =
      e.type === 'timing' &&
      ((e.timing?.phase === 'turn' && e.timing.usageKnown === false) ||
        (e.timing?.phase === 'complete' && e.timing.incomplete === true))
    const reported = e.type === 'usage' && !!(e.localUsage || e.usage)
    if (!e.task || !Number.isFinite(at) || at < since || (!reported && !missing)) continue
    const j = byJob.get(e.project + '/' + e.task)
    if (e.localUsage || (missing && e.model?.startsWith('ollama/'))) countUsage(local, e)
    else if (isKimiEvent(e)) countUsage(kimi, e)
    else if (isGptEvent(e)) countUsage(data, e)
    else if (e.source?.startsWith('Студия · OpenCode')) countUsage(other, e)
    else continue
    countUsage(groups.get(j?.mode || 'Без режима')!, e)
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
  const kimiRun = {
    stages: 0,
    requests: 0,
    tokens: 0,
    tokenReports: 0,
    limitStops: 0,
    hours: new Map<string, number>(),
  }
  for (const e of events) {
    if (Date.parse(e.time) < since) continue
    if (!isKimiEvent(e)) continue
    if (e.type === 'start') kimiRun.stages++
    if (e.type === 'usage' && e.usage) {
      kimiRun.requests++
      if (measured(e.usage.total)) {
        kimiRun.tokens += e.usage.total
        kimiRun.tokenReports++
      }
      const hour = e.time.slice(0, 13)
      kimiRun.hours.set(hour, (kimiRun.hours.get(hour) ?? 0) + 1)
    }
    if (e.type === 'error' && /лимит|429|квот|quota|rate/i.test(e.title + ' ' + (e.text || '')))
      kimiRun.limitStops++
  }
  const peakHour = Math.max(0, ...kimiRun.hours.values())
  const perStage = kimiRun.stages && kimiRun.tokenReports ? Math.round(kimiRun.tokens / kimiRun.stages) : null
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
      <SmartEconomy events={events} since={since} />
      <small className="muted">
        — означает отсутствие данных, 0 — сообщённый ноль, ≥ — известную часть. В OpenCode чтение/запись кеша
        входят во вход, рассуждения — в выход. Не складывайте вложенные счётчики. Кеш-попадания не означают
        такой же процент экономии денег или лимита.
      </small>
      <section className="panel stack">
        <h3>Локальные модели · на этом компьютере</h3>
        <div className="tokenStats">
          {keys.map((k) => (
            <div key={k}>
              <small>{usageLabels[k]}</small>
              <strong>{display(local, k)}</strong>
            </div>
          ))}
        </div>
        <small>
          Локальные токены не расходуют лимит Codex. Это объём работы локальных моделей, а не оценка экономии.
        </small>
      </section>
      <section className="panel stack">
        <h3>Kimi · сообщённые токены</h3>
        <div className="tokenStats">
          {keys.map((k) => (
            <div key={k}>
              <small>{usageLabels[k]}</small>
              <strong>{display(kimi, k)}</strong>
            </div>
          ))}
        </div>
        <small className="muted">
          {kimi.events
            ? 'Задач с событиями расхода · ' +
              kimi.jobs.size +
              '. Токены по данным событий, а не остаток квоты.'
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
                      : (measured(w.used) ? fmt(w.used) : '—') +
                        ' из ' +
                        (measured(w.limit) ? fmt(w.limit) : '—')}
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
            <small>Событий расхода модели</small>
            <strong>{fmt(kimiRun.requests)}</strong>
          </div>
          <div>
            <small>Пик событий в час</small>
            <strong>{fmt(peakHour)}</strong>
          </div>
          <div>
            <small>Сообщено на этап</small>
            <strong>{perStage == null ? '—' : fmt(perStage)}</strong>
          </div>
          <div>
            <small>Остановок по лимиту</small>
            <strong>{fmt(kimiRun.limitStops)}</strong>
          </div>
        </div>
        <small className="muted">
          Окна квоты показаны только при наличии ответа поставщика. Запросы — зарегистрированные события
          usage, не гарантированное число внутренних вызовов. Остановки по лимиту — ошибки с признаками 429
          или исчерпания квоты.
        </small>
      </section>
      <section className="panel stack">
        <h3>GPT · Codex и OpenCode</h3>
        <div className="tokenStats">
          {keys.map((key) => (
            <div key={key}>
              <small>{usageLabels[key]}</small>
              <strong>{display(data, key)}</strong>
            </div>
          ))}
        </div>
        <small className="muted">
          {data.events
            ? 'Задач с событиями расхода · ' +
              data.jobs.size +
              '. Кеш входит во входные токены, рассуждения входят в выходные. Знак ≥ означает неполные данные.'
            : 'За этот период нет записей расхода по задачам студии. Выберите другой период или запустите задачу.'}
        </small>
      </section>
      {other.events > 0 && (
        <section className="panel stack">
          <h3>Другие модели OpenCode · сообщённые токены</h3>
          <div className="tokenStats">
            {keys.map((key) => (
              <div key={key}>
                <small>{usageLabels[key]}</small>
                <strong>{display(other, key)}</strong>
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="grid">
        <section className="panel stack">
          <h3>Сообщённые токены по режимам</h3>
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
            Суммы зависят от количества и сложности задач. «Без режима» включает удалённые карточки с
            сохранённым журналом. Прочерк означает отсутствие данных.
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
