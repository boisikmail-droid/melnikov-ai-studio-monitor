import { useState } from 'react'
import { workers } from '../workers'
import { executable } from './executionModels'
import { localProvider } from '../shared'
import type { Props } from './contract'
import type { Estimate, Mode } from './Economy'
import { validBudget } from './studioFormat'
import { graphAttachmentId, type GraphAttachment } from './graphifyUi'
import { acceptanceDeveloper, acceptanceTester, acceptanceProfile } from './acceptanceUi'

// Draft state lives in Studio so switching tabs preserves unfinished tasks.
export function useJobDraft(p: Props) {
  const [project, setProjectId] = useState(
    p.project || p.projects.find((x) => !x.paused && !x.archived && !x.error)?.id || '',
  )
  const [acceptanceEnabled, updateAcceptanceEnabled] = useState(false)
  const [testerId, setTesterId] = useState('')
  const [graphAttachment, setGraphAttachment] = useState<GraphAttachment>()
  const setProject = (id: string) => {
    if (id !== project) {
      setGraphAttachment(undefined)
      setTesterId('')
    }
    setProjectId(id)
  }
  const [team, setTeam] = useState<string[] | null>(null)
  const [plannerId, setPlannerId] = useState('')
  const [title, setTitle] = useState(''),
    [description, setDescription] = useState('')
  const [finalReview, setFinalReview] = useState(false)
  const setAcceptanceEnabled = (enabled: boolean) => {
    updateAcceptanceEnabled(enabled)
    if (enabled) setFinalReview(false)
    else setTesterId('')
  }
  const [mode, setMode] = useState<Mode>('ECO')
  const [localName, setLocalName] = useState('')
  const [starting, setStarting] = useState(false)
  const [localError, setLocalError] = useState(false)
  const [budget, setBudget] = useState('0')
  const [recommendation, recommend] = useState<{ key: string; estimate: Estimate }>()
  const { studio } = p.state
  const members = studio?.teams[project] || []
  const roster = workers([], studio?.agents)
    .filter((r) => members.includes(r.id) && executable(r))
    .sort((a, b) => Number(b.roleId === 'lead') - Number(a.roleId === 'lead'))
  const testers = roster.filter(acceptanceTester)
  const selectedTester = testers.find((r) => r.id === testerId)
  const eligibleRoster = acceptanceEnabled ? roster.filter(acceptanceDeveloper) : roster
  const localIds = eligibleRoster
    .filter((r) => localProvider(r.provider, r.preferredModel) && r.roleId !== 'lead')
    .map((r) => r.id)
  const leads = roster.filter((r) => r.roleId === 'lead')
  const available = eligibleRoster.filter((r) => r.roleId !== 'lead').map((r) => r.id)
  const ids = [
    ...new Set(team ?? (leads.length ? leads.slice(0, 1) : roster.slice(0, 1)).map((r) => r.id)),
  ].filter((id) => eligibleRoster.some((r) => r.id === id))
  const chosenWorkers = ids.map((id) => roster.find((r) => r.id === id)!).filter(Boolean)
  const leader = leads.find((r) => r.id === plannerId) || leads[0]
  const externalPlanner = leader && !localProvider(leader.provider, leader.preferredModel)
  const pickedExecutors = chosenWorkers.filter((r) => r.roleId !== 'lead')
  const planWorkers =
    acceptanceEnabled || pickedExecutors.length ? pickedExecutors : roster.filter((r) => r.roleId !== 'lead')
  const acceptanceReason = !acceptanceEnabled
    ? ''
    : !selectedTester
      ? 'Выберите отдельного тестировщика QA из команды проекта.'
      : !chosenWorkers.length
        ? 'Отметьте хотя бы одного разработчика с правом записи.'
        : ''
  const provider = 'opencode' as const
  const selected = p.projects.find((x) => x.id === project)
  const graphId = graphAttachmentId(graphAttachment, project)
  const graphReason =
    graphAttachment?.project === project && (!graphId || !selected?.graphify?.enabled)
      ? 'Выбранный Graphify больше не подтверждён. Повторите запрос или исключите его из задачи.'
      : ''
  const graphSettings = graphId
    ? { graphContextId: graphId, graphPolicy: 'initial-orientation' as const }
    : {}
  const estimateKey = JSON.stringify([
    project,
    title,
    description,
    ids,
    studio?.roles,
    graphId,
    acceptanceEnabled,
    testerId,
  ])
  const settings = {
    mode,
    provider,
    budget: Number(budget),
    parallelism: 1,
    finalReview: acceptanceEnabled ? false : finalReview,
    ...(acceptanceEnabled && selectedTester
      ? { acceptance: { profile: acceptanceProfile, testerId: selectedTester.id } }
      : {}),
    ...graphSettings,
  }
  const needsReviewParticipants = finalReview && ids.length < 2
  const limitsOK = validBudget(budget)
  return {
    project,
    setProject,
    graphAttachment,
    setGraphAttachment,
    acceptanceEnabled,
    setAcceptanceEnabled,
    testerId,
    setTesterId,
    testers,
    selectedTester,
    acceptanceReason,
    graphReason,
    graphSettings,
    setTeam,
    setPlannerId,
    title,
    setTitle,
    description,
    setDescription,
    finalReview,
    setFinalReview,
    mode,
    setMode,
    localName,
    setLocalName,
    starting,
    setStarting,
    localError,
    setLocalError,
    budget,
    setBudget,
    recommendation,
    recommend,
    roster,
    localIds,
    leads,
    available,
    ids,
    chosenWorkers,
    leader,
    externalPlanner,
    pickedExecutors,
    planWorkers,
    planProvider: provider,
    provider,
    selected,
    estimateKey,
    settings,
    needsReviewParticipants,
    limitsOK,
  }
}
export type JobDraft = ReturnType<typeof useJobDraft>
export type Submit = <T>(data: unknown, success?: (result: T) => void) => Promise<void>
