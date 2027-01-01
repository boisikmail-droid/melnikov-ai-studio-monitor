import type { SkillRef, StudioSkillSummary } from '../shared.ts'

export const skillLimit = 3
export const skillCharLimit = 2400
export const skillBodyLimit = 1800
export const skillKey = (r: SkillRef) => JSON.stringify([r.id, r.version, r.hash])
export const sameSkill = (a: SkillRef, b: SkillRef) => skillKey(a) === skillKey(b)
export const skillRef = ({ id, version, hash }: SkillRef): SkillRef => ({ id, version, hash })
export function skillSelection(refs: SkillRef[], catalog: StudioSkillSummary[]) {
  const selected = refs.map((r) => ({ ref: r, item: catalog.find((s) => sameSkill(r, s)) }))
  const missing = selected.filter((s) => !s.item)
  const chars = selected.reduce((n, s) => n + (s.item?.chars || 0), 0)
  const error = missing.length
    ? 'Версия навыка недоступна. Уберите её или явно выберите сохранённую версию.'
    : new Set(refs.map((r) => r.id)).size !== refs.length
      ? 'Выберите только одну версию каждого навыка.'
      : refs.length > skillLimit
        ? 'До ' + skillLimit + ' навыков на сотрудника.'
        : chars > skillCharLimit
          ? 'Общий объём навыков превышает ' + skillCharLimit + ' символов.'
          : selected.some(({ item }) => item && item.chars > skillBodyLimit)
            ? 'Превышен допустимый объём одного навыка.'
            : ''
  return { selected, chars, error }
}
export function selectSkill(refs: SkillRef[], ref: SkillRef) {
  return refs.some((r) => sameSkill(r, ref))
    ? refs.filter((r) => !sameSkill(r, ref))
    : [...refs.filter((r) => r.id !== ref.id), skillRef(ref)]
}
export const shortSkillHash = (s: SkillRef) => s.hash.slice(0, 12)
