import type { State, Row, Project } from '../shared'
export const pages = [
  'Студия',
  'Проекты',
  'Агенты',
  'Конструктор',
  'Задачи',
  'События',
  'Поручения',
  'Файлы',
  'Ресурсы',
  'Уведомления',
  'Настройки',
]
export interface Props {
  state: State
  page: string
  project: string
  search: string
  events: Row[]
  projects: Project[]
  go: (page: string, project?: string, search?: string, action?: 'compose') => void
  post: (route: string, data: unknown) => Promise<any>
  refresh?: () => Promise<void>
  theme: string
  setTheme: (s: string) => void
}
