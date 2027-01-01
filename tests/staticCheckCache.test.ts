import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StaticCheckCache } from '../server/staticCheckCache.ts'
import { Lang, parse } from '@ast-grep/napi'

const input = (source = 'const a = 1') => ({
  project: 'project-a',
  file: 'app.js',
  kind: 'ast-grep:0.51.4:javascript',
  bytes: Buffer.from(source),
})

test('static syntax: exact source, project and check only; hit does not parse again', () => {
  const cache = new StaticCheckCache()
  let calls = 0
  const run = (identity = input()) =>
    cache.run(identity, () => {
      calls++
      const failure = parse(Lang.JavaScript, identity.bytes.toString())
        .root()
        .find({ rule: { kind: 'ERROR' } })
      return failure ? { checked: false, failure: 'syntax error' } : { checked: true }
    })
  assert.deepEqual(run(), { checked: true, hit: false })
  assert.deepEqual(run(), { checked: true, hit: true })
  assert.equal(calls, 1)
  assert.equal(run(input('const a = 2')).hit, false) // Same length, different bytes.
  assert.equal(run({ ...input(), file: 'other.js' }).hit, false)
  assert.equal(run({ ...input(), project: 'project-b' }).hit, false)
  assert.equal(run({ ...input(), kind: 'ast-grep:other:javascript' }).hit, false)
  for (let i = 0; i < 2; i++)
    assert.deepEqual(run(input('const a = ;')), { checked: false, failure: 'syntax error', hit: false })
  assert.equal(calls, 7)
  assert.equal(run().hit, true)
})

test('static syntax: skipped checks, failures, and exceptions never become a cached pass', () => {
  const cache = new StaticCheckCache()
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(
      cache.run(input(), () => ({ checked: false })),
      { checked: false, hit: false },
    )
    assert.deepEqual(
      cache.run(input(), () => ({ checked: false, failure: 'invalid' })),
      {
        checked: false,
        failure: 'invalid',
        hit: false,
      },
    )
    assert.throws(
      () =>
        cache.run(input(), () => {
          throw new Error('parser failed')
        }),
      /parser failed/,
    )
  }
  assert.equal(cache.run(input(), () => ({ checked: true })).hit, false)
  assert.equal(cache.run(input(), () => ({ checked: true })).hit, true)
})

test('static syntax: cache is bounded by LRU and TTL, not extended by hits', () => {
  let now = 0
  const cache = new StaticCheckCache(2, 10, () => now)
  const check = () => ({ checked: true })
  const a = input('a'),
    b = input('b'),
    c = input('c')
  assert.equal(cache.run(a, check).hit, false)
  assert.equal(cache.run(b, check).hit, false)
  now = 5
  assert.equal(cache.run(a, check).hit, true)
  assert.equal(cache.run(c, check).hit, false)
  assert.equal(cache.run(b, check).hit, false) // oldest unused entry evicted
  assert.equal(cache.run(a, check).hit, false)
  now = 15
  assert.equal(cache.run(a, check).hit, false)
  assert.equal(cache.run(a, check).hit, true)
  now = 25
  assert.equal(cache.run(a, check).hit, false)
  // Separate explicit no-sliding expiration check.
  const second = new StaticCheckCache(2, 10, () => now)
  assert.equal(second.run(a, check).hit, false)
  now = 34
  assert.equal(second.run(a, check).hit, true)
  now = 35
  assert.equal(second.run(a, check).hit, false)
})
