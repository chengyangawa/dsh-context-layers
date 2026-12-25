import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import ContextLayers from '../src/engine.js'
import { applyLedger, continuityMessage, foldContinuity, initialContinuity, WORKSPACE_SOURCE } from '../src/continuity.js'
import { hostFixture, textResponse } from './fixture.js'

const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const checkpoint = '<context-checkpoint version="1"><context-summary>early history</context-summary><context-notes>none</context-notes><context-task>historical</context-task></context-checkpoint>'

test('ledger keeps only explicit keyed assertions, supports correcting and retracting them', () => {
  const a = applyLedger([], '@context constraint no-publish: Never publish\n@context decision retry: One retry', 'one')
  const b = applyLedger(a, '> @context forget no-publish\n```txt\n@context forget no-publish\n```\n@context decision retry: Two retries', 'two')
  const c = applyLedger(b, '@context forget no-publish', 'three')
  assert.deepEqual(a.map(entry => entry.source), ['one', 'one'])
  assert.deepEqual(b.map(entry => entry.value), ['Never publish', 'Two retries'])
  assert.deepEqual(c, [{ kind: 'decision', key: 'retry', value: 'Two retries', source: 'two' }])
})

test('worksite only recalls lost results, dedupes by path, and lists live owned jobs', () => {
  const events = [
    { type: 'tool/call', seq: 1, data: { name: 'read', callId: 'a', arguments: '{"file_path":"x"}' } },
    { type: 'tool/result', seq: 2, data: { message: { toolCallId: 'a', content: [] }, meta: { path: '/repo/x' } } },
    { type: 'tool/call', seq: 3, data: { name: 'edit', callId: 'b', arguments: '{"file_path":"x"}' } },
    { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'b', content: [] }, meta: { diffs: [{ path: '/repo/x' }] } } },
    { type: 'tool/call', seq: 5, data: { name: 'bash', callId: 't', arguments: '{"command":"pnpm test"}' } },
    { type: 'tool/result', seq: 6, data: { message: { toolCallId: 't', content: [{ type: 'text', text: 'failure\n[exit code: 1]' }] } } },
    { type: 'tool/call', seq: 7, data: { name: 'read', callId: 'c', arguments: '{"file_path":"missing"}' } },
    { type: 'tool/result', seq: 8, data: { message: { toolCallId: 'c', isError: true } } },
    { type: 'user/message', seq: 9, surfaceOp: { op: 'replace' }, data: { source: { kind: 'compact-checkpoint' } } },
  ]
  const state = events.reduce(foldContinuity, initialContinuity())
  assert.deepEqual(state.files, [{ path: '/repo/x', kind: 'edit', seq: 4 }])
  assert.equal(state.checks[0].status, 'exit 1')
  const ctx = { get: () => ({ list: () => [
    { id: 'bash-active', owner: 'mine', status: 'running' },
    { id: 'bash-done', owner: 'mine', status: 'completed' },
    { id: 'bash-foreign', owner: 'another', status: 'running' },
  ] }) }
  const agent = { session: { id: 'mine', surface: { nodes: [6, 9] } } }
  const config = { restoreWorkspace: true, rememberDecisions: true }
  const card = continuityMessage(ctx, agent, state, { messages: [] }, config)
  assert.match(card.content[0].text, /\/repo\/x/)
  assert.match(card.content[0].text, /bash-active/)
  assert.doesNotMatch(card.content[0].text, /pnpm test|bash-done|bash-foreign|missing/)
  const seen = foldContinuity(state, { type: 'user/message', data: card, seq: 10 })
  assert.equal(continuityMessage(ctx, agent, seen, { messages: [] }, config), undefined)
})

test('Agent carries an independent ledger through two compactions and emits a retraction', async t => {
  const requests = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    requests.push(request)
    yield* textResponse(request.purpose === 'compaction' ? checkpoint : 'details '.repeat(300))
  })
  await ctx.plugin(ContextLayers, { auto: false, background: false, maxTokens: 512 }).await()
  const { agent } = await ctx.agents.create({ sessionId: 'ledger-loop', agentOptions: { provider: 'test', model: 'test' } })
  const send = async text => { agent.followup(user(text)); await agent.whenIdle() }
  const compact = () => ctx.compaction.compactNow(agent, new AbortController().signal)
  const latest = () => requests.at(-1).messages.filter(msg => msg.source?.kind === WORKSPACE_SOURCE).at(-1)
  await send('@context constraint no-publish: Do not publish.'); await send('second'); await send('third')
  assert.ok(await compact())
  assert.equal(requests.at(-1).messages.some(msg => msg.source?.kind === WORKSPACE_SOURCE), false)
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /Do not publish/)
  await send('after compaction')
  const firstRestoration = latest()
  assert.match(firstRestoration.content[0].text, /no-publish|Do not publish/)
  const cards = agent.session.snapshotEvents().filter(e => e.data?.source?.kind === WORKSPACE_SOURCE)
  assert.equal(cards.length, 2)
  await send('fifth'); await send('sixth'); assert.ok(await compact())
  await send('after second compaction')
  assert.match(latest().content[0].text, /Do not publish/)
  await send('@context forget no-publish')
  assert.match(latest().content[0].text, /"ledger":\[\]/)
  assert.equal(errors.length, 0)
})
