import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import ContextLayersCompaction from '../src/engine.js'
import { hostFixture, textResponse } from './fixture.js'

const checkpoint = `<context-checkpoint version="1">
<context-summary>整理后的摘要</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>（暂无）</context-task>
</context-checkpoint>`

const filler = 'context '.repeat(300)
const reply = 'assistant reply ' + 'detail '.repeat(150)

function user(text) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

function goal(round) {
  return createUserMessage({
    source: { kind: 'goal', goalId: 'goal-1', revision: 1, round },
    content: [{ type: 'text', text: `goal round ${round} ${filler}` }],
  })
}

function schedule(text) {
  return createUserMessage({ source: { kind: 'schedule' }, content: [{ type: 'text', text }] })
}

test('goal continuation rounds count as real turns', async t => {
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
    background: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-goal-rounds'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  for (let round = 1; round <= 3; round += 1) {
    handle.agent.followup(goal(round))
    await handle.agent.whenIdle()
  }

  const result = await ctx.compaction.compactNow(handle.agent, new AbortController().signal, undefined, false)
  assert.ok(result)
  assert.equal(summaries.length, 1)
  const input = JSON.stringify(summaries[0].messages)
  assert.match(input, /goal round 1/)
  assert.doesNotMatch(input, /goal round 2/)
  assert.doesNotMatch(input, /goal round 3/)
  assert.equal(errors.length, 0)
})

test('one human prompt followed by goal rounds still keeps the last two real turns', async t => {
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
    background: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-human-goal-rounds'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  handle.agent.followup(user(`initial human request ${filler}`))
  await handle.agent.whenIdle()
  for (let round = 1; round <= 3; round += 1) {
    handle.agent.followup(goal(round))
    await handle.agent.whenIdle()
  }

  const result = await ctx.compaction.compactNow(handle.agent, new AbortController().signal, undefined, false)
  assert.ok(result)
  assert.equal(summaries.length, 1)
  const input = JSON.stringify(summaries[0].messages)
  assert.match(input, /initial human request/)
  assert.match(input, /goal round 1/)
  assert.doesNotMatch(input, /goal round 2/)
  assert.doesNotMatch(input, /goal round 3/)

  const messages = JSON.stringify(handle.agent.session.deriveMessages())
  assert.doesNotMatch(messages, /initial human request/)
  assert.doesNotMatch(messages, /goal round 1/)
  assert.match(messages, /goal round 2/)
  assert.match(messages, /goal round 3/)
  assert.equal(errors.length, 0)
})

test('a user steering message stays in its turn and does not consume retention', async t => {
  let agent
  let conversationCalls = 0
  const summaries = []
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request)
      yield* textResponse(checkpoint)
      return
    }
    if (++conversationCalls === 2) agent.steer(user('steering within turn two'))
    yield* textResponse(reply)
  })
  await ctx.plugin(ContextLayersCompaction, { auto: false, background: false }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-user-steering'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })
  agent = handle.agent

  for (const text of ['turn one', 'turn two']) {
    agent.followup(user(`${text} ${filler}`))
    await agent.whenIdle()
  }
  const session = agent.session
  assert.equal(session.snapshotEvents().filter(event => event.type === 'turn/start').length, 2)
  assert.match(JSON.stringify(session.deriveMessages()), /steering within turn two/)

  // Disable token fallback, as idle background compaction does.
  const compact = () => ctx.compaction.compactNow(agent, new AbortController().signal, undefined, false)
  assert.equal(await compact(), null)
  assert.equal(summaries.length, 0)

  agent.followup(user(`turn three ${filler}`))
  await agent.whenIdle()
  assert.ok(await compact())
  assert.equal(summaries.length, 1)
  const input = JSON.stringify(summaries[0].messages)
  assert.match(input, /turn one/)
  assert.doesNotMatch(input, /turn two|turn three/)
  assert.match(JSON.stringify(session.deriveMessages()), /steering within turn two/)
  assert.equal(errors.length, 0)
})

test('steering an idle agent can still open a retained user turn', async t => {
  const { ctx, errors } = await hostFixture(t, () => textResponse(reply))
  await ctx.plugin(ContextLayersCompaction, { auto: false, background: false }).await()
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('layered-idle-steering'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })
  agent.followup(user(`turn one ${filler}`))
  await agent.whenIdle()
  for (const text of ['turn two', 'turn three']) {
    agent.steer(user(`${text} ${filler}`))
    await agent.whenIdle()
  }
  const session = agent.session
  assert.equal(session.snapshotEvents().filter(event => event.type === 'turn/start').length, 3)
  const range = ctx.compaction.selectRange(session, ctx.tokenMeter.measure(session), 2)
  const messages = session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === 'user')
  assert.equal(range?.start, messages[0].seq)
  assert.equal(range?.end, session.surface.nodes[session.surface.nodes.indexOf(messages[1].seq) - 1])
  assert.equal(errors.length, 0)
})

test('a schedule notice injected into a turn does not consume retention', async t => {
  const { ctx, errors } = await hostFixture(t, async function* () {
    yield* textResponse(reply)
  })

  await ctx.plugin(ContextLayersCompaction, {
    auto: false,
    background: false,
    retainTurns: 2,
    maxTokens: 512,
  }).await()
  const handle = await ctx.agents.create({
    sessionId: SessionId('layered-schedule-notice'),
    meta: { agentPreset: 'test' },
    agentOptions: { provider: 'test', model: 'test' },
  })

  handle.agent.followup(user(`user one ${filler}`))
  await handle.agent.whenIdle()
  handle.agent.followup(user(`user two ${filler}`))
  await handle.agent.whenIdle()
  handle.agent.inject(schedule('[SCHEDULE CHANGE] notice'))
  handle.agent.followup(user(`user three ${filler}`))
  await handle.agent.whenIdle()

  const session = handle.agent.session
  const nodes = session.surface.nodes.map(seq => ({ seq, event: session.eventAt(seq) }))
  const human = nodes.filter(node => node.event.data?.source?.kind === 'user')
  const notice = nodes.find(node => node.event.data?.source?.kind === 'schedule')
  assert.equal(human.length, 3)
  assert.ok(notice)
  assert.ok(notice.seq > human[1].seq, 'the notice should be newer than the retained human turn')

  const measurement = ctx.tokenMeter.measure(session)
  const range = ctx.compaction.selectRange(session, measurement, 2)
  assert.ok(range)
  assert.equal(range.start, human[0].seq)
  const beforeSecond = nodes[nodes.findIndex(node => node.seq === human[1].seq) - 1]
  assert.equal(range.end, beforeSecond.seq)
  assert.equal(errors.length, 0)
})
