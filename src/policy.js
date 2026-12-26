import { z } from 'zod'

export const POLICY_SERVICE = 'contextPolicy'
// The backend uses the domain name as its storage unit identifier (no hyphens).
export const POLICY_DOMAIN = 'dsh_context_policy'
export const policySchema = z.strictObject({
  complexity: z.enum(['light', 'standard', 'deep']),
  memoryScope: z.enum(['temporary', 'session', 'workspace']),
})
export const DEFAULT_POLICY = Object.freeze({ complexity: 'standard', memoryScope: 'session' })
export const COMPLEXITY = Object.freeze({
  light: Object.freeze({ surfaceBudget: 16_384, retainTurns: 1, fallbackCap: 4096, background: false, taskCard: 'minimal' }),
  standard: Object.freeze({ surfaceBudget: 65_536, background: true, taskCard: 'standard' }),
  deep: Object.freeze({ surfaceBudget: 131_072, retainTurns: 4, background: true, taskCard: 'full' }),
})

/** Global defaults are a pair a fresh or inheriting Session can use as-is. */
export function globalPolicy(value) {
  if (!value || typeof value !== 'object' || value.memoryScope === 'workspace') return DEFAULT_POLICY
  const parsed = policySchema.safeParse({ complexity: value.complexity, memoryScope: value.memoryScope })
  return parsed.success ? parsed.data : DEFAULT_POLICY
}

/** Preferences only; never read another Session's events or mutable tool cwd. */
export function createPolicyStore(domain, getRegistry, getGlobal = () => DEFAULT_POLICY) {
  const sessions = domain.table('sessions')
  const workspaces = domain.table('workspaces')
  const resolved = new WeakMap()
  const active = new WeakSet()

  function workspaceId(session) {
    const registry = getRegistry()
    const known = resolved.get(session)
    if (known && registry?.get(known)) return known
    const cwd = session.header?.cwd
    return cwd ? registry?.list().find(workspace => workspace.path === cwd)?.id : undefined
  }

  async function resolveWorkspace(session, signal) {
    const registry = getRegistry()
    if (workspaceId(session) || !session.header?.cwd || !registry) return
    let workspace
    try { workspace = await registry.resolveByPath(session.header.cwd) } catch (error) {
      // A deleted or inaccessible directory cannot be resolved. Unexpected
      // registry errors must not look like an unregistered workspace.
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error?.code)) throw error
    }
    signal?.throwIfAborted()
    if (workspace) resolved.set(session, workspace.id)
  }

  function view(session) {
    const id = workspaceId(session)
    const workspaceDefault = id ? workspaces.get(id) ?? null : null
    const sessionPolicy = sessions.get(session.id)
    const globalDefault = globalPolicy(getGlobal())
    return {
      ...(sessionPolicy ?? workspaceDefault ?? globalDefault),
      source: sessionPolicy ? 'session' : workspaceDefault ? 'workspace' : 'global',
      globalDefault,
      workspaceDefault,
      workspaceAvailable: Boolean(id),
      workspaceWritable: Boolean(id),
      active: active.has(session),
    }
  }

  return {
    workspaceId, resolveWorkspace, view,
    markActive(session) { active.add(session) },
    effective(session) {
      const { complexity, memoryScope } = view(session)
      return { complexity, memoryScope, ...COMPLEXITY[complexity] }
    },
    async change(session, operation, policy, signal) {
      signal?.throwIfAborted()
      if (operation === 'set') await sessions.put(session.id, policySchema.parse(policy))
      if (operation === 'inherit') await sessions.delete(session.id)
      if (operation === 'default' || operation === 'default-reset') {
        const id = workspaceId(session)
        if (!id) throw new Error('This session does not belong to a registered workspace.')
        if (operation === 'default') await workspaces.put(id, policySchema.parse(policy))
        else await workspaces.delete(id)
      }
      return view(session)
    },
  }
}

export function parsePolicyCommand(input) {
  if (typeof input !== 'string' || input.length > 128) return null
  const [operation = 'status', complexity, memoryScope, ...rest] = input.trim().split(/\s+/u).filter(Boolean)
  if (['status', 'inherit', 'default-reset'].includes(operation) && complexity === undefined) return { operation }
  if (!['set', 'default'].includes(operation) || rest.length) return null
  const result = policySchema.safeParse({ complexity, memoryScope })
  return result.success ? { operation, policy: result.data } : null
}
