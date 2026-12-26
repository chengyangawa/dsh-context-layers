import { BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  isGeneratedWorkingContext,
  parseLayeredCheckpoint,
  summaryInstruction,
} from './checkpoint.js'
import { historyFor } from './history.js'
import { redactLedgerForSummary } from './continuity.js'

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
  if (config.useSessionModel) {
    // The Agent owns pending selections, even before a new request is recorded.
    const current = agent?.model?.current?.()
    return current?.provider && current.model ? { provider: current.provider, model: current.model } : routedTarget ?? agentTarget
  }
  return configured ?? (typeof session.eventAt === 'function' && Number.isInteger(session.seq)
    ? historyFor(session).answeredRoute : undefined) ?? routedTarget ?? agentTarget
}

export class SummaryBudgetError extends Error {}
export class SummarySizeError extends Error {}
export class SummaryOutputLimitError extends SummaryBudgetError {}
export class SummaryRouteError extends Error {}
export class SummaryFormatError extends Error {}

function finishError(finish) {
  if (finish.kind === 'error' || finish.kind === 'aborted') {
    return LlmError.fromFailure(finish.failure)
  }
  if (finish.kind === 'max-tokens') {
    return new SummaryOutputLimitError('layered compaction: summary request hit the max-tokens cap (incomplete checkpoint)')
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
export async function summarizeLayered(ctx, session, agent, messages, config, signal, sourceSeqs = []) {
  signal?.throwIfAborted()
  const target = targetFor(session, agent, config)
  if (!target) throw new SummaryRouteError('layered compaction: no provider/model available for summarization')

  const headSeq = session.surface.nodes[0]
  const headEvent = headSeq === undefined ? undefined : session.eventAt(headSeq)
  const system = headEvent?.type === 'system/message' ? session.deriveEventMessage(headEvent) : null
  const visible = messages.filter(message => !isGeneratedWorkingContext(message)).map(message => {
    if (!config.rememberDecisions || message.source?.kind !== 'user') return message
    let changed = false
    const content = message.content.map(block => {
      if (block.type !== 'text' || !block.text.includes('@context ')) return block
      const text = redactLedgerForSummary(block.text)
      if (text === block.text) return block
      changed = true
      return { ...block, text }
    })
    return changed ? { ...message, content } : message
  })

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
  const tools = header?.tools === undefined ? {} : { tools: [...header.tools] }
  // Price the exact route before awaiting metadata. The envelope delta includes
  // tools, not the retained tail. Use route prices for images and file text.
  const meter = ctx.tokenMeter
  const measured = meter.measure(session, { config: target, ...tools })
  const prices = new Map(measured.nodes.map(node => [node.seq, node.tokens]))
  const byMessage = new Map(messages.map((message, i) => [message, prices.get(sourceSeqs[i])]))
  if (system) byMessage.set(system, prices.get(headSeq))
  let input = Math.max(0, measured.totalTokens - measured.surfaceTokens)
  for (const message of requestMessages) input += byMessage.get(message) ?? meter.estimateMessage(message)
  const toolHistory = session.toolHistory()
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  signal?.throwIfAborted()
  const window = info.context?.contextWindow ?? config.defaultContextWindow
  const maxTokens = Math.min(config.maxTokens, info.defaultMaxTokens ?? Infinity, window - input)
  if (!Number.isSafeInteger(maxTokens) || maxTokens < Math.min(256, config.maxTokens)) {
    throw new SummaryBudgetError(`layered compaction: insufficient summary budget (${input} estimated input tokens in a ${window}-token window)`)
  }
  const request = {
    ...target,
    messages: requestMessages,
    toolHistory,
    ...tools,
    maxTokens,
    sessionId: session.id,
    purpose: 'compaction',
    ...(signal === undefined ? {} : { signal }),
  }
  const assembler = new BlockAssembler()
  try {
    for await (const chunk of ctx.llm.stream(request)) {
      signal?.throwIfAborted()
      assembler.push(chunk)
    }
    signal?.throwIfAborted()
    const error = finishError(assembler.finish)
    if (error) throw error
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.code === CONTEXT_WINDOW_EXCEEDED_CODE && assembler.finish?.kind !== 'aborted') {
      throw new SummaryBudgetError(error.message, { cause: error })
    }
    throw error
  }

  const rawOutput = assembler.blocks()
  const text = summaryText(rawOutput)
  if (!text) throw new SummaryFormatError('layered compaction: summarizer returned no text')
  let parsed
  try { parsed = parseLayeredCheckpoint(text) } catch (error) {
    throw new SummaryFormatError(error.message, { cause: error })
  }
  return {
    summary: [{ type: 'text', text: parsed.raw }],
    rawOutput,
    llmStreamCall: true,
    provider: target.provider,
    model: target.model,
    maxTokens,
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}
