import {
  CompactionEngine,
  ManualCompactionError,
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
import { selectSurfaceRange, selectTokenSurfaceRange } from './selection.js'
import { summarizeLayered } from './summary.js'

const DEFAULTS = Object.freeze({
  thresholdRatio: 0.8,
  defaultContextWindow: 1_048_576,
  maxTokens: 65_536,
  retainTurns: 2,
  fallbackRetainTokens: 8_192,
  maxCompactionRetries: 1,
  maxOverflowRetries: 1,
})

export function resolveConfig(config = {}) {
  const resolved = {
    thresholdRatio: config.thresholdRatio ?? DEFAULTS.thresholdRatio,
    defaultContextWindow: config.defaultContextWindow ?? DEFAULTS.defaultContextWindow,
    maxTokens: config.maxTokens ?? DEFAULTS.maxTokens,
    retainTurns: config.retainTurns ?? DEFAULTS.retainTurns,
    fallbackRetainTokens: config.fallbackRetainTokens ?? DEFAULTS.fallbackRetainTokens,
    maxCompactionRetries: config.maxCompactionRetries ?? DEFAULTS.maxCompactionRetries,
    maxOverflowRetries: config.maxOverflowRetries ?? DEFAULTS.maxOverflowRetries,
    summarizationProvider: config.summarizationProvider ?? '',
    summarizationModel: config.summarizationModel ?? '',
    auto: config.auto ?? true,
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
  if ((resolved.summarizationProvider === '') !== (resolved.summarizationModel === '')) {
    throw new Error('dsh-context-layers: set both summarizationProvider and summarizationModel, or neither')
  }
  return resolved
}

export function compactionThreshold({ contextWindow, ratio, reserved }) {
  const fits = contextWindow - reserved
  if (fits <= 0) throw new Error(`a ${reserved}-token reply leaves no room in a ${contextWindow}-token window`)
  return Math.floor(Math.min(contextWindow * ratio, fits))
}

function targetFor(agent) {
  const routed = agent.session.requestHeader()?.config
  if (routed?.provider && routed.model) return { provider: routed.provider, model: routed.model }
  if (agent.options?.provider && agent.options?.model) {
    return { provider: agent.options.provider, model: agent.options.model }
  }
  return undefined
}

export default class ContextLayersCompaction extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions']

  static Config = z.object({
    thresholdRatio: z.number(),
    defaultContextWindow: z.natural(),
    maxTokens: z.natural(),
    retainTurns: z.natural(),
    fallbackRetainTokens: z.natural(),
    maxCompactionRetries: z.natural(),
    maxOverflowRetries: z.natural(),
    summarizationProvider: z.string(),
    summarizationModel: z.string(),
    auto: z.boolean(),
  })

  constructor(ctx, config = {}) {
    super(ctx)
    this.policy = resolveConfig(config)
    this.overflowRetries = new WeakMap()
    this.overflowAgents = new WeakMap()
    this.assumedWindows = new Set()
    if (this.policy.auto) this.registerAutomaticCompaction()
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
      threshold = compactionThreshold({ contextWindow, ratio: this.policy.thresholdRatio, reserved })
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

  compactNow(agent, signal, sourceCommandId) {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async agentSignal => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          const measurement = this.ctx.tokenMeter.measure(agent.session)
          const range = this.selectRange(agent.session, measurement, this.policy.retainTurns)
            ?? this.selectTokenRange(agent.session, measurement, this.fallbackBudget(measurement))
          if (!range) return null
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
