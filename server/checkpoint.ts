import type { Stage, StageCheckpoint } from '../shared.ts'
import { redact } from './projects.ts'

function details(report: string) {
  const issues: string[] = [],
    criteria: string[] = [],
    next: string[] = []
  let section: string[] | undefined
  for (const line of report.split(/\r?\n/)) {
    const text = line
      .trim()
      .replace(/^(?:#{1,6}|[-*•]|\d+[.)])\s+/, '')
      .replaceAll('**', '')
    const match =
      /^(проблем[ыа]|блокировка|критери[ий](?: при[её]мки)?|следующий шаг)\s*(?::\s*(.*)|$)/iu.exec(text)
    if (match) {
      const key = match[1].toLowerCase()
      section = key.startsWith('критер') ? criteria : key.startsWith('следующий') ? next : issues
    } else if (!/^\s*(?:[-*•]|\d+[.)])\s+/.test(line)) {
      section = undefined
    }
    const value = (match ? match[2] : text)?.trim()
    if (section && value && !/^(?:нет[.!]?|[-—])$/i.test(value) && section.length < 10)
      section.push(value.slice(0, 300))
  }
  return {
    ...(issues.length && { issues }),
    ...(criteria.length && { criteria }),
    ...(next.length && { nextStep: next.join('; ').slice(0, 300) }),
  }
}

export function checkpoint(stage: Stage): StageCheckpoint {
  const report = redact(stage.result || stage.summary || '')
  return {
    status: stage.status,
    summary: report.replace(/\s+/g, ' ').trim().slice(0, 700),
    files: [...new Set(stage.files || [])].slice(0, 40).map(redact),
    checks: [...new Set(stage.checks || [])].slice(0, 20).map(redact),
    ...details(report),
  }
}

export function checkpointText(stage: Stage, limit?: number) {
  const c = stage.checkpoint || checkpoint(stage)
  const text = [
    c.issues?.length && 'Проблемы: ' + c.issues.join('; '),
    'Статус: ' + c.status,
    c.nextStep && 'Следующий шаг: ' + c.nextStep,
    c.criteria?.length && 'Критерии: ' + c.criteria.join('; '),
    'Файлы: ' + (c.files.join(', ') || 'нет'),
    'Проверки: ' + (c.checks.join('; ') || 'нет'),
    'Итог: ' + (c.summary || 'нет'),
  ]
    .filter(Boolean)
    .join(' · ')
  return redact(text).slice(0, limit === undefined ? undefined : Math.max(0, limit))
}
