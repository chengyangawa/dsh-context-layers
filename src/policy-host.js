import z from '@deepseek-ai/schemastery'
import { createPolicyStore, parsePolicyCommand, POLICY_DOMAIN, POLICY_SERVICE, policySchema } from './policy.js'

export const name = 'context-layers-policy'
export const inject = ['storageDomain', 'commands']
export const Config = z.object({
  complexity: z.union(['light', 'standard', 'deep']).default('standard').volatile(),
  memoryScope: z.union(['temporary', 'session']).default('session').volatile(),
  summarizationProvider: z.string().default('').volatile(),
  summarizationModel: z.string().default('').volatile(),
  useSessionModel: z.boolean().default(false).volatile(),
})

function read(config, field) {
  const value = config?.[field]
  return value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

export async function apply(ctx, config) {
  const domain = await ctx.storageDomain.open({
    name: POLICY_DOMAIN,
    version: 1,
    layout: 'per-record',
    tables: { sessions: { valueSchema: policySchema }, workspaces: { valueSchema: policySchema } },
  })
  ctx.effect(() => () => domain.close(), 'close context policy storage')
  if (typeof ctx.inject === 'function' && ctx.fiber) {
    ctx.inject(['settings'], child => {
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    })
  }
  // The root policy may open storage before the optional registry is ready.
  const store = createPolicyStore(domain, () => ctx.get('workspaceRegistry'), () => ({
    complexity: read(config, 'complexity'), memoryScope: read(config, 'memoryScope'),
  }))
  const compression = () => {
    if (read(config, 'useSessionModel') === true) return { useSessionModel: true }
    const provider = read(config, 'summarizationProvider') || ''
    const model = read(config, 'summarizationModel') || ''
    return provider && model ? { provider, model } : undefined
  }
  ctx.provide(POLICY_SERVICE, { ...store, compression })
  ctx.on('agent/created', async ({ agent, signal }) => {
    if (!signal?.aborted) await store.resolveWorkspace(agent.session, signal)
  })
  // DSH's commands/execute Remote endpoint is owner-only for shared sessions.
  // No model Tool is registered: retaining/writing broader context is user policy.
  ctx.commands.register({
    definitionId: 'dsh-context-layers/context-policy',
    name: 'context-policy',
    description: 'Show or change the context policy for this session or workspace.',
    input: { hint: 'status | set <light|standard|deep> <temporary|session|workspace> | inherit | default <complexity> <scope> | default-reset' },
    // The chat renderer needs the origin before the result arrives (command/run).
    recordInput: true,
    async handler({ agent, rawInput, signal }) {
      const parsed = parsePolicyCommand(rawInput.trimStart().replace(/^--panel\s+/u, ''))
      if (!parsed) return { kind: 'error', text: 'Invalid context policy. Use status, set <complexity> <scope>, inherit, default <complexity> <scope>, or default-reset.' }
      try {
        await store.resolveWorkspace(agent.session, signal)
        const view = await store.change(agent.session, parsed.operation, parsed.policy, signal)
        return { kind: 'success', text: JSON.stringify(view) }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}
