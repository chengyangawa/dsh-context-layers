import { BlockAssembler, LlmError, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  isTaskCardMessage,
  parseLayeredCheckpoint,
  summaryInstruction,
} from './checkpoint.js'

function targetFor(session, agent, config) {
  const configured = config.summarizationProvider && config.summarizationModel
    ? { provider: config.summarizationProvider, model: config.summarizationModel }
    : undefined
  const routed = session.requestHeader()?.config
  const routedTarget = routed?.provider && routed.model
    ? { provider: routed.provider, model: routed.model }
    : undefined
  const agentTarget = agent?.options?.provider && agent?.options?.model
    ? { provider: agent.options.provider, model: agent.options.model }
    : undefined
  return configured ?? routedTarget ?? agentTarget
}

function finishError(finish) {
  if (finish.kind === 'error' || finish.kind === 'aborted') {
    return LlmError.fromFailure(finish.failure)
  }
  if (finish.kind === 'max-tokens') {
    return new Error('layered compaction: summary request hit the max-tokens cap (incomplete checkpoint)')
  }
  // Like stock compaction, keep the tools in the request for prefix-cache
  // alignment. A model that still emits a tool call is acceptable only if it
  // also produced a complete checkpoint; that is decided by the text parser.
  if (finish.kind === 'stop' || finish.kind === 'tool-calls') return undefined
  return new Error(`layered compaction: summary request finished with an unexpected reason (${finish.kind})`)
}

function summaryText(blocks) {
  return blocks
    .flatMap(block => block.type === 'text' ? [block.text] : [])
    .join('\n')
    .trim()
}

/**
 * Replay the selected span (excluding task cards) with the system head and
 * produce one checkpoint containing summary, notes, and task state.
 */
export async function summarizeLayered(ctx, session, agent, messages, config, signal) {
  signal?.throwIfAborted()
  const target = targetFor(session, agent, config)
  if (!target) throw new Error('layered compaction: no provider/model available for summarization')

  const headSeq = session.surface.nodes[0]
  const headEvent = headSeq === undefined ? undefined : session.eventAt(headSeq)
  const system = headEvent?.type === 'system/message' ? session.deriveEventMessage(headEvent) : null
  const visible = messages.filter(message => !isTaskCardMessage(message))

  if (visible.length === 0) {
    throw new Error('layered compaction: no conversation remains in the selected span')
  }

  // Replay the original system head and conversation, then append the
  // summarization directive as the final user message. This is the same shape
  // stock DSH compaction uses, and it is the reliable way to make the model
  // treat the preceding messages as history. The directive itself tells the
  // model not to treat it as conversation and not to mention it in the output.
  const requestMessages = [
    ...(system ? [system] : []),
    ...(visible[0]?.role === 'assistant'
      ? [createUserMessage({
        source: { kind: 'context-layers-summary-input' },
        content: [{ type: 'text', text: '以下是要整理的一段较早对话。' }],
      })]
      : []),
    ...visible,
    createUserMessage({
      source: { kind: 'context-layers-summary-input' },
      content: [{ type: 'text', text: summaryInstruction() }],
    }),
  ]

  const header = session.requestHeader()
  const assembler = new BlockAssembler()
  for await (const chunk of ctx.llm.stream({
    provider: target.provider,
    model: target.model,
    messages: requestMessages,
    toolHistory: session.toolHistory(),
    ...(header?.tools === undefined ? {} : { tools: [...header.tools] }),
    maxTokens: config.maxTokens,
    sessionId: session.id,
    purpose: 'compaction',
    ...(signal === undefined ? {} : { signal }),
  })) {
    assembler.push(chunk)
  }

  signal?.throwIfAborted()
  const error = finishError(assembler.finish)
  if (error) throw error

  const rawOutput = assembler.blocks()
  const text = summaryText(rawOutput)
  if (!text) throw new Error('layered compaction: summarizer returned no text')
  const parsed = parseLayeredCheckpoint(text)
  return {
    summary: [{ type: 'text', text: parsed.raw }],
    rawOutput,
    llmStreamCall: true,
    provider: target.provider,
    model: target.model,
    maxTokens: config.maxTokens,
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}
