import {
  CompactionEngine,
  ManualCompactionError,
  isCompactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { Service } from '@deepseek-ai/cordis'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { frameLayeredCheckpoint } from './checkpoint.js'
import { historyFor } from './history.js'
import {
  assertNoActiveCompaction,
  compactSurfaceRegion,
  interruptibleSummary,
} from './region.js'
import { isRealUserEvent, selectSurfaceRange, selectTokenSurfaceRange } from './selection.js'
import { SummaryBudgetError, SummarySizeError, summarizeLayered } from './summary.js'
import { continuityMessage, continuityProjection } from './continuity.js'
import { POLICY_DOMAIN, POLICY_SERVICE } from './policy.js'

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
  backgroundTimeoutMs: 120_000,
  backgroundMinIntervalMs: 300_000,
  backgroundIncludeSubagents: false,
  backgroundPressureRatio: 0.5,
  backgroundMinNewTokens: 4096,
  backgroundMinSavingsTokens: 2048,
  backgroundSummaryMaxTokens: 2048,
  restoreWorkspace: true,
  rememberDecisions: true,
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
    backgroundTimeoutMs: config.backgroundTimeoutMs ?? DEFAULTS.backgroundTimeoutMs,
    backgroundMinIntervalMs: config.backgroundMinIntervalMs ?? DEFAULTS.backgroundMinIntervalMs,
    backgroundIncludeSubagents: config.backgroundIncludeSubagents ?? DEFAULTS.backgroundIncludeSubagents,
    backgroundPressureRatio: config.backgroundPressureRatio ?? DEFAULTS.backgroundPressureRatio,
    backgroundMinNewTokens: config.backgroundMinNewTokens ?? DEFAULTS.backgroundMinNewTokens,
    backgroundMinSavingsTokens: config.backgroundMinSavingsTokens ?? DEFAULTS.backgroundMinSavingsTokens,
    backgroundSummaryMaxTokens: config.backgroundSummaryMaxTokens ?? DEFAULTS.backgroundSummaryMaxTokens,
    restoreWorkspace: config.restoreWorkspace ?? DEFAULTS.restoreWorkspace,
    rememberDecisions: config.rememberDecisions ?? DEFAULTS.rememberDecisions,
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
  if (!Number.isInteger(resolved.backgroundTimeoutMs) || resolved.backgroundTimeoutMs <= 0 || resolved.backgroundTimeoutMs > 2_147_483_647) {
    throw new Error('dsh-context-layers: backgroundTimeoutMs must be a positive timer interval')
  }
  if (!Number.isInteger(resolved.backgroundMinIntervalMs) || resolved.backgroundMinIntervalMs < 0) {
    throw new Error('dsh-context-layers: backgroundMinIntervalMs must be a non-negative integer')
  }
  if (typeof resolved.backgroundIncludeSubagents !== 'boolean') {
    throw new Error('dsh-context-layers: backgroundIncludeSubagents must be a boolean')
  }
  if (!Number.isFinite(resolved.backgroundPressureRatio) || resolved.backgroundPressureRatio < 0 || resolved.backgroundPressureRatio > 1) {
    throw new Error('dsh-context-layers: backgroundPressureRatio must be between 0 and 1')
  }
  for (const key of ['backgroundMinNewTokens', 'backgroundMinSavingsTokens', 'backgroundSummaryMaxTokens']) {
    if (!Number.isSafeInteger(resolved[key]) || resolved[key] < 1) throw new Error(`dsh-context-layers: ${key} must be a positive integer`)
  }
  for (const key of ['restoreWorkspace', 'rememberDecisions']) {
    if (typeof resolved[key] !== 'boolean') throw new Error(`dsh-context-layers: ${key} must be a boolean`)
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

function switchHeader(previous, selection) {
  if (!previous?.config.provider || !selection?.provider || !selection.model) return undefined
  if (previous.config.provider === selection.provider && previous.config.model === selection.model) return undefined
  const config = { ...previous.config, ...selection }
  if (selection.reasoningEffort === undefined) delete config.reasoningEffort
  if (previous.adapterDefaults?.maxTokens) delete config.maxTokens
  return { config, ...(previous.tools === undefined ? {} : { tools: previous.tools }) }
}

function isSubagentSession(session) {
  return session?.header?.origin === 'subagent'
}

/**
 * Background compaction should only fold history that has not already been
 * folded. A compaction checkpoint gets a newer seq than the retained tail, so
 * a real user message newer than the newest checkpoint means new work exists.
 */
function hasNewRealUserSinceCheckpoint(session) {
  const state = historyFor(session)
  const { nodes, replaceGeneration } = session.surface
  if (state.generation !== replaceGeneration || !state.visible || state.visible.length > nodes.length) {
    state.generation = replaceGeneration
    state.visible = { length: 0, lastCheckpoint: -1, lastUser: -1 }
  }
  const visible = state.visible
  for (; visible.length < nodes.length; visible.length++) {
    const seq = nodes[visible.length]
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message') continue
    if (isRealUserEvent(event, state.claims)) visible.lastUser = Math.max(visible.lastUser, seq)
    else if (isCompactCheckpointSource(event.data?.source)) {
      visible.lastCheckpoint = Math.max(visible.lastCheckpoint, seq)
    }
  }
  return visible.lastUser > visible.lastCheckpoint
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

export function softPressure(session, measurement, pendingTokens, budget) {
  if (budget === undefined) return false
  let dialogue = measurement.surfaceTokens + pendingTokens
  if (dialogue < budget) return false
  // Compare route-priced surface nodes, not the anchored full request total.
  for (const node of measurement.nodes) {
    if (session.eventAt(node.seq)?.type !== 'system/message') continue
    dialogue -= node.tokens
    if (dialogue < budget) return false
  }
  return true
}

export default class ContextLayersCompaction extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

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
    backgroundTimeoutMs: z.natural(),
    backgroundMinIntervalMs: z.natural(),
    backgroundIncludeSubagents: z.boolean(),
    backgroundPressureRatio: z.number(),
    backgroundMinNewTokens: z.natural(),
    backgroundMinSavingsTokens: z.natural(),
    backgroundSummaryMaxTokens: z.natural(),
    restoreWorkspace: z.boolean(),
    rememberDecisions: z.boolean(),
  })

  constructor(ctx, config = {}) {
    super(ctx)
    this.policy = resolveConfig(config)
    this.overflowRetries = new WeakMap()
    this.overflowAgents = new WeakMap()
    this.assumedWindows = new Set()
    this.backgroundTimers = new Map()
    this.backgroundJobs = new Map()
    this.lastBackgroundAt = new WeakMap()
    this.backgroundAbort = new AbortController()
    ctx.on('agent/created', ({ agent }) => { this.runtimePolicy(agent.session) })
    if (this.policy.auto) this.registerAutomaticCompaction()
    if (this.policy.background) this.registerBackgroundCompaction()
    if (this.policy.restoreWorkspace || this.policy.rememberDecisions) this.registerContinuity()
  }

  runtimePolicy(session) {
    const store = this.ctx.get(POLICY_SERVICE)
    store?.markActive(session)
    return store?.effective(session)
  }

  backgroundEnabled(session) {
    return this.policy.background && this.runtimePolicy(session)?.background !== false
  }

  registerContinuity() {
    const { ctx } = this
    const ready = ctx.sessionProjections.register(continuityProjection)
    ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision.kind !== 'enter' || signal.aborted) return decision
      try {
        if (!decision.messages.length && !historyFor(agent.session).hasToolContinuation) return decision
        const projection = await ready
        ctx.fiber.assertActive()
        if (signal.aborted) return decision
        if (this.runtimePolicy(agent.session)?.memoryScope === 'temporary') return decision
        const message = continuityMessage(ctx, agent, projection.stateOf(agent.session), decision, this.policy)
        return message ? { ...decision, messages: [...decision.messages, message] } : decision
      } catch (error) {
        ctx.logger.warn(`context-layers: could not reconstruct workspace context: ${String(error)}`)
        return decision
      }
    }, { prepend: true })
    this.continuityReady = ready
  }

  async [Service.init]() {
    await this.continuityReady
  }

  registerAutomaticCompaction() {
    const { ctx } = this
    const log = (result, trigger) => ctx.logger.info(
      `context-layers compaction (${trigger}): replaced ${result.shadowedSeqs.length} surface nodes `
      + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`,
    )

    ctx.on('agent/pre-step', async ({ agent, signal, modelSelection, messages }, next) => {
      if (!signal.aborted) {
        const header = switchHeader(agent.session.requestHeader(), modelSelection)
        try {
          let pending = 0, pendingSystem = 0
          for (const message of messages) {
            const tokens = ctx.tokenMeter.estimateMessage(message)
            pending += tokens
            if (message.role === 'system') pendingSystem += tokens
          }
          const result = await this.compactIfNeeded(agent, 'pressure', signal, header, pending, pending - pendingSystem)
          if (result) log(result, 'step pressure')
        } catch (error) {
          if (header) {
            signal.throwIfAborted()
            throw new LlmError(`Cannot switch to ${header.config.provider}/${header.config.model}: ${String(error)}. The previous request model is preserved.`,
              'MODEL_SWITCH_COMPACTION_FAILED', { cause: error })
          }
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
    // Maintenance can keep the agent idle while a followup is already queued.
    ctx.on('session/event', (session, event) => {
      if (event.type === 'agent/inbox/spliced' && event.data.inserted?.length) {
        this.backgroundJobs.get(session)?.abort()
      }
    })
    ctx.on('domain/changed', change => {
      if (change.domain !== POLICY_DOMAIN) return
      const store = ctx.get(POLICY_SERVICE)
      if (!store) return
      for (const agent of this.backgroundTimers.keys()) {
        if (this.policyChangeAffects(store, agent.session, change)) this.cancelBackground(agent)
      }
      for (const [session, job] of this.backgroundJobs) {
        if (this.policyChangeAffects(store, session, change)) job.abort()
      }
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.scheduleBackground(agent)
      else this.cancelBackground(agent)
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.backgroundJobs.get(agent.session)?.abort()
      this.cancelBackground(agent)
      this.lastBackgroundAt.delete(agent)
    })
    ctx.effect(() => () => {
      this.backgroundAbort.abort()
      this.clearBackgroundTimers()
    }, 'dsh-context-layers background compaction')
  }

  policyChangeAffects(store, session, change) {
    return change.table === 'sessions' ? change.key === session.id
      : change.table === 'workspaces' && change.key === store.workspaceId(session)
  }

  scheduleBackground(agent) {
    if (this.backgroundAbort.signal.aborted) return
    if (!this.backgroundEnabled(agent.session)) return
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
    if (!this.backgroundEnabled(agent.session)) return
    if (!this.policy.backgroundIncludeSubagents && isSubagentSession(agent.session)) return
    if (agent.status !== 'idle') return
    if (!hasNewRealUserSinceCheckpoint(agent.session)) return

    const last = this.lastBackgroundAt.get(agent) ?? 0
    if (Date.now() - last < this.policy.backgroundMinIntervalMs) {
      this.scheduleBackground(agent)
      return
    }

    const { session } = agent
    if (this.backgroundJobs.has(session)) return
    const job = new AbortController()
    this.backgroundJobs.set(session, job)
    const timeout = setTimeout(() => job.abort(new DOMException('background summary timed out', 'TimeoutError')), this.policy.backgroundTimeoutMs)
    const stopWatching = () => {
      clearTimeout(timeout)
      if (this.backgroundJobs.get(session) === job) this.backgroundJobs.delete(session)
    }
    try {
      const signal = AbortSignal.any([job.signal, this.backgroundAbort.signal])
      const result = await this.compactNow(agent, signal, undefined, false, stopWatching)
      if (!result) return
      this.lastBackgroundAt.set(agent, Date.now())
      this.ctx.logger.info(
        `context-layers background compaction: replaced ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`,
      )
    } catch (error) {
      if (this.backgroundAbort.signal.aborted) return
      this.lastBackgroundAt.set(agent, Date.now())
      if (job.signal.reason?.name === 'AbortError') return
      const message = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn(`context-layers background compaction failed: ${message}; continuing`)
    } finally {
      stopWatching()
    }
  }

  async pressureThreshold(target, header, signal, strict = false) {
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    signal?.throwIfAborted()
    const key = `${target.provider}/${target.model}`
    let contextWindow = info.context?.contextWindow
    if (contextWindow === undefined) {
      if (strict) throw new Error(`context-layers: ${key} declares no context window`)
      contextWindow = this.policy.defaultContextWindow
      if (!this.assumedWindows.has(key)) {
        this.assumedWindows.add(key)
        this.ctx.logger.warn(`context-layers: ${key} declares no contextWindow; assuming ${contextWindow} tokens`)
      }
    }
    const reserved = header?.config.maxTokens ?? info.defaultMaxTokens ?? 0
    const fits = contextWindow - reserved
    const headroom = this.policy.headroomTokens === DEFAULTS.headroomTokens && fits <= DEFAULTS.headroomTokens
      ? Math.floor(Math.max(0, fits) / 10) : this.policy.headroomTokens
    return compactionThreshold({ contextWindow, ratio: this.policy.thresholdRatio, reserved, headroom })
  }

  async compactIfNeeded(agent, trigger, signal, switchTo, enteringTokens = 0, enteringDialogueTokens = enteringTokens) {
    const target = switchTo?.config ?? targetFor(agent)
    if (!target) return null
    if (trigger === 'context-overflow') {
      const pruner = this.ctx.get('toolResultPruner')
      if (typeof pruner?.pruneSession === 'function') pruner.pruneSession(agent.session)
      const measurement = this.ctx.tokenMeter.measure(agent.session)
      const range = this.selectTokenRange(agent.session, measurement, this.fallbackBudget(measurement, this.runtimePolicy(agent.session)))
      if (!range) return null
      return this.compactRange(range.start, range.end, agent, signal)
    }

    const meter = this.ctx.tokenMeter
    const measure = () => meter.measure(agent.session, switchTo)
    const mode = this.runtimePolicy(agent.session)
    const available = await this.pressureThreshold(target, switchTo ?? agent.session.requestHeader(), signal, Boolean(switchTo))
    const threshold = switchTo ? available - enteringTokens : available
    const pressure = measurement => measurement.totalTokens >= threshold
    const overSoft = measurement => softPressure(agent.session, measurement, enteringDialogueTokens, mode?.surfaceBudget)
    if (switchTo && threshold <= 0) throw new Error('incoming input exceeds the destination context budget')
    let measurement = measure()
    if (!pressure(measurement) && !overSoft(measurement)) return null

    assertNoActiveCompaction(agent.session, 'layered pressure compaction')
    const pruner = this.ctx.get('toolResultPruner')
    if (typeof pruner?.pruneSession === 'function') pruner.pruneSession(agent.session)
    measurement = measure()
    if (!pressure(measurement) && !overSoft(measurement)) return null

    // A soft budget never makes a valid route switch fail, or eats the current
    // raw turn just because the newest attachment/tool result is large.
    if (!pressure(measurement)) {
      const range = this.selectRange(agent.session, measurement, mode.retainTurns ?? this.policy.retainTurns)
      if (!range || selectedTokenCount(agent.session, measurement, range) < 1024) return null
      try {
        const result = await this.compactRange(range.start, range.end, agent, signal)
        if (switchTo && pressure(measure())) throw new Error('destination context budget exceeded after compaction')
        return result
      } catch (error) {
        signal?.throwIfAborted()
        if (switchTo && pressure(measure())) throw error
        this.ctx.logger.warn(`context-layers soft budget could not be reached: ${String(error)}`)
        return null
      }
    }

    let result = null
    let failed
    for (let attempt = 0; attempt <= this.policy.maxCompactionRetries; attempt += 1) {
      signal?.throwIfAborted()
      const measurement = measure()
      let range
      if (!attempt) {
        range = this.selectRange(agent.session, measurement, mode?.retainTurns ?? this.policy.retainTurns)
        if (!range) continue
      } else {
        let retain = Math.max(1, Math.floor(Math.min(this.fallbackBudget(measurement, mode), switchTo ? threshold / 4 : Infinity) / attempt))
        if (failed?.error instanceof SummaryBudgetError) {
          // A normal tail fallback often makes the input larger. Keep the
          // existing tail plus half of the failed prefix instead.
          const end = measurement.nodes.findIndex(node => node.seq === failed.range.end)
          const tail = measurement.nodes.slice(end + 1).reduce((sum, node) => sum + node.tokens, 0)
          retain = tail + Math.max(1, Math.ceil(selectedTokenCount(agent.session, measurement, failed.range) / 2))
        }
        range = this.selectTokenRange(agent.session, measurement, retain)
        if (!range || (failed && range.end === failed.range.end)) break
      }
      try {
        result = await this.compactRange(range.start, range.end, agent, signal)
        failed = undefined
      } catch (error) {
        signal?.throwIfAborted()
        if (!(error instanceof SummaryBudgetError || error instanceof SummarySizeError)) throw error
        failed = { range, error }
        continue
      }
      if (measure().totalTokens < threshold) return result
    }
    if (failed) throw failed.error
    if ((result || switchTo) && measure().totalTokens >= threshold) {
      throw new Error(`context-layers: compaction still above threshold (${measure().totalTokens} >= ${threshold})`)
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
      inboxClaims: historyFor(session).claims,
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

  fallbackBudget(measurement, mode) {
    return Math.max(
      1,
      Math.min(this.policy.fallbackRetainTokens, mode?.fallbackCap ?? Infinity, Math.floor(measurement.totalTokens * 0.25)),
    )
  }

  async qualifiesForBackground(agent, measurement, range, signal) {
    const { session } = agent
    const policy = this.policy
    const head = session.requestHeader()
    const target = targetFor(agent)
    if (!target) return false
    const first = session.surface.nodes.indexOf(range.start)
    const last = session.surface.nodes.indexOf(range.end)
    let fresh = 0
    for (const node of measurement.nodes.slice(first, last + 1)) {
      const event = session.eventAt(node.seq)
      if (!event || event.type === 'system/message') continue
      if (event.type === 'user/message' && (event.data.source.kind === 'task-card'
        || event.data.source.kind === 'context-layers-workspace' || isCompactCheckpointSource(event.data.source))) continue
      fresh += node.tokens
    }
    // Reserve room for the entire capped output plus framing; check actual savings before committing.
    const outputCap = Math.min(policy.maxTokens, policy.backgroundSummaryMaxTokens)
    if (fresh < policy.backgroundMinNewTokens || fresh - outputCap - 128 < policy.backgroundMinSavingsTokens) return false
    if (policy.backgroundPressureRatio === 0) return true
    const threshold = await this.pressureThreshold(target, head, signal)
    const mode = this.runtimePolicy(session)
    return measurement.totalTokens >= threshold * policy.backgroundPressureRatio
      || softPressure(session, measurement, 0, mode && (mode.complexity === 'deep' ? 0.5 : 0.75) * mode.surfaceBudget)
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

  compactNow(agent, signal, sourceCommandId, allowTokenFallback = true, beforeCommit) {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async agentSignal => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          const measurement = this.ctx.tokenMeter.measure(agent.session)
          const mode = this.runtimePolicy(agent.session)
          const primary = this.selectRange(agent.session, measurement, mode?.retainTurns ?? this.policy.retainTurns)
          const range = primary ?? (allowTokenFallback
            ? this.selectTokenRange(agent.session, measurement, this.fallbackBudget(measurement, mode))
            : null)
          if (!range) return null
          if (selectedTokenCount(agent.session, measurement, range) < MIN_COMPACT_TOKENS) return null
          if (beforeCommit) {
            if (!await interruptibleSummary(() => this.qualifiesForBackground(agent, measurement, range, operationSignal), operationSignal)) return null
            operationSignal.throwIfAborted()
          }
          return await compactSurfaceRegion(
            this.dependencies(Boolean(beforeCommit)),
            agent,
            range.start,
            range.end,
            {
              owner: null,
              stability: 'selected-span',
              beforeCommit,
              ...(beforeCommit ? { minSavingsTokens: this.policy.backgroundMinSavingsTokens } : {}),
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

  dependencies(background = false) {
    return {
      meter: this.ctx.tokenMeter,
      summarize: (messages, agent, signal, seqs) => this.summarize(messages, agent, signal, seqs, background),
      frame: frameLayeredCheckpoint,
      recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall('compaction/summary-error', {
        session: agent.session,
        sourceEventSeqs,
        error,
        ...(signal === undefined ? {} : { signal }),
      }, () => false),
    }
  }

  async summarize(messages, agent, signal, seqs, background = false) {
    let policy = background
      ? { ...this.policy, maxTokens: Math.min(this.policy.maxTokens, this.policy.backgroundSummaryMaxTokens) }
      : this.policy
    // One choice governs manual, pressure, background and switch compaction.
    const compression = this.ctx.get(POLICY_SERVICE)?.compression?.()
    if (compression?.useSessionModel) {
      policy = { ...policy, useSessionModel: true }
    } else if (compression) {
      policy = { ...policy, summarizationProvider: compression.provider, summarizationModel: compression.model }
    }
    return summarizeLayered(this.ctx, agent.session, agent, messages, policy, signal, seqs)
  }
}
