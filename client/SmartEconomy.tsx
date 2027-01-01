import type { Row } from '../shared'
import { countLabel, median, msLabel, timingTotals } from './economyMetrics'
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <small>{label}</small>
      <strong>{value}</strong>
    </div>
  )
}
function sample(values: number[]) {
  return values.length ? msLabel(median(values)) + ' · n=' + countLabel(values.length) : '—'
}
export function SmartEconomy({ events, since }: { events: Row[]; since: number }) {
  const s = timingTotals(events, since),
    pf = s.preflight,
    qa = s.checks
  const pfCount = pf.hits + pf.misses,
    checkCount = qa.hits + qa.misses + qa.skipped + qa.failed
  const observed =
    s.prepare.length + s.queue.length + s.firstEvent.length + s.complete.length + s.turns + checkCount > 0
  return (
    <section className="panel stack smartEconomy">
      <h3>Smart Economy · измерения</h3>
      <small>
        Кеш технических метаданных уменьшает повторную подготовку. Кеш синтаксиса предотвращает повтор одного
        и того же статического разбора. Это не кеш ответов модели и не подтверждение работоспособности
        приложения.
      </small>
      {!observed && <div className="empty">В выбранном периоде пока нет измерений Smart Economy.</div>}
      <div className="tokenStats economyMeasure">
        <Metric label="Preflight · попадания" value={pfCount ? countLabel(pf.hits) : '—'} />
        <Metric label="Preflight · промахи" value={pfCount ? countLabel(pf.misses) : '—'} />
        <Metric
          label="Preflight · объединено"
          value={pfCount || pf.coalesced ? countLabel(pf.coalesced) : '—'}
        />
        <Metric label="Ожидание локального слота · медиана" value={sample(s.queue)} />
        <Metric label="Подготовка · медиана" value={sample(s.prepare)} />
        <Metric label="Preflight · медиана" value={sample(pf.times)} />
        <Metric label="Первое событие CLI · медиана" value={sample(s.firstEvent)} />
        <Metric label="Первый ответ/инструмент · медиана" value={sample(s.firstVisible)} />
        <Metric label="Работа CLI · медиана" value={sample(s.complete)} />
        <Metric label="Интервал хода · медиана" value={sample(s.turnTimes)} />
        <Metric label="Завершённых ходов" value={s.turns ? countLabel(s.turns) : '—'} />
        <Metric
          label="Попытки с неполным результатом"
          value={s.complete.length ? countLabel(s.incompleteAttempts) : '—'}
        />
        <Metric
          label="Ходы без данных расхода"
          value={s.knownUsageTurns + s.missingUsageTurns ? countLabel(s.missingUsageTurns) : '—'}
        />
        <Metric label="Синтаксис · попадания" value={checkCount ? countLabel(qa.hits) : '—'} />
        <Metric label="Синтаксис · промахи" value={checkCount ? countLabel(qa.misses) : '—'} />
        <Metric label="Синтаксис · пропущено" value={checkCount ? countLabel(qa.skipped) : '—'} />
        <Metric label="Синтаксис · ошибки" value={checkCount ? countLabel(qa.failed) : '—'} />
        <Metric label="Чтение и проверка · медиана" value={sample(qa.times)} />
      </div>
      <small className="muted">
        Медианы по зарегистрированным событиям (n — число измерений); не A/B-сравнение разных задач. Время до
        первого события/ответа или инструмента CLI не равно TTFT; скорость генерации неизвестна. Кеш
        технического каталога — до 60 секунд: версия CLI, политика, роль, авторизация и локальный профиль
        проверяются вновь. Изменение ключа или ошибка требуют свежего каталога. Кеш синтаксиса — до 10 минут,
        512 точных результатов; учитывает байты, проект, путь и вид проверки. Ошибки/пропуски не кешируются.
        Кеши сбрасываются при перезапуске. Изменение исходника требует свежей проверки. Права доступа
        проверяются при каждом запуске. Токены ниже — сообщённые данные, а не вычисленная экономия подписки
        или денег.
      </small>
    </section>
  )
}
