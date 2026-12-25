/**
 * Durable compaction transaction.
 *
 * Adapted from the DeepSeek Harness compaction-basic contract (MIT). The
 * engine chooses the span; this module owns the bracket, stability checks,
 * shrink validation, and the single surface replacement.
 */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  CompactionId,
  ManualCompactionError,
  compactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { createUserMessage, errorChain } from '@deepseek-ai/dsh-llm'
import { SummarySizeError } from './summary.js'
import { historyFor } from './history.js'

function eventAt(session, seq) {
  const event = session.eventAt(seq)
  if (event === undefined) throw new Error(`layered compaction: session seq ${seq} has no event`)
  return event
}

class SurfaceChangedError extends Error {}

/** Reject a summary whose source span changed while the model was running. */
export function validateSurfaceRegion(session, start, end) {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(start)
  const endIdx = nodes.indexOf(end)
  if (startIdx === -1) throw new Error(`layered compaction: start seq ${start} not found in surface`)
  if (endIdx === -1) throw new Error(`layered compaction: end seq ${end} not found in surface`)
  if (startIdx > endIdx) throw new Error(`layered compaction: start seq ${start} is after end seq ${end}`)
  if (startIdx === 0 && eventAt(session, start).type === 'system/message') {
    throw new Error('layered compaction: range includes the protected system head')
  }
  if (!toolPairingBalancedBefore(session, nodes[startIdx])) {
    throw new Error(`layered compaction: start seq ${start} would split a tool-call/result pair`)
  }
  if (!toolPairingBalancedAfter(session, nodes[endIdx])) {
    throw new Error(`layered compaction: end seq ${end} would split a tool-call/result pair, or the step is still open`)
  }
  return { start, end, startIdx, endIdx, shadowedSeqs: nodes.slice(startIdx, endIdx + 1) }
}

export function inspectEntryState(session) {
  const { openTurn, unmatchedStart, latestEndSeedSeq } = historyFor(session)
  return { openTurn, unmatchedStart, latestEndSeedSeq }
}

export function assertNoActiveCompaction(session, stage) {
  const entry = inspectEntryState(session)
  if (entry.unmatchedStart === undefined
    || (entry.latestEndSeedSeq !== undefined && entry.latestEndSeedSeq > entry.unmatchedStart)) return
  throw new ManualCompactionError('busy', `${stage}: compaction already in progress; the session compaction lock is already active`)
}

function deriveMessages(session, seqs) {
  // Session messages are immutable. Keep nulls so each entry still describes
  // its original surface position even when that event derives no message.
  return seqs.map(seq => session.deriveEventMessage(eventAt(session, seq)))
}

function prepare(deps, session, selection) {
  const measurement = deps.meter.measure(session)
  const selectedNodes = measurement.nodes.slice(selection.startIdx, selection.endIdx + 1)
  if (selectedNodes.length !== selection.shadowedSeqs.length
    || selectedNodes.some((node, index) => node.seq !== selection.shadowedSeqs[index])) {
    throw new SurfaceChangedError('layered compaction: selected surface changed before summarization began')
  }
  const selectedMessages = deriveMessages(session, selection.shadowedSeqs)
  return {
    ...selection,
    measurement,
    selectedNodes,
    contentGeneration: session.surface.contentGeneration,
    selectedMessages,
    shadowedTokenCount: selectedNodes.reduce((total, node) => total + node.heuristicTokens, 0),
    shadowedRouteTokenCount: selectedNodes.reduce((total, node) => total + node.tokens, 0),
    messages: selectedMessages.filter(message => message !== null),
    messageSeqs: selection.shadowedSeqs.filter((_, i) => selectedMessages[i] !== null),
  }
}

function assertWholeSurfaceUnchanged(deps, session, prepared) {
  // Generation covers same-cost projections; the meter also catches appends.
  if (session.surface.contentGeneration !== prepared.contentGeneration
    || !isDeepStrictEqual(deps.meter.measure(session).nodes, prepared.measurement.nodes)) {
    throw new SurfaceChangedError('layered compaction: session surface changed during summarization')
  }
}

function assertSelectedSpanStable(deps, session, prepared) {
  let current
  try {
    current = validateSurfaceRegion(session, prepared.start, prepared.end)
  } catch (error) {
    throw new SurfaceChangedError('layered compaction: the selected span is no longer a valid replacement target', { cause: error })
  }
  if (!isDeepStrictEqual([...current.shadowedSeqs], [...prepared.shadowedSeqs])) {
    throw new SurfaceChangedError('layered compaction: the selected span changed during summarization')
  }
  const selectedNodes = deps.meter.measure(session).nodes.slice(current.startIdx, current.endIdx + 1)
  if (!isDeepStrictEqual(selectedNodes, prepared.selectedNodes)
    || !isDeepStrictEqual(deriveMessages(session, current.shadowedSeqs), prepared.selectedMessages)) {
    throw new SurfaceChangedError('layered compaction: the selected span was rewritten during summarization')
  }
}

// Race only the read-only model work, never the transaction or its flush.
export async function interruptibleSummary(summarize, signal) {
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers()
  const abort = () => reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([promise, summarize()])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function commitBody(session, startSeq, lifecycle, summarized) {
  const { start, end, shadowedSeqs, shadowedTokenCount, summary, rawOutput, llmStreamCall, provider, model, maxTokens, usage, checkpointMessage } = summarized
  const { compactionId, sourceCommandId } = lifecycle
  const command = sourceCommandId === undefined ? {} : { sourceCommandId }
  const callRecord = llmStreamCall === true
    ? { rawOutput, llmStreamCall: true }
    : rawOutput === undefined ? {} : { rawOutput }
  const summaryEvent = session.append('compaction/summary', {
    compactionId,
    ...command,
    summary,
    ...callRecord,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    shadowedTokenCount,
    provider,
    model,
    maxTokens,
    ...(usage === undefined ? {} : { usage }),
  })
  session.append('user/message', checkpointMessage, {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: [startSeq, summaryEvent.seq, ...shadowedSeqs],
  })
  return { compactionId, ...command, startSeq, endSeq: undefined, summarySeq: summaryEvent.seq, summary, shadowedRange: { start, end }, shadowedSeqs: [...shadowedSeqs], shadowedTokenCount }
}

/**
 * Replace the selected span with a checkpoint. Summary failures leave the
 * original surface untouched; commit-stage failures are reported distinctly.
 */
export async function compactSurfaceRegion(deps, agent, start, end, options, signal) {
  const { session } = agent
  if (options.owner === null) signal?.throwIfAborted()
  const selection = validateSurfaceRegion(session, start, end)
  const entry = inspectEntryState(session)
  assertNoActiveCompaction(session, 'compaction')
  if (options.owner === null && entry.openTurn !== null) {
    throw new ManualCompactionError('busy', 'manual compaction: the session already has an open turn')
  }
  if (options.owner !== null && entry.openTurn === null) {
    throw new Error('layered compaction: no open turn — automatic compaction events must be enclosed in a turn')
  }
  const lifecycle = {
    compactionId: CompactionId(randomUUID()),
    ...(options.sourceCommandId === undefined ? {} : { sourceCommandId: options.sourceCommandId }),
    turn: options.owner === null ? null : entry.openTurn,
  }
  const startEvent = session.append('compaction/start', lifecycle)
  const assertStable = options.stability === 'whole-surface' ? assertWholeSurfaceUnchanged : assertSelectedSpanStable
  let failure
  let flushFailure
  let result
  let closed = false
  let closing = false
  let stage = 'summary'
  try {
    let prepared = prepare(deps, session, selection)
    let summarized
    for (let retries = 0; ; retries += 1) {
      signal?.throwIfAborted()
      try {
        const summarize = () => deps.summarize(prepared.messages, agent, signal, prepared.messageSeqs)
        const summary = options.beforeCommit ? await interruptibleSummary(summarize, signal) : await summarize()
        const checkpointMessage = createUserMessage({ content: deps.frame(summary.summary), source: compactCheckpointSource(lifecycle.compactionId, options.sourceCommandId) })
        const framedTokens = deps.meter.estimateMessage(checkpointMessage)
        if (framedTokens >= prepared.shadowedRouteTokenCount) {
          throw new SummarySizeError(`layered compaction: summary is not smaller than the shadowed content (${framedTokens} estimated framed tokens >= ${prepared.shadowedRouteTokenCount})`)
        }
        if (options.minSavingsTokens !== undefined && prepared.shadowedRouteTokenCount - framedTokens < options.minSavingsTokens) {
          throw new SummarySizeError('layered compaction: background summary does not save enough tokens to replace history')
        }
        summarized = { ...prepared, ...summary, checkpointMessage }
        break
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORTED') throw error
        assertStable(deps, session, prepared)
        if (retries >= 2) throw error
        if (!deps.recover(error, agent, prepared.shadowedSeqs, signal)) throw error
        prepared = prepare(deps, session, validateSurfaceRegion(session, prepared.start, prepared.end))
      }
    }
    signal?.throwIfAborted()
    assertStable(deps, session, prepared)
    signal?.throwIfAborted()
    options.beforeCommit?.()
    stage = 'commit'
    const pending = commitBody(session, startEvent.seq, lifecycle, summarized)
    closing = true
    const endEvent = session.append('compaction/end', lifecycle)
    closed = true
    result = { ...pending, endSeq: endEvent.seq }
  } catch (error) {
    failure = { error, stage: closing ? 'commit' : stage }
    if (!closing) {
      closing = true
      try {
        session.append('compaction/end', { ...lifecycle, error: errorChain(error) })
        closed = true
      } catch (closeError) {
        failure = { error: closeError, stage: 'commit' }
      }
    }
  }
  if (closed && options.flush) {
    try { await options.flush() } catch (error) { flushFailure = error }
  }
  if (options.owner === null) signal?.throwIfAborted()
  if (failure) {
    if (options.owner !== null && failure.stage === 'commit') {
      throw new Error('layered compaction: commit failed', { cause: failure.error })
    }
    if (options.owner !== null) throw failure.error
    if (failure.stage === 'commit') throw new ManualCompactionError('commit', 'manual compaction did not commit cleanly', { cause: failure.error })
    if (failure.error instanceof SurfaceChangedError) throw new ManualCompactionError('changed', 'the compacted history changed during manual compaction', { cause: failure.error })
    throw new ManualCompactionError('summary', 'manual compaction could not produce a smaller summary', { cause: failure.error })
  }
  if (flushFailure !== undefined) throw new ManualCompactionError('persistence', 'manual compaction durability checkpoint failed', { cause: flushFailure })
  return result
}
