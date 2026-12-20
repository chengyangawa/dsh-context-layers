import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import ContextLayersCompaction from '../src/engine.js'
import { hostFixture, textResponse } from './fixture.js'

const checkpoint = `<context-checkpoint version="1">
<context-summary>第一轮已经完成。</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>目标：继续当前任务；下一步：处理新的用户输入；完成标准：用户确认。</context-task>
</context-checkpoint>`

function user(text) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

test('manual layered compaction keeps the latest two real user turns and commits one checkpoint', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse('assistant reply ' + 'detail '.repeat(120))
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-manual'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (const text of ['first request ' + 'alpha '.repeat(300), 'second request ' + 'beta '.repeat(100), 'third request ' + 'gamma '.repeat(100)]) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }

  const result = await ctx.compaction.compactNow(handle.agent, new AbortController().signal)
  assert.ok(result)
  assert.equal(summaries.length, 1)

  const input = JSON.stringify(summaries[0].messages)
  assert.match(input, /first request/)
  assert.doesNotMatch(input, /second request/)
  assert.doesNotMatch(input, /third request/)

  const messages = handle.agent.session.deriveMessages()
  const text = JSON.stringify(messages)
  assert.doesNotMatch(text, /first request/)
  assert.doesNotMatch(text, /first.*alpha/i)
  assert.match(text, /<context-summary>第一轮已经完成。<\/context-summary>/)
  assert.match(text, /<context-task>目标：继续当前任务/)
  assert.match(text, /second request/)
  assert.match(text, /third request/)

  const summaryEvent = Array.from({ length: handle.agent.session.seq }, (_, seq) =>
    handle.agent.session.eventAt(seq)).find(event => event?.type === 'compaction/summary')
  assert.equal(summaryEvent?.data.llmStreamCall, true)
  assert.ok(Array.isArray(summaryEvent?.data.rawOutput))
  assert.equal(errors.length, 0)
})

test('a later compaction replays the prior checkpoint and lets the model merge it', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(`<context-checkpoint version="1">
<context-summary>合并摘要 ${summaries.length}</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>目标：继续当前任务；下一步：处理输入；完成标准：用户确认。</context-task>
</context-checkpoint>`)
      return
    }
    yield* textResponse('assistant reply ' + 'detail '.repeat(100))
  })

  await ctx.plugin(ContextLayersCompaction, { auto: false, retainTurns: 2, maxTokens: 512 }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-merge'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (const text of ['first', 'second', 'third']) {
    handle.agent.followup(user(text + ' ' + 'context '.repeat(250)))
    await handle.agent.whenIdle()
  }
  assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal))

  handle.agent.followup(user('fourth ' + 'context '.repeat(250)))
  await handle.agent.whenIdle()
  assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal))

  assert.equal(summaries.length, 2)
  assert.match(JSON.stringify(summaries[1].messages), /<context-summary>合并摘要 1<\/context-summary>/)
  assert.match(JSON.stringify(handle.agent.session.deriveMessages()), /<context-summary>合并摘要 2/)
  assert.equal(errors.length, 0)
})

test('automatic pressure compaction runs before the next step and preserves recent turns', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(`<context-checkpoint version="1">
<context-summary>自动压缩摘要</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>目标：继续；下一步：处理输入；完成标准：用户确认。</context-task>
</context-checkpoint>`)
      return
    }
    yield* textResponse('assistant reply ' + 'detail '.repeat(100))
  })

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-auto'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (const text of ['first auto ' + 'alpha '.repeat(300), 'second auto ' + 'beta '.repeat(100), 'third auto ' + 'gamma '.repeat(100)]) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }

  const total = ctx.tokenMeter.measure(handle.agent.session).totalTokens
  const thresholdRatio = Math.max(0.000001, (total - 1) / 1_048_576)
  await ctx.plugin(ContextLayersCompaction, {
    auto: true,
    retainTurns: 2,
    maxCompactionRetries: 0,
    thresholdRatio,
    maxTokens: 512,
  }).await()

  handle.agent.followup(user('fourth auto ' + 'delta '.repeat(100)))
  await handle.agent.whenIdle()

  assert.equal(summaries.length, 1)
  const messages = handle.agent.session.deriveMessages()
  const text = JSON.stringify(messages)
  assert.doesNotMatch(text, /first auto/)
  assert.match(text, /<context-summary>自动压缩摘要<\/context-summary>/)
  assert.match(text, /second auto/)
  assert.match(text, /third auto/)
  assert.match(text, /fourth auto/)
  assert.equal(errors.length, 0)
})

test('provider-confirmed context overflow compacts and retries once', async t => {
  let summaryCount = 0
  let failNextConversation = false
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaryCount += 1
      yield* textResponse(`<context-checkpoint version="1">
<context-summary>溢出后的摘要</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>（暂无）</context-task>
</context-checkpoint>`)
      return
    }
    if (failNextConversation) {
      failNextConversation = false
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'simulated overflow' } } }
      return
    }
    yield* textResponse('recovered reply')
  })

  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-overflow'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })
  for (const text of ['overflow first ' + 'alpha '.repeat(300), 'overflow second ' + 'beta '.repeat(100), 'overflow third ' + 'gamma '.repeat(100)]) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }

  failNextConversation = true
  await ctx.plugin(ContextLayersCompaction, {
    auto: true,
    retainTurns: 2,
    thresholdRatio: 1,
    maxOverflowRetries: 1,
    maxTokens: 512,
  }).await()

  handle.agent.followup(user('overflow fourth'))
  await handle.agent.whenIdle()

  assert.equal(summaryCount, 1)
  const text = JSON.stringify(handle.agent.session.deriveMessages())
  assert.match(text, /<context-summary>溢出后的摘要<\/context-summary>/)
  assert.match(text, /overflow fourth/)
  assert.match(text, /recovered reply/)
  assert.doesNotMatch(text, /overflow first/)
  assert.equal(errors.length, 0)
})

test('manual compaction treats a tiny token-fallback range as no compactable history', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse('assistant ' + 'detail '.repeat(600))
  }, { personaPrefix: 'system '.repeat(3000) })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-tiny-fallback'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (const text of ['first request', 'second request ' + 'beta '.repeat(600)]) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }

  const result = await ctx.compaction.compactNow(handle.agent, new AbortController().signal)
  assert.equal(result, null)
  assert.equal(summaries.length, 0)
  assert.equal(errors.length, 0)
})

test('manual compaction skips an older turn that is too small to summarize usefully', async t => {
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    yield* textResponse('ok')
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-tiny-turn'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (const text of ['old', 'newer', 'latest']) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }

  const result = await ctx.compaction.compactNow(handle.agent, new AbortController().signal)
  assert.equal(result, null)
  assert.equal(summaries.length, 0)
  assert.equal(errors.length, 0)
})

test('a failed summary leaves the surface unchanged and records the failed attempt', async t => {
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      yield* textResponse('plain prose without a checkpoint')
      return
    }
    yield* textResponse('assistant reply ' + 'detail '.repeat(120))
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-summary-failure'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (const text of ['failure first ' + 'alpha '.repeat(300), 'failure second ' + 'beta '.repeat(100), 'failure third ' + 'gamma '.repeat(100)]) {
    handle.agent.followup(user(text))
    await handle.agent.whenIdle()
  }

  const before = [...handle.agent.session.surface.nodes]
  await assert.rejects(
    ctx.compaction.compactNow(handle.agent, new AbortController().signal),
    /could not produce a smaller summary/,
  )
  assert.deepEqual([...handle.agent.session.surface.nodes], before)
  const text = JSON.stringify(handle.agent.session.deriveMessages())
  assert.match(text, /failure first/)
  assert.match(text, /failure second/)
  assert.match(text, /failure third/)

  const end = Array.from({ length: handle.agent.session.seq }, (_, seq) =>
    handle.agent.session.eventAt(seq)).find(event => event?.type === 'compaction/end')
  assert.match(end?.data.error, /layered summary: missing <context-checkpoint> wrapper/)
  assert.equal(errors.length, 0)
})
