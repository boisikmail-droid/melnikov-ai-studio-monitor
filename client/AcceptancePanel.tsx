import { FlaskConical, ShieldCheck } from 'lucide-react'
import type { Job } from '../shared'
import type { JobDraft } from './useJobDraft'
import { acceptanceConfirmed, acceptanceLabel, acceptanceProfile, acceptanceRunStatus } from './acceptanceUi'
import { modelAuth } from './executionModels'
import { TaskDisclosure } from './TaskDisclosure'

export function AcceptanceComposer({
  draft,
  control,
  busy,
}: {
  draft: JobDraft
  control: boolean
  busy: boolean
}) {
  const {
    acceptanceEnabled,
    setAcceptanceEnabled,
    testerId,
    setTesterId,
    testers,
    selectedTester,
    acceptanceReason,
  } = draft
  return (
    <section className="stage stack acceptanceComposer" aria-label="Автоматическая функциональная проверка">
      <h3>
        <FlaskConical size={17} /> Защищённый цикл тестирования
      </h3>
      <label>
        Профиль проверки
        <select
          aria-label="Профиль проверки"
          value={acceptanceEnabled ? acceptanceProfile : ''}
          disabled={!control || busy}
          onChange={(e) => setAcceptanceEnabled(e.target.value === acceptanceProfile)}
        >
          <option value="">Обычная задача (без отдельного цикла)</option>
          <option value={acceptanceProfile}>HTML / CSS / JavaScript · браузерные проверки</option>
          <option disabled value="other">
            Другие языки и фреймворки — пока недоступны
          </option>
        </select>
      </label>
      <small className="muted">
        Опционально для обычного локального HTML/JS: только HTML, CSS и JavaScript, без сети, команд и
        установки зависимостей. Для серверных приложений, PHP, Python и других сред отдельные профили ещё не
        созданы.
      </small>
      {acceptanceEnabled && (
        <>
          <p>
            Тестировщик сначала создаёт или обновляет в ветке задачи декларативный файл{' '}
            <code>tests/studio-acceptance.json</code>. Studio запускает исходную проверку и фиксирует тесты.
            Разработчики меняют приложение, а не утверждённые тесты. После каждого цикла Studio сама запускает
            их в изолированном браузере — до 5 проверок.
          </p>
          <label>
            Тестировщик (отдельный сотрудник QA)
            <select
              aria-label="Тестировщик (отдельный сотрудник QA)"
              value={testerId}
              disabled={!control || busy || !testers.length}
              onChange={(e) => setTesterId(e.target.value)}
            >
              <option value="">Выберите тестировщика</option>
              {testers.map((r) => (
                <option value={r.id} key={r.id}>
                  {r.person} · {r.preferredModel}
                </option>
              ))}
            </select>
          </label>
          {selectedTester && (
            <small>
              {selectedTester.person} · {modelAuth(selectedTester.preferredModel)}. Право записи только в файл
              тестов на этапе их подготовки.
            </small>
          )}
          {!testers.length && (
            <small className="warning">
              Если нет подходящего тестировщика, создайте сотрудника OpenCode с ролью QA (без обычного права
              записи) в Конструкторе, затем добавьте его в команду проекта справа.
            </small>
          )}
          <small>
            Отметьте разработчиков справа. Руководитель необязателен. Дополнительная модельная финальная
            приёмка отключена для этого режима. Обращения к тестировщику и разработчикам могут расходовать
            токены; локальный прогон сам не вызывает модель.
          </small>
          <small className="muted">
            Профиль проверяет только описанные сценарии, не всё приложение. Автоматический PASS от модели не
            принимается. Слияние, push и пользовательская приёмка остаются отдельными действиями.
          </small>
          {acceptanceReason && (
            <small className="warning" role="status">
              {acceptanceReason}
            </small>
          )}
        </>
      )}
    </section>
  )
}

export function AcceptanceDetails({ job }: { job: Job }) {
  const a = job.acceptance
  if (!a) return null
  const confirmed = acceptanceConfirmed(job)
  const latest = a.runs?.at(-1)
  return (
    <TaskDisclosure title="Защищённые функциональные тесты" className="acceptanceDetails">
      <div className="row spread wrap">
        <b>
          <ShieldCheck size={17} /> HTML / JS · локальный браузер
        </b>
        <span
          className={'badge ' + (confirmed ? 'ok' : a.status === 'blocked' ? 'danger' : 'muted')}
          role="status"
        >
          {acceptanceLabel(job)}
        </span>
      </div>
      <div className="row spread wrap">
        <b>
          Цикл {a.attempts || 0} из {a.maxAttempts}
        </b>
        <small>{a.attempts ? 'Проверки после реализации' : 'Реализация ещё не проверена'}</small>
      </div>
      <progress
        aria-label="Циклы функциональной проверки"
        value={Math.min(a.attempts || 0, a.maxAttempts)}
        max={a.maxAttempts}
      />
      <div className="stage stack">
        <b>Тестировщик: {a.tester.person || a.tester.name}</b>
        <small>{a.tester.preferredModel || 'Модель не записана'} · подготовка только файла проверок</small>
        <b>Разработчики</b>
        <small>
          {[
            ...new Set(
              job.steps.filter((s) => s.acceptanceRole === 'developer').map((s) => s.person || s.name),
            ),
          ].join(', ') || 'Этапы ещё не назначены'}
        </small>
      </div>
      <div className="stage stack frozenTests">
        <b>Набор проверок</b>
        <code>{a.testPath}</code>
        {a.sha256 ? (
          <>
            <small>Зафиксировано {a.count ?? '—'} сценариев · SHA-256</small>
            <code className="testHash">{a.sha256}</code>
            <small>Набор проверок не меняется между доработками.</small>
          </>
        ) : (
          <small>Тесты ещё не зафиксированы. Успешная функциональная проверка не подтверждена.</small>
        )}
      </div>
      {a.stopReason && (
        <small className="danger brief" role="alert">
          {a.stopReason}
        </small>
      )}
      {confirmed ? (
        <small className="ok">
          Зафиксированные сценарии прошли локальный прогон на проверенном снимке. Изменения снаружи Studio не
          подтверждены. Проверьте остальные требования перед ручной приёмкой.
        </small>
      ) : (
        <small className="muted">
          Успех подтверждает только реальный прогон зафиксированных сценариев, а не вывод модели или успешная
          исходная проверка.
        </small>
      )}
      {!a.runs?.length && <small className="muted">Прогонов ещё нет.</small>}
      {!!a.runs?.length && (
        <div className="stack acceptanceRunList" aria-label="История запусков проверок">
          <h3>История запусков проверок · {a.runs.length}</h3>
          {a.runs.map((run, i) => (
            <article key={i} className="stage stack acceptanceRun">
              <div className="row spread wrap">
                <b>
                  {run.phase === 'baseline'
                    ? 'Исходная проверка (до изменений)'
                    : 'Проверка после доработки · цикл ' + run.attempt}
                </b>
                <strong className={run.status === 'passed' ? 'ok' : 'danger'}>
                  {acceptanceRunStatus[run.status]}
                </strong>
              </div>
              <small>{run.summary}</small>
              <small className="muted">
                Длительность:{' '}
                {Number.isFinite(run.durationMs)
                  ? (run.durationMs / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' с'
                  : 'неизвестна'}
              </small>
              {run.phase === 'baseline' && (
                <small className="muted">
                  Исходная проверка фиксирует начальное состояние, а не приёмку результата.
                </small>
              )}
              {run.checks.length > 0 && (
                <ul className="acceptanceChecks">
                  {run.checks.map((c, n) => (
                    <li key={n}>
                      <b>{c.id}</b> ·{' '}
                      <span
                        className={c.status === 'passed' ? 'ok' : c.status === 'failed' ? 'danger' : 'muted'}
                      >
                        {acceptanceRunStatus[c.status]}
                      </span>
                      <div>{c.message}</div>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          ))}
        </div>
      )}
      {latest && latest.status !== 'passed' && (
        <small className="warning">Последний прогон не подтвердил выполнение набора тестов.</small>
      )}
    </TaskDisclosure>
  )
}
