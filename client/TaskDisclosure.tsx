import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type DisclosureCommand = { revision: number; action: 'expand' | 'collapse' }
export const TaskDisclosureContext = createContext<DisclosureCommand>({ revision: 0, action: 'expand' })
export function TaskDisclosure({
  title,
  children,
  className = '',
  initialOpen = true,
  nested = false,
}: {
  title: ReactNode
  children: ReactNode
  className?: string
  initialOpen?: boolean
  nested?: boolean
}) {
  const command = useContext(TaskDisclosureContext)
  const [expanded, setExpanded] = useState(initialOpen)
  useEffect(() => {
    if (command.revision) setExpanded(command.action === 'expand')
  }, [command.revision, command.action])
  return (
    <details
      className={(nested ? 'stage' : 'panel') + ' taskDisclosure ' + className}
      open={expanded}
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary className="taskDisclosureSummary">
        <strong>{title}</strong>
      </summary>
      <div className="stack taskDisclosureBody">{children}</div>
    </details>
  )
}
