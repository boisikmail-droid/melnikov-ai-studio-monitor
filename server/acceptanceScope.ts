// Test author owns only this declarative artifact. Developer stages can read
// the tests, but may never write them. Normal non-acceptance tasks are unchanged.
export const managedTestPath = 'tests/studio-acceptance.json' as const
export function isAcceptanceTestPath(file: string) {
  const normalized = file.replaceAll('\\', '/').toLowerCase()
  return /(^|\/)(?:tests?|__tests__|e2e)(?:\/|$)|\.(?:test|spec)\.[^/]+$/.test(normalized)
}
function variants(value: string): string[] {
  return [...value].reduce<string[]>(
    (all, ch) =>
      all.flatMap((prefix) => (/[a-z]/.test(ch) ? [prefix + ch, prefix + ch.toUpperCase()] : [prefix + ch])),
    [''],
  )
}
// All case spellings of the managed directory are denied, including Windows
// aliases in requests. Native resources are normalized project-relative paths.
// Conventional other test paths also receive denial + an independent witness.
export const acceptanceDenyPatterns = [
  ...new Set([
    ...variants('tests').map((dir) => dir + '/*'),
    'tests',
    '*/tests/*',
    '**/tests/**',
    'test/*',
    '*/test/*',
    '**/test/**',
    '__tests__/*',
    '*/__tests__/*',
    '**/__tests__/**',
    'e2e/*',
    '*/e2e/*',
    '**/e2e/**',
    '*.test.*',
    '*.spec.*',
  ]),
]
