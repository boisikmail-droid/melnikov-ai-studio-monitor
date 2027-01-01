import fs from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'

// Runtime is for these small, pure generated fixtures only. No host capabilities are exposed.
export async function verifyModules(project, scenario) {
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
  const modules = new Map()
  const edges = {}
  for (const name of scenario.targets) {
    const source = fs.readFileSync(join(project, name), 'utf8')
    assert.ok(source.length <= 8000, 'Unexpectedly large test module ' + name)
    assert.doesNotMatch(
      source,
      /\b(?:process|require|fetch|eval|Function|globalThis|WebAssembly|XMLHttpRequest)\b|\bimport\s*\(/,
      'Unexpected capability',
    )
    const module = new vm.SourceTextModule(source, { context, identifier: name })
    const deps = module.dependencySpecifiers.map((spec) => {
      assert.match(spec, /^\.\/[a-zA-Z0-9_-]+\.mjs$/)
      return spec.slice(2)
    })
    edges[name] = deps
    assert.deepEqual([...deps].sort(), [...(scenario.edges[name] || [])].sort(), 'Module contract ' + name)
    modules.set(name, module)
  }
  const eq = `
function same(a,b){
  if(Object.is(a,b))return true;
  if(a===null||b===null||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keysA=Object.keys(a).sort(),keysB=Object.keys(b).sort();
  return keysA.length===keysB.length&&keysA.every((k,i)=>k===keysB[i]&&same(a[k],b[k]));
}
function eq(actual,expected){if(!same(actual,expected))throw Error(JSON.stringify({actual,expected}));}
`
  const test = new vm.SourceTextModule(eq + '\n' + scenario.test, {
    context,
    identifier: 'acceptance-check.mjs',
  })
  await test.link((specifier) => {
    assert.match(specifier, /^\.\/[a-zA-Z0-9_-]+\.mjs$/)
    const m = modules.get(specifier.slice(2))
    assert.ok(m, 'Module not permitted: ' + specifier)
    return m
  })
  await test.evaluate({ timeout: 2000 })
  assert.equal(test.status, 'evaluated')
  return edges
}
