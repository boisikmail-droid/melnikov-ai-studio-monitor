import type { Row, State } from '../shared.ts'

type Snapshot = Pick<State, 'events' | 'count' | 'projects' | 'history'>
export type HistoryPage = (before: number, after: number) => Promise<Row[]>
const pageSize = 2000
const order = (a: Row, b: Row) => b.time.localeCompare(a.time) || b.id - a.id

async function pages(before: number, after: number, load: HistoryPage) {
  const rows: Row[] = []
  while (before > after + 1) {
    const page = await load(before, after)
    rows.push(...page)
    if (page.length < pageSize) break
    const cursor = page.at(-1)!.id
    if (cursor >= before || cursor <= after) throw Error('Некорректный курсор истории')
    before = cursor
  }
  return rows
}
const unique = (rows: Row[]) => [...new Map(rows.map((row) => [row.id, row])).values()]

export async function syncHistory(
  previous: Snapshot | undefined,
  next: Snapshot,
  after: number,
  load: HistoryPage,
): Promise<Row[]> {
  const same = previous && previous.history?.generation === next.history?.generation
  if (same && previous) {
    if (!next.events.length && previous.events.length === next.count) return previous.events
    const projects = new Set(next.projects.map((p) => p.id))
    const kept = previous.events.filter(
      (e) => projects.has(e.project) && Date.parse(e.time) >= (next.history?.cutoff ?? 0),
    )
    let rows = unique([...next.events, ...kept])
    // Delta is newest-first; fetch only the missing range if the batch was capped.
    if (rows.length < next.count && next.events.length === pageSize && next.history) {
      rows = unique([...rows, ...(await pages(next.events.at(-1)!.id, after, load))])
    }
    if (rows.length === next.count) return rows.sort(order)
  } else if (!previous && next.events.length === next.count) {
    return next.events.slice().sort(order)
  }
  // Restart, clear or inconsistent concurrent snapshot: bounded full reconciliation.
  return unique(await pages(next.history ? next.history.high + 1 : Number.MAX_SAFE_INTEGER, 0, load)).sort(
    order,
  )
}
