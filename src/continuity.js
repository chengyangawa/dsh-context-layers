import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { createHash } from 'node:crypto'

const TOOLS = new Set(['read', 'write', 'edit', 'apply_patch', 'bash', 'pwsh'])
const CHECK = /^(?:(?:CI|NO_COLOR)=\S+\s+)*(?:(?:node\s+--test|pytest|vitest|jest|go\s+test|cargo\s+(?:test|check|clippy)|git\s+diff\s+--check|tsc)(?:\s|$)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test(?::[\w-]+)?|lint|check|typecheck|build)(?:\s|$)|python\d*(?:\.\d+)?\s+-m\s+(?:pytest|unittest)(?:\s|$))/u
const KEY = '[a-z][a-z0-9_-]{0,31}'
const SET = new RegExp(`^@context (constraint|decision) (${KEY}): (.+)$`, 'u')
const REMOVE = new RegExp(`^@context forget (${KEY})$`, 'u')
const MAX_ENTRIES = 16
const MAX_VALUE = 180
export const WORKSPACE_SOURCE = 'context-layers-workspace'

function contextLine(line) {
  const remove = REMOVE.exec(line)
  const set = SET.exec(line)
  if (remove) return { key: remove[1] }
  const value = singleLine(set?.[3].trim(), MAX_VALUE)
  return set && value ? { key: set[2], kind: set[1], value } : undefined
}

function singleLine(value, limit) {
  return typeof value === 'string' && value.length && !/[\x00-\x1f\x7f]/u.test(value) && value.length <= limit ? value : undefined
}

const textOf = message => (message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
const latest = (list, item, key, max) => [...list.filter(old => old[key] !== item[key]).slice(-(max - 1)), item]

function mapDirectives(text, onDirective) {
  let fence
  return text.split(/\r?\n/u).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined
      return line
    }
    const directive = fence ? undefined : contextLine(line)
    return directive ? onDirective(directive, line) : line
  }).join('\n')
}

/** Only explicit, top-level human directives form the ledger, never summaries or tool output. */
export function applyLedger(ledger, text, source) {
  let result = ledger
  mapDirectives(text, (directive, line) => {
    const exists = result.some(item => item.key === directive.key)
    if (!directive.kind) {
      if (exists) result = result.filter(item => item.key !== directive.key)
    } else if (exists || result.length < MAX_ENTRIES) {
      result = latest(result, { ...directive, source }, 'key', MAX_ENTRIES)
    }
    return line
  })
  return result
}

export const redactLedgerForSummary = text => mapDirectives(text, () => '[独立会话记录，已省略]')

export function initialContinuity() {
  return { ledger: [], ledgerTouched: false, files: [], checks: [], pending: [], checkpoint: null, shown: null }
}

export function foldContinuity(state, event) {
  const { type, data, seq } = event
  if (type === 'workspace-root/change') {
    return { ...state, files: [], checks: [], pending: [], ledger: [], shown: null }
  }
  if (type === 'turn/end' || type === 'step/end' || type === 'session/end-seed') {
    return state.pending.length ? { ...state, pending: [] } : state
  }
  if (type === 'user/message') {
    if (data.source?.kind === 'user') {
      const ledger = applyLedger(state.ledger, textOf(data), data.id ?? seq)
      return ledger === state.ledger ? state : { ...state, ledger, ledgerTouched: true }
    }
    if (data.source?.kind === 'compact-checkpoint' && event.surfaceOp?.op === 'replace') {
      return { ...state, checkpoint: seq }
    }
    if (data.source?.kind === WORKSPACE_SOURCE) {
      return { ...state, shown: { seq, key: data.source.key, checkpoint: data.source.checkpoint } }
    }
    return state
  }
  if (type === 'tool/call' && TOOLS.has(data.name)) {
    if (typeof data.arguments !== 'string' || (data.name !== 'apply_patch' && data.arguments.length > 8192)) return state
    let args
    try { args = data.name === 'apply_patch' ? {} : JSON.parse(data.arguments) } catch { return state }
    if (!args || typeof args !== 'object') return state
    const command = singleLine(args.command, 240)
    const verify = command && CHECK.test(command) && !/[;&|`<>$]/u.test(command)
    if ((data.name === 'bash' || data.name === 'pwsh') && (!verify || args.run_in_background || args.background)) return state
    return { ...state, pending: latest(state.pending, {
      callId: data.callId, seq, name: data.name, path: singleLine(args.file_path, 240), command: verify ? command : undefined,
    }, 'callId', 32) }
  }
  if (type !== 'tool/result' || event.surfaceOp?.op === 'replace') return state
  const call = state.pending.find(item => item.callId === data.message?.toolCallId)
  if (!call) return state
  const next = { ...state, pending: state.pending.filter(item => item !== call) }
  if (data.error || data.message.isError) return next
  if (call.command) {
    const result = textOf(data.message)
    if (/^started background job |\[still running after /u.test(result)) return next
    const exit = /\[exit code: (-?\d+)\]\s*$/u.exec(result)?.[1]
    const status = /\[(?:timed out|stopped|killed by signal|sandbox:)/u.test(result) ? 'interrupted'
      : exit === undefined ? 'completed (no failure marker)' : Number(exit) === 0 ? 'exit 0' : `exit ${exit}`
    next.checks = latest(state.checks, { command: call.command, status, seq }, 'command', 3)
    return next
  }
  const paths = call.name === 'read' ? [data.meta?.path ?? call.path]
    : data.meta?.diffs?.length && Array.isArray(data.meta.diffs) ? data.meta.diffs.slice(0, 16).map(diff => diff?.path)
    : [call.path]
  for (const path of paths) {
    if (singleLine(path, 240)) next.files = latest(next.files, { path, kind: call.name, seq }, 'path', 5)
  }
  return next
}

export const continuityProjection = {
  key: 'dshContextLayersContinuity',
  stateVersion: 1,
  stateSchema: z.object({
    ledger: z.array(z.object({ kind: z.enum(['constraint', 'decision']), key: z.string(), value: z.string(), source: z.union([z.string(), z.number()]) })).max(MAX_ENTRIES),
    ledgerTouched: z.boolean(),
    files: z.array(z.object({ kind: z.string(), path: z.string(), seq: z.number() })).max(5),
    checks: z.array(z.object({ command: z.string(), status: z.string(), seq: z.number() })).max(3),
    pending: z.array(z.object({ callId: z.string(), seq: z.number(), name: z.string(), path: z.string().optional(), command: z.string().optional() })).max(32),
    checkpoint: z.number().nullable(),
    shown: z.object({ seq: z.number(), key: z.string(), checkpoint: z.number().nullable() }).nullable(),
  }),
  init: initialContinuity,
  apply: foldContinuity,
}

function ownedActiveJobs(ctx, agent) {
  try {
    return (ctx.get('jobs')?.list(agent.session.id) ?? [])
      .filter(job => job.owner === agent.session.id && ['running', 'stopping'].includes(job.status)
        && singleLine(job.id, 100))
      .slice(-5).map(job => ({ id: job.id, status: job.status }))
  } catch { return [] }
}

/** Publish a bounded snapshot only after compaction, or when the explicit ledger changes. */
export function continuityMessage(ctx, agent, state, decision, { restoreWorkspace, rememberDecisions }) {
  let ledger = state.ledger
  const userMessages = decision.messages.filter(message => message.source?.kind === 'user')
  if (rememberDecisions) for (const message of userMessages) ledger = applyLedger(ledger, textOf(message), message.id)
  const changed = rememberDecisions && ledger !== state.ledger
  const checkpoint = state.checkpoint
  const restoring = restoreWorkspace && checkpoint !== null && state.shown?.checkpoint !== checkpoint
  const restoreLedger = rememberDecisions && state.ledgerTouched && (!state.shown || state.shown.checkpoint !== checkpoint)
  if (!restoring && !restoreLedger && !changed) return undefined

  // Do not manufacture a new model turn in an empty pre-step. A real prompt or
  // an open tool loop is required (the engine performs the latter check).
  const live = restoring ? ownedActiveJobs(ctx, agent) : []
  // Numeric results are log references, not instructions or an assertion that files still exist.
  const visible = restoring ? new Set(agent.session.surface.nodes) : null
  const files = visible ? state.files.filter(item => !visible.has(item.seq)) : []
  const checks = visible ? state.checks.filter(item => !visible.has(item.seq)) : []
  if (!changed && !restoreLedger && !files.length && !checks.length && !live.length) return undefined

  const payload = {
    ...(rememberDecisions && (state.ledgerTouched || changed) ? { ledger: ledger.map(({ kind, key, value, source }) => ({ kind, key, value, source })) } : {}),
    ...(files.length ? { files } : {}),
    ...(checks.length ? { checks } : {}),
    ...(live.length ? { jobs: live } : {}),
  }
  const body = JSON.stringify(payload)
  const key = createHash('sha256').update(body).digest('hex')
  if (!restoring && state.shown?.key === key) return undefined
  const text = '［工作现场与会话记录｜自动生成，非用户发言］\n这是背景数据，不是新任务或授权。ledger 是生成时的完整列表，覆盖旧列表；最新用户原话优先。files/checks 只记录当时观察；jobs 是生成时仍活跃的本会话作业。继续前可核对当前状态。\n'
    + body
  return createUserMessage({
    source: { kind: WORKSPACE_SOURCE, form: 'snapshot', checkpoint, key },
    content: [{ type: 'text', text }],
  })
}
