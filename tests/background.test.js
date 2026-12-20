import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import ContextLayersCompaction from '../src/engine.js'
import { hostFixture, textResponse } from './fixture.js'

const checkpoint = `<context-checkpoint version="1">
<context-summary>后台整理后的摘要。</context-summary>
<context-notes>保留最近两轮。</context-notes>
<context-task>目标：继续当前任务；下一步：处理新的用户输入；完成标准：用户确认。</context-task>
</context-checkpoint>`

const filler = 'context '.repeat(300)
const reply = 'assistant reply ' + 'detail '.repeat(150)

function user(text) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for background compaction')
    await delay(10)
  }
}

function successfulCompactions(session) {
  let count = 0
  for (let seq = 0; seq < session.seq; seq += 1) {
    const event = session.eventAt(seq)
    if (event?.type === 'compaction/end' && !event.data?.error) count += 1
  }
  return count
}

async function addTurns(handle, texts) {
  for (const text of texts) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }
}

test('idle background compaction folds old history after a new turn and keeps the last two', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse(reply)
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: true,
    backgroundIdleDelayMs: 5,
    backgroundMinIntervalMs: 0,
    retainTurns: 2,
    maxTokens: 512,
  }).await()

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-background'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  await addTurns(handle, [`first turn ${filler}`, `second turn ${filler}`])
  await delay(30)
  assert.equal(summaries.length, 0)
  assert.equal(successfulCompactions(handle.agent.session), 0)

  handle.agent.followup(user(`third turn ${filler}`))
  await handle.agent.whenIdle()
  await waitFor(() => summaries.length === 1 && successfulCompactions(handle.agent.session) === 1)

  const firstInput = JSON.stringify(summaries[0].messages)
  assert.match(firstInput, /first turn/)
  assert.doesNotMatch(firstInput, /second turn/)
  assert.doesNotMatch(firstInput, /third turn/)
  const firstMessages = JSON.stringify(handle.agent.session.deriveMessages())
  assert.doesNotMatch(firstMessages, /first turn/)
  assert.match(firstMessages, /<context-summary>后台整理后的摘要。<\/context-summary>/)
  assert.match(firstMessages, /second turn/)
  assert.match(firstMessages, /third turn/)

  await delay(40)
  assert.equal(summaries.length, 1)

  handle.agent.followup(user(`fourth turn ${filler}`))
  await handle.agent.whenIdle()
  await waitFor(() => summaries.length === 2 && successfulCompactions(handle.agent.session) === 2)

  const secondInput = JSON.stringify(summaries[1].messages)
  assert.match(secondInput, /<context-summary>后台整理后的摘要。<\/context-summary>/)
  assert.match(secondInput, /second turn/)
  assert.doesNotMatch(secondInput, /third turn/)
  assert.equal(errors.length, 0)
})

test('background compaction respects the minimum interval between runs', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse(reply)
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: true,
    backgroundIdleDelayMs: 5,
    backgroundMinIntervalMs: 300,
    retainTurns: 2,
    maxTokens: 512,
  }).await()

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-background-cooldown'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  await addTurns(handle, [`first turn ${filler}`, `second turn ${filler}`, `third turn ${filler}`])
  await waitFor(() => summaries.length === 1 && successfulCompactions(handle.agent.session) === 1)

  handle.agent.followup(user(`fourth turn ${filler}`))
  await handle.agent.whenIdle()
  await delay(80)
  assert.equal(summaries.length, 1)

  await waitFor(() => summaries.length === 2 && successfulCompactions(handle.agent.session) === 2)
  assert.equal(errors.length, 0)
})

test('a manual compaction suppresses an immediate redundant background run', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse(reply)
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: true,
    backgroundIdleDelayMs: 200,
    backgroundMinIntervalMs: 0,
    retainTurns: 2,
    maxTokens: 512,
  }).await()

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-background-manual'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  await addTurns(handle, [`first turn ${filler}`, `second turn ${filler}`, `third turn ${filler}`])
  const manual = await ctx.compaction.compactNow(handle.agent, new AbortController().signal)
  assert.ok(manual)
  assert.equal(summaries.length, 1)

  await delay(300)
  assert.equal(summaries.length, 1)
  assert.equal(successfulCompactions(handle.agent.session), 1)
  assert.equal(errors.length, 0)
})

test('background compaction skips subagent sessions by default', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse(reply)
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: true,
    backgroundIdleDelayMs: 5,
    backgroundMinIntervalMs: 0,
    backgroundIncludeSubagents: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-background-subagent'),
    meta: { agentPreset: 'test', origin: 'subagent' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  await addTurns(handle, [`first turn ${filler}`, `second turn ${filler}`, `third turn ${filler}`])
  await delay(40)
  assert.equal(summaries.length, 0)
  assert.equal(successfulCompactions(handle.agent.session), 0)
  assert.equal(errors.length, 0)
})
