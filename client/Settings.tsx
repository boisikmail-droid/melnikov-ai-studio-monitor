import React, { useState } from 'react'
import type { Props } from './contract'
import { kinds } from './model'
import { Download, Save, Trash2 } from 'lucide-react'
export default function Settings({ state, post, theme, setTheme }: Props) {
  const [cfg, c] = useState(state.settings),
    [msg, m] = useState(''),
    [target, t] = useState(''),
    [confirm, v] = useState('')
  const proj = state.projects.find((x) => x.id === target)
  const [budget, b] = useState(0),
    [muted, u] = useState<string[]>([])
  async function save() {
    if (
      cfg.days &&
      (!state.settings.days || cfg.days < state.settings.days) &&
      !window.confirm('Очистить записи старше ' + cfg.days + ' дн.?')
    )
      return
    if (
      cfg.desktop &&
      (!('Notification' in window) || (await Notification.requestPermission()) !== 'granted')
    ) {
      m('Уведомления не разрешены браузером')
      return
    }
    try {
      await post('/api/settings', cfg)
      if (proj) await post('/api/project', { id: target, budget, muted })
      m('Настройки сохранены · ' + new Date().toLocaleTimeString())
    } catch {
      m('Не удалось сохранить настройки')
    }
  }
  function download(csv: boolean) {
    const rows = state.events
      .filter((e) => e.usage && (!target || target === e.project))
      .map((e) => ({
        time: e.time,
        project: state.projects.find((p) => p.id === e.project)?.name,
        session: e.session,
        agent: e.name || e.role,
        task: e.task,
        model: e.model,
        source: e.source,
        ...e.usage,
      }))
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))]
    const quote = (v: any) =>
      '"' +
      String(v ?? '')
        .replace(/^[\s]*[=+@-]/, "'$&")
        .replaceAll('"', '""') +
      '"'
    const data = csv
      ? '\uFEFF' +
        [keys.join(';'), ...rows.map((r) => keys.map((k) => quote((r as any)[k])).join(';'))].join('\r\n')
      : JSON.stringify(rows, null, 2)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type: csv ? 'text/csv' : 'application/json' }))
    a.download = 'tokens.' + (csv ? 'csv' : 'json')
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((v) => v !== x) : [...list, x])
  const off = proj ? muted : cfg.muted
  return (
    <div className="stack prefs">
      <div className="toolbar">
        <button className="primary" onClick={save}>
          <Save />
          Сохранить настройки
        </button>
        <span role="status">{msg}</span>
      </div>
      <div className="agentGrid">
        <section className="panel stack">
          <h2>Приложение · v{state.version}</h2>
          <label>
            Тема
            <select value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="dark">Тёмная</option>
              <option value="light">Светлая</option>
            </select>
          </label>
          <label>
            Порт после перезапуска · сейчас {state.port}
            <input
              type="number"
              min="1024"
              max="65535"
              value={cfg.port}
              onChange={(e) => c({ ...cfg, port: +e.target.value })}
            />
          </label>
          <label>
            Обновление, с · от 1 до 600
            <input
              type="number"
              value={cfg.interval}
              onChange={(e) => c({ ...cfg, interval: +e.target.value })}
            />
          </label>
          {(
            [
              ['codex', 'Читать журналы Codex'],
              ['files', 'Наблюдать за файлами'],
              ['full', 'Сохранять тексты новых сообщений с маскированием'],
              ['desktop', 'Системные уведомления при открытой вкладке'],
            ] as const
          ).map(([k, label]) => (
            <label key={k}>
              <input type="checkbox" checked={cfg[k]} onChange={() => c({ ...cfg, [k]: !cfg[k] })} />
              {label}
            </label>
          ))}
          <label>
            Ключ API Kimi · исполнители студии
            <input
              type="password"
              autoComplete="off"
              value={cfg.kimiKey}
              placeholder="Не сохранён"
              onChange={(e) => c({ ...cfg, kimiKey: e.target.value })}
            />
          </label>
          <small>
            Нужен для ролей Kimi в студии. Подходят платформенный ключ (platform.kimi.ai) и ключ подписки
            Kimi Code из консоли kimi.ai/code (sk-kimi-…). Хранится в профиле на этом компьютере, в журнал
            и отчёты не попадает. Задания и файлы передаются в API Moonshot. Для полноценного агента с
            правкой файлов и запуском команд установите Kimi Code CLI (npm install -g @moonshot-ai/kimi-code)
            и добавьте роли «Kimi Code · CLI» — они работают через вашу подписку без передачи данных
            сторонним сервисам.
          </small>
        </section>
        <section className="panel stack">
          <h2>Бюджеты и уведомления</h2>
          <select
            aria-label="Область бюджета"
            value={target}
            onChange={(e) => {
              const x = state.projects.find((p) => p.id === e.target.value)
              t(e.target.value)
              b(x?.budget || 0)
              u(x?.muted || [])
            }}
          >
            <option value="">Вся система</option>
            {state.projects.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
          <label>
            Токенов в сутки · 0 отключает бюджет
            <input
              type="number"
              value={proj ? budget : cfg.budget}
              onChange={(e) => (proj ? b(+e.target.value) : c({ ...cfg, budget: +e.target.value }))}
            />
          </label>
          <div className="toolbar">
            Общие пороги{' '}
            {[50, 70, 90, 100].map((x) => (
              <label key={x}>
                <input
                  type="checkbox"
                  checked={cfg.thresholds.includes(x)}
                  onChange={() => c({ ...cfg, thresholds: toggle(cfg.thresholds, x) })}
                />
                {x}%
              </label>
            ))}
          </div>
          <div className="checkGrid">
            {Object.entries(kinds).map(([k, label]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={!off.includes(k)}
                  onChange={() => (proj ? u(toggle(off, k)) : c({ ...cfg, muted: toggle(off, k) }))}
                />
                {label}
              </label>
            ))}
          </div>
          <small>
            Перед сменой проекта сохраните изменения. Общие отключения действуют для всех проектов.
          </small>
        </section>
        <section className="panel stack">
          <h2>Хранение и экспорт</h2>
          <label>
            Дней хранения · 0 без ограничения
            <input type="number" value={cfg.days} onChange={(e) => c({ ...cfg, days: +e.target.value })} />
          </label>
          <div className="toolbar">
            <button onClick={() => download(true)}>
              <Download />
              CSV
            </button>
            <button onClick={() => download(false)}>
              <Download />
              JSON
            </button>
            <button
              onClick={() =>
                post('/api/backup', {})
                  .then((r) => m('Резервная копия · ' + r.file))
                  .catch(() => {})
              }
            >
              Резервная копия
            </button>
          </div>
          <small>
            Экспорт токенов · {proj?.name || 'Все проекты'}. Копия включает всю базу, в том числе сохранённые
            тексты.
          </small>
          <details>
            <summary className="danger">Очистка общей истории</summary>
            <p>
              События и метрики будут удалены. Созданные в студии задачи, инструкции и отчёты сохранятся. Для
              подтверждения введите УДАЛИТЬ.
            </p>
            <div className="toolbar">
              <input value={confirm} onChange={(e) => v(e.target.value)} />
              <button
                disabled={confirm !== 'УДАЛИТЬ'}
                onClick={() =>
                  post('/api/clear', { confirm })
                    .then(() => {
                      v('')
                      m('История очищена')
                    })
                    .catch(() => {})
                }
              >
                <Trash2 />
                Удалить историю
              </button>
            </div>
          </details>
        </section>
        <section className="panel stack">
          <h2>Диагностика</h2>
          {Object.entries(state.diagnostics).map(([key, val]) => (
            <div key={key} className="row spread">
              <b>{key}</b>
              <span className={val ? 'muted' : 'ok'}>{val || 'Работает'}</span>
            </div>
          ))}
          <span>
            События · {state.events.length} из {state.count}
          </span>
          {state.projects.map((x) => (
            <div key={x.id}>
              {x.name} · {x.error || (x.archived ? 'В архиве' : x.paused ? 'На паузе' : 'Подключён')} ·{' '}
              {x.git ? 'Git' : 'Без Git'} · {x.tasks.length} задач
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}
