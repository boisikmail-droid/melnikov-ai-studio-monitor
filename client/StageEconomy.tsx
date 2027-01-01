import type { Stage } from '../shared'
import {
  countLabel,
  measured,
  msLabel,
  outcomeLabel,
  usageLabels,
  usageKeys,
  hitShare,
} from './economyMetrics'

function Datum({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <small>{label}</small>
      <strong>{value}</strong>
    </div>
  )
}

export function StageEconomy({ step }: { step: Stage }) {
  const d = step.economy
  if (!d)
    return (
      <small className="muted">
        Телеметрия Smart Economy не получена (старый запуск или ещё нет событий).
      </small>
    )
  const turns = d.turns || [],
    u = d.usage,
    c = d.staticChecks
  return (
    <details className="economyStage" open>
      <summary>Smart Economy · попытка {step.attempt}</summary>
      <div className="stack">
        <small className="muted">
          {d.sessionReuse === 'new'
            ? 'Новая изолированная сессия.'
            : d.sessionReuse === 'resumed'
              ? 'Продолжена та же сессия.'
              : 'Сессия: нет данных.'}{' '}
          Показаны данные текущей попытки; общий расход этапа выше включает прошлые попытки.
        </small>
        <div className="tokenStats economyMeasure">
          <Datum label="Ожидание локального слота" value={msLabel(d.queueMs)} />
          <Datum label="Подготовка" value={msLabel(d.prepareMs)} />
          <Datum label="Preflight" value={msLabel(d.preflightMs)} />
          <Datum
            label="Кеш preflight"
            value={
              d.preflightCoalesced
                ? 'Общая подготовка'
                : d.preflightCache === 'hit'
                  ? 'Попадание'
                  : d.preflightCache === 'miss'
                    ? 'Промах'
                    : '—'
            }
          />
          <Datum label="До первого события CLI" value={msLabel(d.firstEventMs)} />
          <Datum label="До первого ответа/инструмента" value={msLabel(d.firstVisibleMs)} />
          <Datum label="Работа CLI целиком" value={msLabel(d.cliMs)} />
          <Datum label="Последний интервал хода" value={msLabel(d.finalTurnMs)} />
          <Datum label="Завершённых ходов в журнале" value={d.turns ? countLabel(turns.length) : '—'} />
          <Datum
            label="Действия инструментов в этих ходах"
            value={
              turns.length
                ? countLabel(
                    turns.every((t) => measured(t.tools))
                      ? turns.reduce((n, t) => n + t.tools, 0)
                      : undefined,
                  )
                : '—'
            }
          />
        </div>
        <small className="muted">
          Измерено по событиям OpenCode, а не по токенам модели (TTFT и скорости генерации нет). Подготовка
          включает preflight; ходы могут включать ожидание и инструменты. Отдельное время генерации и записи
          файлов не сообщено. Не складывайте вложенные интервалы.
        </small>
        <b>Токены · сообщено поставщиком</b>
        <div className="tokenStats economyMeasure">
          {usageKeys.map((k) => (
            <Datum
              key={k}
              label={usageLabels[k]}
              value={u?.partial && measured(u[k]) ? '≥ ' + countLabel(u[k]) : countLabel(u?.[k])}
            />
          ))}
          <Datum label="Доля чтения кеша во входе" value={u?.partial ? '—' : hitShare(u?.input, u?.cached)} />
        </div>
        {measured(d.usageEvents) && (
          <small className="muted">
            Ходов с расходом: {countLabel(d.usageEvents)} · без данных расхода:{' '}
            {countLabel(d.missingUsageEvents)}
          </small>
        )}
        <small className="muted">
          Новый вход, чтение и запись кеша входят во вход OpenCode; токены рассуждений входят в выход. Прочерк
          — нет данных, ≥ — известная часть. Не расчёт тарифа или остатка квоты.
        </small>
        <b>Статические проверки · только синтаксис</b>
        <div className="tokenStats economyMeasure">
          <Datum label="Попаданий" value={countLabel(c?.hits)} />
          <Datum label="Промахов" value={countLabel(c?.misses)} />
          <Datum label="Пропущено" value={countLabel(c?.skipped)} />
          <Datum label="Ошибок" value={countLabel(c?.failed)} />
          <Datum label="Чтение и проверка" value={msLabel(c?.ms)} />
        </div>
        {turns.length > 0 && (
          <details>
            <summary>Последние интервалы ходов · {turns.length}</summary>
            {turns.map((t, i) => (
              <div className="row spread wrap" key={t.stepId + '/' + i}>
                <small>
                  Ход {i + 1} · {outcomeLabel(t.outcome)} · действий {countLabel(t.tools)}
                </small>
                <small>{msLabel(t.elapsedMs)}</small>
              </div>
            ))}
          </details>
        )}
      </div>
    </details>
  )
}
