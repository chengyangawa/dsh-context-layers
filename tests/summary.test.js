import assert from 'node:assert/strict'
import test from 'node:test'
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { summarizeLayered } from '../src/summary.js'

const response = `<context-checkpoint version="1">
<context-summary>摘要</context-summary>
<context-notes>（暂无）</context-notes>
<context-task>（暂无）</context-task>
</context-checkpoint>`

test('the summary request excludes task-card messages and ends with the checkpoint instruction', async () => {
  let captured
  const ctx = {
    llm: {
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
    llm: {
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
    llm: {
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
