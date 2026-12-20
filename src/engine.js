import {
  CompactionEngine,
  ManualCompactionError,
  isCompactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { frameLayeredCheckpoint } from './checkpoint.js'
import {
  assertNoActiveCompaction,
  compactSurfaceRegion,
} from './region.js'
import { isRealUserEvent, selectSurfaceRange, selectTokenSurfaceRange } from './selection.js'
import { summarizeLayered } from './summary.js'

// The layered checkpoint framing and three sections already cost roughly a
// hundred tokens. Below this, a summary cannot reliably be smaller than the
// span, so manual and background compaction treat it as nothing to compact.
const MIN_COMPACT_TOKENS = 256

const DEFAULTS = Object.freeze({
  thresholdRatio: 0.8,
  defaultContextWindow: 1_048_576,
  maxTokens: 65_536,
  headroomTokens: 65_536,
  retainTurns: 2,
  fallbackRetainTokens: 8_192,
  maxCompactionRetries: 1,
  maxOverflowRetries: 1,
  background: true,
  backgroundIdleDelayMs: 30_000,
  backgroundMinIntervalMs: 300_000,
  backgroundIncludeSubagents: false,
})

export function resolveConfig(config = {}) {
  const resolved = {
    thresholdRatio: config.thresholdRatio ?? DEFAULTS.thresholdRatio,
    defaultContextWindow: config.defaultContextWindow ?? DEFAULTS.defaultContextWindow,
    maxTokens: config.maxTokens ?? DEFAULTS.maxTokens,
    headroomTokens: config.headroomTokens ?? DEFAULTS.headroomTokens,
    retainTurns: config.retainTurns ?? DEFAULTS.retainTurns,
    fallbackRetainTokens: config.fallbackRetainTokens ?? DEFAULTS.fallbackRetainTokens,
    maxCompactionRetries: config.maxCompactionRetries ?? DEFAULTS.maxCompactionRetries,
    maxOverflowRetries: config.maxOverflowRetries ?? DEFAULTS.maxOverflowRetries,
    summarizationProvider: config.summarizationProvider ?? '',
    summarizationModel: config.summarizationModel ?? '',
    auto: config.auto ?? true,
    background: config.background ?? DEFAULTS.background,
    backgroundIdleDelayMs: config.backgroundIdleDelayMs ?? DEFAULTS.backgroundIdleDelayMs,
    backgroundMinIntervalMs: config.backgroundMinIntervalMs ?? DEFAULTS.backgroundMinIntervalMs,
    backgroundIncludeSubagents: config.backgroundIncludeSubagents ?? DEFAULTS.backgroundIncludeSubagents,
  }
  if (!Number.isFinite(resolved.thresholdRatio) || resolved.thresholdRatio <= 0 || resolved.thresholdRatio > 1) {
    throw new Error('dsh-context-layers: thresholdRatio must be greater than 0 and at most 1')
  }
  if (!Number.isInteger(resolved.defaultContextWindow) || resolved.defaultContextWindow <= 0) {
    throw new Error('dsh-context-layers: defaultContextWindow must be a positive integer')
  }
  if (!Number.isInteger(resolved.maxTokens) || resolved.maxTokens <= 0) {
    throw new Error('dsh-context-layers: maxTokens must be a positive integer')
  }
  if (!Number.isInteger(resolved.headroomTokens) || resolved.headroomTokens < 0) {
    throw new Error('dsh-context-layers: headroomTokens must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.retainTurns) || resolved.retainTurns < 0) {
    throw new Error('dsh-context-layers: retainTurns must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.fallbackRetainTokens) || resolved.fallbackRetainTokens <= 0) {
    throw new Error('dsh-context-layers: fallbackRetainTokens must be a positive integer')
  }
  if (!Number.isInteger(resolved.maxCompactionRetries) || resolved.maxCompactionRetries < 0) {
    throw new Error('dsh-context-layers: maxCompactionRetries must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.maxOverflowRetries) || resolved.maxOverflowRetries < 0) {
    throw new Error('dsh-context-layers: maxOverflowRetries must be a non-negative integer')
  }
  if (typeof resolved.background !== 'boolean') {
    throw new Error('dsh-context-layers: background must be a boolean')
  }
  if (!Number.isInteger(resolved.backgroundIdleDelayMs) || resolved.backgroundIdleDelayMs < 0) {
    throw new Error('dsh-context-layers: backgroundIdleDelayMs must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.backgroundMinIntervalMs) || resolved.backgroundMinIntervalMs < 0) {
    throw new Error('dsh-context-layers: backgroundMinIntervalMs must be a non-negative integer')
  }
  if (typeof resolved.backgroundIncludeSubagents !== 'boolean') {
    throw new Error('dsh-context-layers: backgroundIncludeSubagents must be a boolean')
  }
  if ((resolved.summarizationProvider === '') !== (resolved.summarizationModel === '')) {
    throw new Error('dsh-context-layers: set both summarizationProvider and summarizationModel, or neither')
  }
  return resolved
}

export function compactionThreshold({ contextWindow, ratio, reserved, headroom = 0 }) {
  const fits = contextWindow - reserved
  if (fits <= 0) throw new Error(`a ${reserved}-token reply leaves no room in a ${contextWindow}-token window`)
  const pressureBudget = fits - headroom
  if (pressureBudget <= 0) {
    throw new Error(`a ${reserved}-token reply and ${headroom} headroom tokens leave no pressure budget in a ${contextWindow}-token window`)
  }
  return Math.floor(Math.min(contextWindow * ratio, pressureBudget))
}

function targetFor(agent) {
  const routed = agent.session.requestHeader()?.config
  if (routed?.provider && routed.model) return { provider: routed.provider, model: routed.model }
  if (agent.options?.provider && agent.options?.model) {
    return { provider: agent.options.provider, model: agent.options.model }
  }
  return undefined
}

function isSubagentSession(session) {
  return session?.header?.origin === 'subagent'
}

/**
 * Identify user-role messages that actually opened a turn by claiming the
 * next-turn inbox. This includes goal continuation rounds and scheduled
 * reminders, while excluding next-step injections such as task cards, runtime
 * context, and schedule-change notices.
 */
function wakingMessageIds(session) {
  const pending = []
  const waking = new Set()
  for (let seq = 0; seq < session.seq; seq += 1) {
    const event = session.eventAt(seq)
    if (event?.type !== 'agent/inbox/spliced' || event.data?.target !== 'next-turn') continue
    const { start, removedCount = 0, inserted = [], outcome } = event.data
    const removed = pending.splice(start, removedCount, ...inserted)
    if (removedCount > 0 && outcome !== 'canceled') {
      for (const message of removed) {
        if (typeof message?.id === 'string') waking.add(message.id)
      }
    }
  }
  return waking
}

/**
 * Background compaction should only fold history that has not already been
 * folded. A compaction checkpoint gets a newer seq than the retained tail, so
 * a real user message newer than the newest checkpoint means new work exists.
 */
function hasNewRealUserSinceCheckpoint(session) {
  const wakingIds = wakingMessageIds(session)
  let lastCheckpoint = -1
  let lastUser = -1
  for (const seq of session.surface.nodes) {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message') continue
    if (isRealUserEvent(event, wakingIds)) lastUser = seq
    else if (isCompactCheckpointSource(event.data?.source)) {
      lastCheckpoint = seq
    }
  }
  return lastUser > lastCheckpoint
}

function selectedTokenCount(session, measurement, range) {
  const startIdx = session.surface.nodes.indexOf(range.start)
  const endIdx = session.surface.nodes.indexOf(range.end)
  if (startIdx === -1 || endIdx < startIdx) return 0
  let total = 0
  for (let index = startIdx; index <= endIdx; index += 1) {
    total += measurement.nodes[index]?.tokens ?? 0
  }
  return total
}

export default class ContextLayersCompaction extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions']

  static Config = z.object({
    thresholdRatio: z.number(),
    defaultContextWindow: z.natural(),
    maxTokens: z.natural(),
    headroomTokens: z.natural(),
    retainTurns: z.natural(),
    fallbackRetainTokens: z.natural(),
    maxCompactionRetries: z.natural(),
    maxOverflowRetries: z.natural(),
    summarizationProvider: z.string(),
    summarizationModel: z.string(),
    auto: z.boolean(),
    background: z.boolean(),
    backgroundIdleDelayMs: z.natural(),
    backgroundMinIntervalMs: z.natural(),
    backgroundIncludeSubagents: z.boolean(),
  })

  constructor(ctx, config = {}) {
    super(ctx)
    this.policy = resolveConfig(config)
    this.overflowRetries = new WeakMap()
    this.overflowAgents = new WeakMap()
    this.assumedWindows = new Set()
    this.backgroundTimers = new Map()
    this.lastBackgroundAt = new WeakMap()
    this.backgroundAbort = new AbortController()
    if (this.policy.auto) this.registerAutomaticCompaction()
    if (this.policy.background) this.registerBackgroundCompaction()
  }

  registerAutomaticCompaction() {
    const { ctx } = this
    const log = (result, trigger) => ctx.logger.info(
      `context-layers compaction (${trigger}): replaced ${result.shadowedSeqs.length} surface nodes `
      + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`,
    )

    ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      if (!signal.aborted) {
        try {
          const result = await this.compactIfNeeded(agent, 'pressure', signal)
          if (result) log(result, 'step pressure')
        } catch (error) {
          ctx.logger.warn(`context-layers step compaction failed: ${error instanceof Error ? error.message : String(error)}; continuing the turn`)
        }
      }
      return next()
    })

    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.overflowRetries.delete(agent)
    })

    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return
      const agent = this.overflowAgents.get(session)
      if (agent) this.overflowRetries.delete(agent)
    })

    ctx.on('agent/request-error', async ({ agent, failure, signal }, next) => {
      if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal.aborted) return next()
      this.overflowAgents.set(agent.session, agent)
      if (!targetFor(agent)) return next()
      const retries = this.overflowRetries.get(agent) ?? 0
      if (retries >= this.policy.maxOverflowRetries) return next()
      const generation = agent.session.surface.replaceGeneration
      let result
      try {
        result = await this.compactIfNeeded(agent, 'context-overflow', signal)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
          ctx.logger.warn(`context-layers overflow compaction failed after durable surface progress: ${message}; retrying from the replacement surface`)
          this.overflowRetries.set(agent, retries + 1)
          return { kind: 'retry' }
        }
        ctx.logger.warn(`context-layers overflow compaction failed: ${message}; preserving the original request error`)
        return next()
      }
      if (signal.aborted || agent.session.surface.replaceGeneration <= generation) return next()
      if (result) log(result, 'context overflow recovery')
      this.overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
  }

  registerBackgroundCompaction() {
    const { ctx } = this
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.scheduleBackground(agent)
      else this.cancelBackground(agent)
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.cancelBackground(agent)
      this.lastBackgroundAt.delete(agent)
    })
    ctx.effect(() => () => {
      this.backgroundAbort.abort()
      this.clearBackgroundTimers()
    }, 'dsh-context-layers background compaction')
  }

  scheduleBackground(agent) {
    if (this.backgroundAbort.signal.aborted) return
    if (!this.policy.backgroundIncludeSubagents && isSubagentSession(agent.session)) return
    if (!hasNewRealUserSinceCheckpoint(agent.session)) return

    this.cancelBackground(agent)
    const last = this.lastBackgroundAt.get(agent) ?? 0
    const cooldown = Math.max(0, this.policy.backgroundMinIntervalMs - (Date.now() - last))
    const delay = Math.max(this.policy.backgroundIdleDelayMs, cooldown)
    const timer = setTimeout(() => {
      if (this.backgroundTimers.get(agent) === timer) this.backgroundTimers.delete(agent)
      void this.runBackground(agent)
    }, delay)
    this.backgroundTimers.set(agent, timer)
  }

  cancelBackground(agent) {
    const timer = this.backgroundTimers.get(agent)
    if (timer === undefined) return
    clearTimeout(timer)
    this.backgroundTimers.delete(agent)
  }

  clearBackgroundTimers() {
    for (const timer of this.backgroundTimers.values()) clearTimeout(timer)
    this.backgroundTimers.clear()
  }

  async runBackground(agent) {
    if (this.backgroundAbort.signal.aborted) return
    if (!this.policy.backgroundIncludeSubagents && isSubagentSession(agent.session)) return
    if (agent.status !== 'idle') return
    if (!hasNewRealUserSinceCheckpoint(agent.session)) return

    const last = this.lastBackgroundAt.get(agent) ?? 0
    if (Date.now() - last < this.policy.backgroundMinIntervalMs) {
      this.scheduleBackground(agent)
      return
    }

    try {
      const result = await this.compactNow(agent, this.backgroundAbort.signal, undefined, false)
      if (!result) return
      this.lastBackgroundAt.set(agent, Date.now())
      this.ctx.logger.info(
        `context-layers background compaction: replaced ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`,
      )
    } catch (error) {
      if (this.backgroundAbort.signal.aborted) return
      this.lastBackgroundAt.set(agent, Date.now())
      const message = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn(`context-layers background compaction failed: ${message}; continuing`)
    }
  }

  async compactIfNeeded(agent, trigger, signal) {
    const target = targetFor(agent)
    if (!target) return null
    if (trigger === 'context-overflow') {
      const pruner = this.ctx.get('toolResultPruner')
      if (typeof pruner?.pruneSession === 'function') pruner.pruneSession(agent.session)
      const measurement = this.ctx.tokenMeter.measure(agent.session)
      const range = this.selectTokenRange(agent.session, measurement, this.fallbackBudget(measurement))
      if (!range) return null
      return this.compactRange(range.start, range.end, agent, signal)
    }

    const meter = this.ctx.tokenMeter
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    const key = `${target.provider}/${target.model}`
    let contextWindow = info.context?.contextWindow
    if (contextWindow === undefined) {
      contextWindow = this.policy.defaultContextWindow
      if (!this.assumedWindows.has(key)) {
        this.assumedWindows.add(key)
        this.ctx.logger.warn(`context-layers: ${key} declares no contextWindow; assuming ${contextWindow} tokens`)
      }
    }
    const reserved = agent.session.requestHeader()?.config.maxTokens ?? info.defaultMaxTokens ?? 0
    let threshold
    try {
      threshold = compactionThreshold({
        contextWindow,
        ratio: this.policy.thresholdRatio,
        reserved,
        headroom: this.policy.headroomTokens,
      })
    } catch (error) {
      throw new Error(`context-layers: ${key}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (meter.measure(agent.session).totalTokens < threshold) return null

    assertNoActiveCompaction(agent.session, 'layered pressure compaction')
    const pruner = this.ctx.get('toolResultPruner')
    if (typeof pruner?.pruneSession === 'function') pruner.pruneSession(agent.session)
    if (meter.measure(agent.session).totalTokens < threshold) return null

    let result = null
    const primary = this.selectRange(agent.session, meter.measure(agent.session), this.policy.retainTurns)
    if (primary) {
      result = await this.compactRange(primary.start, primary.end, agent, signal)
      if (meter.measure(agent.session).totalTokens < threshold) return result
    }
    for (let retry = 0; retry < this.policy.maxCompactionRetries; retry += 1) {
      const measurement = meter.measure(agent.session)
      const fallback = this.selectTokenRange(
        agent.session,
        measurement,
        Math.max(1, Math.floor(this.fallbackBudget(measurement) / (retry + 1))),
      )
      if (!fallback) break
      result = await this.compactRange(fallback.start, fallback.end, agent, signal)
      if (meter.measure(agent.session).totalTokens < threshold) return result
    }
    if (result && meter.measure(agent.session).totalTokens >= threshold) {
      throw new Error(`context-layers: compaction still above threshold (${meter.measure(agent.session).totalTokens} >= ${threshold})`)
    }
    return result
  }

  selectRange(session, measurement, retainTurns) {
    const surface = session.surface.nodes
    if (surface.length !== measurement.nodes.length
      || surface.some((seq, index) => seq !== measurement.nodes[index]?.seq)) {
      throw new Error('context-layers: token-meter surface does not match the current session surface')
    }
    const selected = selectSurfaceRange({
      nodes: surface,
      eventAt: seq => session.eventAt(seq),
      balancedBefore: seq => toolPairingBalancedBefore(session, seq),
      balancedAfter: seq => toolPairingBalancedAfter(session, seq),
      retainTurns,
      wakingIds: wakingMessageIds(session),
    })
    return selected && { start: selected.start, end: selected.end }
  }

  selectTokenRange(session, measurement, retainTokens) {
    const surface = session.surface.nodes
    if (surface.length !== measurement.nodes.length
      || surface.some((seq, index) => seq !== measurement.nodes[index]?.seq)) {
      throw new Error('context-layers: token-meter surface does not match the current session surface')
    }
    const selected = selectTokenSurfaceRange({
      nodes: surface,
      tokens: measurement.nodes.map(node => node.tokens),
      eventAt: seq => session.eventAt(seq),
      balancedBefore: seq => toolPairingBalancedBefore(session, seq),
      balancedAfter: seq => toolPairingBalancedAfter(session, seq),
      retainTokens,
    })
    return selected && { start: selected.start, end: selected.end }
  }

  fallbackBudget(measurement) {
    return Math.max(
      1,
      Math.min(this.policy.fallbackRetainTokens, Math.floor(measurement.totalTokens * 0.25)),
    )
  }

  async compactRange(start, end, agent, signal) {
    return compactSurfaceRegion(
      this.dependencies(),
      agent,
      start,
      end,
      { owner: 'current-turn', stability: 'whole-surface' },
      signal,
    )
  }

  async compactRegion(start, end, agent, signal) {
    return this.compactRange(start, end, agent, signal)
  }

  compactNow(agent, signal, sourceCommandId, allowTokenFallback = true) {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async agentSignal => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          const measurement = this.ctx.tokenMeter.measure(agent.session)
          const primary = this.selectRange(agent.session, measurement, this.policy.retainTurns)
          const range = primary ?? (allowTokenFallback
            ? this.selectTokenRange(agent.session, measurement, this.fallbackBudget(measurement))
            : null)
          if (!range) return null
          if (selectedTokenCount(agent.session, measurement, range) < MIN_COMPACT_TOKENS) return null
          return await compactSurfaceRegion(
            this.dependencies(),
            agent,
            range.start,
            range.end,
            {
              owner: null,
              stability: 'selected-span',
              ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
              flush: async () => { await this.ctx.sessions.flush(agent.session) },
            },
            operationSignal,
          )
        } catch (error) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError('cancelled', 'manual compaction was cancelled', { cause: error })
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })
    } catch (error) {
      throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error })
    }
  }

  dependencies() {
    return {
      meter: this.ctx.tokenMeter,
      summarize: (messages, agent, signal) => this.summarize(messages, agent, signal),
      frame: frameLayeredCheckpoint,
      recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall('compaction/summary-error', {
        session: agent.session,
        sourceEventSeqs,
        error,
        ...(signal === undefined ? {} : { signal }),
      }, () => false),
    }
  }

  async summarize(messages, agent, signal) {
    return summarizeLayered(this.ctx, agent.session, agent, messages, this.policy, signal)
  }
}
