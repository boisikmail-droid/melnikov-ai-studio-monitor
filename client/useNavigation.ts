import { useEffect, useState } from 'react'
import { pages, type Props } from './contract'
import type { State } from '../shared'
import type { Open, Modal } from './AppDialogs'

const route = () => {
  const [index, project = ''] = location.hash.slice(1).split('/')
  return { page: pages[Number(index)] || pages[0], project, compose: history.state?.compose === true }
}

export function useNavigation(state: State | undefined | null, setError: (message: string) => void) {
  const [{ page, project, compose }, setRoute] = useState(route)

  const [modal, setModal] = useState<Modal>()
  const [search, setSearch] = useState('')
  const open: Open = (m) => {
    setError('')
    setModal(m)
  }
  const go: Props['go'] = (next, id = project, q = '', action) => {
    open()
    const hash = '#' + pages.indexOf(next) + '/' + id
    const create = action === 'compose'
    if (location.hash !== hash || create !== compose) history.pushState({ compose: create }, '', hash)
    setRoute({ page: next, project: id, compose: create })
    setSearch(q)
    window.scrollTo(0, 0)
  }
  useEffect(() => {
    const pop = () => {
      setRoute(route())
      setModal(undefined)
      setSearch('')
    }
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setModal('find')
      }
    }
    window.addEventListener('popstate', pop)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('popstate', pop)
      window.removeEventListener('keydown', key)
    }
  }, [])

  useEffect(() => {
    if (state && project && !state.projects.some((p) => p.id === project)) {
      history.replaceState(null, '', '#' + pages.indexOf(page) + '/')
      setRoute({ page, project: '', compose: false })
    }
  }, [state, page, project])

  return { page, project, compose, modal, search, open, go }
}
