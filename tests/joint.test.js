import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import ContextLayers from '../src/engine.js'
import { hostFixture, textResponse } from './fixture.js'

const taskCard = new URL('../../dsh-task-card/index.js', import.meta.url)

test('linked plugins do not repeat corrected user input after idle and manual compaction', {
  skip: !existsSync(taskCard) && 'requires the sibling dsh-task-card checkout',
}, async t => {
  const requests = []
  const oldHandoff = '<context-checkpoint version="1"><context-summary>讨论发布</context-summary><context-notes>（暂无）</context-notes><context-task>准备发布版本。</context-task></context-checkpoint>'
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    requests.push(request)
    yield* textResponse(request.purpose === 'compaction' ? oldHandoff : 'offline details '.repeat(400))
  })
  await ctx.plugin(await import(taskCard)).await()
  let engine
  const { agent } = await ctx.agents.create({
    sessionId: 'joint-context-plugins', agentOptions: { provider: 'test', model: 'test' },
    async setup(scope) {
      const group = scope.isolate('compaction')
      await group.plugin(ContextLayers, { auto: false, maxTokens: 512 }).await()
      engine = group.get('compaction')
    },
  })
  assert.ok(engine)
  assert.equal(ctx.get('compaction'), undefined)
  const send = async text => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  await send('准备发布版本。\n@context constraint release: 不推送。')
  await send('取消发布，只做审查。')
  await send('按风险排序。')
  await engine.runBackground(agent)
  assert.equal(requests.some(request => request.purpose === 'compaction'), false)
  assert.ok(await engine.compactNow(agent, new AbortController().signal))
  const summary = requests.at(-1)
  assert.equal(summary.purpose, 'compaction')
  assert.doesNotMatch(JSON.stringify(summary.messages), /不推送|task-card|context-layers-workspace/)
  await send('只分析风险，不要发布。')
  const { messages } = requests.at(-1)
  const lastCard = messages.filter(message => message.source?.kind === 'task-card').at(-1)
  assert.equal(lastCard, undefined)
  assert.equal(messages.filter(message => message.source?.kind === 'task-card').length, 0)
  assert.ok(messages.some(message => message.source?.kind === 'context-layers-workspace' && /不推送/.test(message.content[0].text)))
  assert.equal(errors.length, 0)
})
