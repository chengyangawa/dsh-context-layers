import assert from 'node:assert/strict'
import test from 'node:test'
import { createPolicyStore, parsePolicyCommand } from '../src/policy.js'
import { apply, Config } from '../index.js'
import { softPressure } from '../src/engine.js'

function storage() {
  const records = new Map()
  return { table(name) {
    if (!records.has(name)) records.set(name, new Map())
    const map = records.get(name)
    return { get: key => map.get(key), async put(key, value) { map.set(key, structuredClone(value)) }, async delete(key) { return map.delete(key) } }
  } }
}

const workspaces = [{ id: 'a', path: '/a' }, { id: 'b', path: '/b' }]
const registry = { list: () => workspaces, get: id => workspaces.find(w => w.id === id), async resolveByPath(path) { return path === '/alias' ? workspaces[0] : undefined } }
const session = (id, cwd = '/a') => ({ id, header: { cwd } })
const light = { complexity: 'light', memoryScope: 'temporary' }
const deep = { complexity: 'deep', memoryScope: 'workspace' }

test('policy commands validate enum pairs and action arity', () => {
  assert.deepEqual(parsePolicyCommand(''), { operation: 'status' })
  assert.deepEqual(parsePolicyCommand(' set light temporary '), { operation: 'set', policy: light })
  for (const input of ['default-reset x', 'set deep', 'set automatic session', 'set deep session x', 'status now']) {
    assert.equal(parsePolicyCommand(input), null)
  }
})

test('workspace defaults are isolated, overrides are per-session and survive reopening', async () => {
  const domain = storage()
  let policy = createPolicyStore(domain, () => registry)
  const a = session('one', '/alias'), sameWorkspace = session('two'), unrelated = session('three', '/b')
  assert.equal(policy.view(a).workspaceAvailable, false)
  await policy.resolveWorkspace(a)
  assert.equal(policy.view(a).source, 'global')
  await policy.change(a, 'default', deep)
  await policy.change(a, 'set', light)
  assert.equal(policy.effective(a).background, false)
  assert.equal(policy.effective(sameWorkspace).surfaceBudget, 131_072)
  assert.equal(policy.view(unrelated).complexity, 'standard')
  policy = createPolicyStore(domain, () => registry)
  await policy.resolveWorkspace(a)
  assert.equal(policy.view(a).source, 'session')
  assert.equal(policy.view(a).memoryScope, 'temporary')
  assert.equal((await policy.change(a, 'inherit')).source, 'workspace')
  assert.equal((await policy.change(a, 'default-reset')).source, 'global')
  await assert.rejects(policy.change(session('four', '/unregistered'), 'default', deep), /registered workspace/)
})

test('the Host command does not call the Agent and uses only its own session and workspace', async () => {
  let definition, store, dispose, currentRegistry
  const domain = { ...storage(), close() {} }
  await apply({
    storageDomain: { async open(spec) {
      // Match the installed DSH storage backend's unit/table identifier contract.
      for (const name of [spec.name, ...Object.keys(spec.tables)]) assert.match(name, /^[a-z][a-z0-9_]*$/u)
      assert.equal(spec.name, 'dsh_context_policy')
      return domain
    } },
    commands: { register(value) { definition = value } },
    get: () => currentRegistry,
    provide(key, value) { assert.equal(key, 'contextPolicy'); store = value },
    on() {}, effect(fn) { dispose = fn() },
  })
  const agent = { session: session('command-agent') }
  const invoke = (rawInput, signal = new AbortController().signal) => definition.handler({ agent, rawInput, signal })
  assert.equal(definition.recordInput, true)
  assert.deepEqual(await invoke(' --panel status'), await invoke(' status'))
  assert.equal((await invoke(' --panel invalid')).kind, 'error')
  assert.equal(JSON.parse((await invoke('status')).text).active, false)
  assert.equal(JSON.parse((await invoke('status')).text).workspaceAvailable, false)
  currentRegistry = registry
  assert.equal(JSON.parse((await invoke('status')).text).workspaceAvailable, true)
  assert.equal(JSON.parse((await invoke('default deep session')).text).source, 'workspace')
  assert.equal(JSON.parse((await invoke('status')).text).complexity, 'deep')
  store.markActive(agent.session)
  assert.equal(JSON.parse((await invoke(' --panel set light temporary')).text).active, true)
  assert.equal(store.effective(agent.session).memoryScope, 'temporary')
  assert.equal((await invoke('set deep workspace', AbortSignal.abort())).kind, 'error')
  assert.equal(store.effective(agent.session).complexity, 'light')
  dispose()
})

test('the public Host config supplies live defaults without replacing existing overrides', async () => {
  const config = Config({ complexity: 'light', memoryScope: 'temporary', summarizationProvider: 'vendor', summarizationModel: 'auto/model' })
  config.complexity = { get: () => complexity }
  config.summarizationModel = { get: () => model }
  config.useSessionModel = { get: () => follow }
  let complexity = 'light', model = 'auto/model', follow = false, store
  await apply({
    storageDomain: { open: async () => storage() }, commands: { register() {} },
    get: () => registry, effect() {}, on() {}, provide(_key, value) { store = value },
  }, config)
  const inherited = session('inherit'), overridden = session('override')
  await store.change(overridden, 'set', deep)
  assert.equal(store.view(inherited).complexity, 'light')
  assert.equal(store.view(inherited).memoryScope, 'temporary')
  assert.deepEqual(store.compression(), { provider: 'vendor', model: 'auto/model' })
  follow = true
  assert.deepEqual(store.compression(), { useSessionModel: true })
  follow = false
  complexity = 'standard'
  model = ''
  assert.equal(store.view(inherited).complexity, 'standard')
  assert.equal(store.view(overridden).complexity, 'deep')
  assert.equal(store.compression(), undefined)
})

test('soft pressure excludes system messages and request overhead but includes tool results and pending dialogue', () => {
  const session = { eventAt: seq => ({ type: ['system/message', 'user/message', 'tool/result'][seq] }) }
  const measured = { totalTokens: 43_000, surfaceTokens: 32_000, nodes: [20_000, 9_000, 3_000].map((tokens, seq) => ({ seq, tokens })) }
  assert.equal(softPressure(session, measured, 0, 16_384), false)
  assert.equal(softPressure(session, measured, 4383, 16_384), false)
  assert.equal(softPressure(session, measured, 4384, 16_384), true)
  assert.equal(softPressure(session, measured, 5000, 65_536), false)
  assert.equal(softPressure(session, measured, 5000, undefined), false)
})
