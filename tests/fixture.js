import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Agents from '@deepseek-ai/dsh-agent'
import Loop from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionHost from '@deepseek-ai/dsh-session-store'
import Projections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'

export async function hostFixture(t, stream, options = {}) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService).await()
  await ctx.plugin(SessionHost).await()
  await ctx.plugin(LlmRuntime).await()
  await ctx.plugin(Projections).await()
  await ctx.plugin(Agents).await()
  await ctx.plugin(SystemPrompt, {
    ...(options.personaPrefix === undefined ? {} : { personaPrefix: options.personaPrefix }),
  }).await()
  await ctx.plugin(Tools).await()
  await ctx.plugin(NativeToolRegistry).await()
  await ctx.plugin(Loop, { maxParallelToolCalls: 10 }).await()
  await ctx.plugin(TokenMeter).await()

  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) {
      return {
        provider,
        id: model,
        name: model,
        context: { contextWindow: options.windows?.[model] ?? options.contextWindow ?? 1_048_576 },
        defaultMaxTokens: options.defaultMaxTokens ?? 4096,
      }
    }
    stream(request) { return stream(request) }
  }
  ctx.llm.registerAdapter(['test'], new Adapter())
  assert.ok(ctx.agentLoop)
  const errors = []
  ctx.on('agent/error', payload => { errors.push(payload) })
  return { ctx, errors }
}

export async function* textResponse(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
