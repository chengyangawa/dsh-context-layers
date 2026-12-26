import assert from 'node:assert/strict'
import test from 'node:test'
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { summarizeLayered } from '../src/summary.js'
import ContextLayersCompaction from '../src/engine.js'

const tokenMeter = {
  measure: () => ({ nodes: [], totalTokens: 0, surfaceTokens: 0 }),
  estimateMessage: () => 100,
}
const resolveModelInfo = async () => ({ context: { contextWindow: 8192 } })

const response = `<context-checkpoint version="1">
<context-summary>摘要</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>（暂无）</context-task>
</context-checkpoint>`

test('the summary request excludes task-card messages and ends with the checkpoint instruction', async () => {
  let captured
  const ctx = {
    tokenMeter,
    llm: {
      resolveModelInfo,
      stream(options) {
        captured = options
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: response }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: response } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  }
  const systemMessage = createSystemMessage('ORIGINAL SYSTEM PROMPT')
  const systemEvent = { type: 'system/message', data: { message: systemMessage } }
  const session = {
    id: 'test-session',
    surface: { nodes: [0] },
    eventAt: seq => seq === 0 ? systemEvent : undefined,
    deriveEventMessage: event => event.data.message,
    requestHeader: () => ({ config: { provider: 'test', model: 'test' } }),
    toolHistory: () => ({ tools: [], updates: [] }),
  }
  const agent = { session, options: { provider: 'test', model: 'test' } }
  const messages = [
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'real user request' }] }),
    createUserMessage({ source: { kind: 'task-card' }, content: [{ type: 'text', text: 'TASK_CARD_SHOULD_NOT_APPEAR' }] }),
    { id: 'assistant', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'assistant answer' }] },
  ]

  const result = await summarizeLayered(
    ctx,
    session,
    agent,
    messages,
    { maxTokens: 512, summarizationProvider: 'test', summarizationModel: 'test' },
  )

  assert.deepEqual(result.summary, [{ type: 'text', text: response }])
  assert.equal(captured.purpose, 'compaction')
  assert.equal(captured.maxTokens, 512)
  assert.equal(captured.messages.length, 4)
  assert.equal(captured.messages[0].role, 'system')
  assert.match(captured.messages[0].content[0].text, /ORIGINAL SYSTEM PROMPT/)
  assert.doesNotMatch(captured.messages[0].content[0].text, /context-checkpoint/)
  assert.match(JSON.stringify(captured.messages), /real user request/)
  assert.match(JSON.stringify(captured.messages), /assistant answer/)
  assert.doesNotMatch(JSON.stringify(captured.messages), /TASK_CARD_SHOULD_NOT_APPEAR/)
  assert.equal(captured.messages.at(-1).role, 'user')
  assert.match(captured.messages.at(-1).content[0].text, /context-checkpoint/)
  assert.match(captured.messages.at(-1).content[0].text, /这条压缩指令本身不属于被压缩的对话/)
  assert.match(captured.messages.at(-1).content[0].text, /不要返回工具调用/)
  assert.equal(captured.toolHistory.tools.length, 0)
})

test('a summary response that does not follow the layered format is rejected', async () => {
  const ctx = {
    tokenMeter,
    llm: {
      resolveModelInfo,
      stream() {
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'plain prose summary' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'plain prose summary' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  }
  const session = {
    id: 'bad-format',
    surface: { nodes: [] },
    requestHeader: () => ({ config: { provider: 'test', model: 'test' } }),
    toolHistory: () => ({ tools: [], updates: [] }),
  }
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  await assert.rejects(
    summarizeLayered(ctx, session, { options: {} }, [message], { maxTokens: 512, summarizationProvider: 'test', summarizationModel: 'test' }),
    /<context-checkpoint>/,
  )
})

function finishContext(reason) {
  return {
    tokenMeter,
    llm: {
      resolveModelInfo,
      stream() {
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: response }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: response } }
          yield { type: 'finish', reason }
        })()
      },
    },
  }
}

test('the engine uses the live settings route for ordinary and background summaries', async () => {
  const ctx = finishContext({ kind: 'stop' })
  let selection = { provider: 'custom', model: 'nested/id' }
  ctx.get = key => key === 'contextPolicy' ? { compression: () => selection } : undefined
  const agent = { session: finishSession() }
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  const engine = { ctx, policy: { maxTokens: 512, backgroundSummaryMaxTokens: 300, summarizationProvider: 'legacy', summarizationModel: 'legacy-model' } }
  const summarize = background => ContextLayersCompaction.prototype.summarize.call(engine, [message], agent, undefined, [], background)
  for (const background of [false, true]) {
    const result = await summarize(background)
    assert.deepEqual([result.provider, result.model, result.maxTokens], ['custom', 'nested/id', background ? 300 : 512])
  }
  selection = { useSessionModel: true }
  agent.session.requestHeader = () => ({ config: { provider: 'previous', model: 'previous-model' } })
  for (const background of [false, true]) {
    agent.model = { current: () => ({ provider: 'chat', model: background ? 'newer-choice' : 'just-selected' }) }
    const result = await summarize(background)
    assert.deepEqual([result.provider, result.model, result.maxTokens], ['chat', background ? 'newer-choice' : 'just-selected', background ? 300 : 512])
  }
  delete agent.model
  assert.equal((await summarize(false)).model, 'previous-model')
  selection = undefined
  const result = await summarize(false)
  assert.deepEqual([result.provider, result.model], ['legacy', 'legacy-model'])
})

test('summary budget uses the selected route, tool overhead and selected nodes only', async () => {
  const ctx = finishContext({ kind: 'stop' })
  const session = finishSession()
  const tools = [{ name: 'test' }]
  session.requestHeader = () => ({ tools, config: { provider: 'main', model: 'large' } })
  let contextWindow = 1000
  ctx.llm.resolveModelInfo = async (provider, model) => {
    assert.deepEqual([provider, model], ['other', 'small'])
    return { context: { contextWindow }, defaultMaxTokens: 600 }
  }
  ctx.tokenMeter = { ...tokenMeter, measure: (_, header) => {
    assert.deepEqual(header, { config: { provider: 'other', model: 'small' }, tools })
    return { totalTokens: 2050, surfaceTokens: 2000, nodes: [{ seq: 1, tokens: 400 }, { seq: 2, tokens: 1600 }] }
  } }
  const stream = ctx.llm.stream
  const caps = []
  ctx.llm.stream = request => { caps.push(request.maxTokens); return stream() }
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  const run = () => summarizeLayered(ctx, session, {}, [message], {
    maxTokens: 65_536, summarizationProvider: 'other', summarizationModel: 'small',
  }, undefined, [1])
  assert.equal((await run()).maxTokens, 450)
  contextWindow = 2000
  assert.equal((await run()).maxTokens, 600)
  contextWindow = 500
  await assert.rejects(run(), /insufficient summary budget/)
  assert.deepEqual(caps, [450, 600])
})

function finishSession() {
  return {
    id: 'finish-session',
    surface: { nodes: [] },
    requestHeader: () => ({ config: { provider: 'test', model: 'test' } }),
    toolHistory: () => ({ tools: [], updates: [] }),
  }
}

test('a tool-calls finish is accepted when it still produced a complete checkpoint', async () => {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  const result = await summarizeLayered(
    finishContext({ kind: 'tool-calls' }),
    finishSession(),
    { options: {} },
    [message],
    { maxTokens: 512, summarizationProvider: 'test', summarizationModel: 'test' },
  )
  assert.deepEqual(result.summary, [{ type: 'text', text: response }])
})

test('a max-tokens finish is rejected as an incomplete checkpoint', async () => {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  await assert.rejects(
    summarizeLayered(
      finishContext({ kind: 'max-tokens' }),
      finishSession(),
      { options: {} },
      [message],
      { maxTokens: 512, summarizationProvider: 'test', summarizationModel: 'test' },
    ),
    /max-tokens cap/,
  )
})
