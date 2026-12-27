export class InputError extends Error {}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new InputError('Ожидается JSON-объект')
  return value as Record<string, unknown>
}
export function parseBody(body: string) {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    throw new InputError('Некорректный JSON запроса')
  }
  return object(value)
}
export function requiredString(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) throw new InputError('Укажите ' + label)
  return value
}
export function apiError(error: unknown, route: string) {
  if (error instanceof InputError) return error.message
  if (error instanceof Error && error.message === 'duplicate') return 'Проект уже подключён'
  // Не возвращаем произвольные сообщения ОС/SQLite: они могут содержать закрытые данные.
  switch (route) {
    case '/api/diff':
      return 'Git diff недоступен. Проверьте Git, HEAD и размер изменений.'
    case '/api/add':
    case '/api/discover':
      return 'Не удалось открыть папку проекта. Проверьте абсолютный путь и права доступа.'
    case '/api/create-project':
      return 'Не удалось создать проект. Проверьте родительскую папку и права записи.'
    case '/api/project':
      return 'Не удалось сохранить параметры проекта.'
    case '/api/settings':
      return 'Не удалось сохранить настройки монитора.'
    default:
      return 'Не удалось выполнить запрос к локальному серверу.'
  }
}
