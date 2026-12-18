import type { State, Row, Project } from '../shared'
export const pages = [
  'Обзор',
  'Проекты',
  'Агенты',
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
  go: (page: string, project?: string, search?: string) => void
  post: (route: string, data: any) => Promise<any>
  theme: string
  setTheme: (s: string) => void
}
