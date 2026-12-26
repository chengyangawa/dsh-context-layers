import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { SummaryBudgetError, SummaryFormatError, SummaryOutputLimitError, SummaryRouteError, SummarySizeError } from './summary.js'

export const name = 'command-compact'
export const inject = ['commands', 'compaction']

const changeModel = '可在「设置 → 分层上下文 → 压缩模型」换一个模型后重试。'
const logHint = '技术细节见会话日志。'

function summaryFailure(error) {
  const seen = new Set()
  for (let cause = error.cause; cause instanceof Error && !seen.has(cause) && seen.size < 8; cause = cause.cause) {
    seen.add(cause)
    const code = typeof cause.code === 'string' ? cause.code.toLowerCase() : ''
    const status = cause.failure?.status ?? cause.status
    if (cause instanceof SummaryOutputLimitError) return `摘要写到输出上限，被截断了。${changeModel}`
    if (cause instanceof SummaryBudgetError) return `待整理的内容超出了压缩模型可用的上下文空间。请选择上下文窗口更大的压缩模型。`
    if (cause instanceof SummarySizeError) return '生成的摘要没有比原文更短，继续使用原文。'
    if (cause instanceof SummaryFormatError) return `压缩模型没有返回完整、可用的摘要。${changeModel}`
    if (cause instanceof SummaryRouteError) return `没有找到可用的压缩模型。${changeModel}`
    // Provider messages can contain arbitrary request details. Never echo them to chat.
    if (['model_not_found', 'unknown_model', 'model_unsupported', 'no_adapter'].includes(code)
      || (code === 'server' || /^http_\d{3}$/u.test(code)) && /\bmodel_not_found\b|\bno available channel for model\b/iu.test(cause.message)) {
      return `压缩模型不可用：供应商找不到该模型，或没有可用通道。${changeModel}`
    }
    if (['auth', 'missing_credential', 'invalid_credential', 'account_sign_in_required', 'account_token_invalid'].includes(code)
      || status === 401 || status === 403) return '压缩模型的供应商拒绝了请求。请检查供应商的登录、密钥或模型权限。'
    if (code === 'quota' || code === 'account_quota') return '压缩模型的供应商额度不足。请检查余额、用量，或换一个压缩模型。'
    if (code === 'rate_limit' || status === 429) return '压缩模型的供应商限制了请求。请稍后重试。'
    if (code === 'timeout') return '等待压缩模型响应超时。请稍后重试，或换一个压缩模型。'
    if (code === 'transport' || code === 'stream_closed') return '与压缩模型供应商的连接失败或中断。请检查网络后重试。'
    if (Number.isInteger(status) && status >= 500 && status < 600) {
      return `压缩模型的供应商暂时无法处理请求（HTTP ${status}）。稍后或换一个压缩模型再试。`
    }
    if (code === 'server') return '压缩模型的供应商暂时无法处理请求。稍后或换一个压缩模型再试。'
  }
  return '未能生成摘要，暂时无法判断具体原因。'
}

function failure(error) {
  switch (error.code) {
    case 'busy': return '当前会话还在运行，或已有压缩进行中。请等它结束再试。'
    case 'cancelled': return '已取消上下文压缩。'
    case 'changed': return '待压缩的历史在处理期间发生了变化。请等会话空闲后再试。'
    case 'summary': return `压缩未完成：${summaryFailure(error)} 未用摘要替换原对话。${logHint}`
    case 'commit': return `压缩未能顺利写入，会话状态可能已变化。请先检查当前会话再重试。${logHint}`
    case 'persistence': return `摘要已生成，但无法确认会话已保存。请检查当前会话。${logHint}`
    default: return `压缩未完成，请先检查当前会话。${logHint}`
  }
}

export async function executeCompact(compaction, { agent, signal, commandId, rawInput }) {
  if (rawInput.trim()) return { kind: 'error', text: '用法：/compact（不带参数）' }
  try {
    const result = await compaction.compactNow(agent, signal, commandId)
    return result === null ? { kind: 'success', text: '目前没有足够的旧历史可压缩。' } : {
      kind: 'success',
      text: `已压缩 ${result.shadowedSeqs.length} 项历史记录（约 ${result.shadowedTokenCount} tokens）。`,
      sourceEventSeq: result.summarySeq,
    }
  } catch (error) {
    if (signal.aborted) return { kind: 'error', text: '已取消上下文压缩。' }
    if (error instanceof ManualCompactionError) return { kind: 'error', text: failure(error) }
    throw error
  }
}

export function apply(ctx) {
  const active = new Set()
  function handler(invocation) {
    const operation = executeCompact(ctx.compaction, invocation)
    active.add(operation)
    const retire = () => { active.delete(operation) }
    void operation.then(retire, retire)
    return operation
  }
  ctx.effect(function* () {
    yield async () => { await Promise.allSettled(active) }
    yield ctx.commands.register({ definitionId: '@deepseek-ai/dsh-command-compact', name: 'compact',
      description: 'Compact older conversation history', handler })
  }, 'context-layers compact command')
}
