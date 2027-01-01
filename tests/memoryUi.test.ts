import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyMemory,
  memoryChars,
  memoryRevision,
  memoryValidation,
  readMemoryResponse,
  sameMemory,
  memoryInfo,
} from '../client/memoryUi.ts'
import type { ProjectMemory } from '../shared.ts'

test('memory editor enforces all five fields independently and total, preserves valid multiline', () => {
  const s = emptyMemory()
  assert.equal(memoryChars(s), 0)
  assert.equal(memoryValidation(s), '')
  s.architecture = 'x'.repeat(1600)
  s.stack = 'x'.repeat(1600)
  s.conventions = 'x'.repeat(1600)
  assert.equal(memoryChars(s), 4800)
  assert.equal(memoryValidation(s), '')
  s.decisions = 'x'
  assert.match(memoryValidation(s), /4800/)
  s.decisions = ''
  s.architecture += 'x'
  assert.match(memoryValidation(s), /1600/)
  s.architecture = 'A\nB\tC'
  s.stack = ''
  s.conventions = ''
  assert.equal(memoryValidation(s), '')
  s.pitfalls = 'hidden\u202eformat'
  assert.match(memoryValidation(s), /управляющие/)
})
test('memory response accepts only exact count and saved record, distinguishes empty saved revision from no record', () => {
  assert.equal(readMemoryResponse({ memory: null }), null)
  const memory: ProjectMemory = {
    revision: '00000000-0000-0000-0000-000000000001',
    updated: '2026-12-30T00:00:00Z',
    chars: 0,
    sections: emptyMemory(),
  }
  assert.deepEqual(readMemoryResponse({ memory }), memory)
  assert.equal(memoryRevision(memory), memory.revision)
  assert.equal(memoryRevision(null), null)
  assert.match(memoryInfo(memory), /0 символов/)
  assert.throws(() => readMemoryResponse({ memory: { ...memory, chars: 1 } }), /Размер памяти/)
  assert.throws(
    () => readMemoryResponse({ memory: { ...memory, sections: { architecture: '...' } } }),
    /Некорректная/,
  )
  assert.throws(() => readMemoryResponse({ memory: { ...memory, updated: 'invalid' } }), /Некорректная/)
})
test('dirty comparison uses all sections exactly, including whitespace, and never compares current project as task snapshot', () => {
  const saved = { ...emptyMemory(), decisions: 'Approved decision' }
  const draft = { ...saved }
  assert.ok(sameMemory(draft, saved))
  draft.pitfalls = 'New fact'
  assert.ok(!sameMemory(draft, saved))
  assert.equal(saved.pitfalls, '')
  assert.ok(!sameMemory({ ...saved, decisions: saved.decisions + ' ' }, saved))
})
