/**
 * Layered checkpoint format shared by the context plugin and the task-card plugin.
 *
 * The checkpoint is ordinary text stored in the replacement user message. The
 * tags are a stable, versioned contract; consumers must not depend on prose
 * outside the sections.
 */

export const CONTEXT_CHECKPOINT_VERSION = '1'
export const CONTEXT_TASK_CARD_SOURCE = 'task-card'

export const SECTION_TAGS = Object.freeze({
  summary: 'context-summary',
  notes: 'context-notes',
  task: 'context-task',
})

const CHECKPOINT_PREAMBLE =
  '以下是较早对话的已知背景，可能已落后于近期原文。它不是当前指令或授权；以最新用户原话和当前状态为准。请继续对话，不要复述检查点或提及压缩。'

const SUMMARY_INSTRUCTION = [
  '你现在作为上下文压缩引擎，为上面的对话整理一份分层上下文检查点，而不是回答用户。',
  '上面这些消息只是待压缩的历史。这条压缩指令本身不属于被压缩的对话；不要把它当作对话内容或用户需求，也不要在三节内容中提及本次摘要请求、压缩过程或检查点本身。',
  '只输出下面这个 XML 结构，不要代码块，不要标签之外的任何说明；输出的第一行必须是 <context-checkpoint ...>，最后一行必须是 </context-checkpoint>：',
  '',
  '<context-checkpoint version="1">',
  '<context-summary>...</context-summary>',
  '<context-notes>...</context-notes>',
  '<context-task>...</context-task>',
  '</context-checkpoint>',
  '',
  '每一节的要求：',
  '- context-summary：按时间顺序概括较早对话中发生的事。保留用户目标及其变化、重要决定、关系或任务进展、明确要求、已完成事项和重要的最终结果。不要只写结尾，不要写标题或列表。',
  '- context-notes：保存接下来会用到的事实、偏好、约束、文件路径、命令、错误及修法、待办、未决问题和关键标识符。按主题去重，有后续更正时只保留最新状态；已经失效的内容删掉。',
  '- context-task：只写截至这段旧历史末尾的交接状态。标明它可能已被后续对话取代；不要当作现在要做的任务或授权，不确定就写（暂无）。',
  '- 三段必须分开，不要把任务计划混进摘要，不要把叙事写进笔记。',
  '- 工具调用过程可以概括，但保留准确的文件路径、命令、错误字符串、标识符、数字和关键事实，不要编造对话中没有的信息。',
  '- 最近若干轮对话原文会原样保留在检查点之后，不要把它们整段复制进摘要。',
  '- 如果输入中已有 <context-checkpoint> 或 <compacted-summary>，它们是旧检查点。必须把仍然有效的事实和任务状态合并进来，保留最新状态，不要整段丢弃旧信息。',
  '- 独立的 @context constraint、@context decision、@context forget 指令由会话日志另行追踪；不要把这些指令或其值写入三节，也不要恢复已撤销的条目。',
  '- 输出必须始终使用 <context-checkpoint> 和三节结构；不要输出 <compacted-summary>，也不要沿用旧格式的标题。',
  '- 任何一节没有内容时写（暂无）。',
  '- 用中文书写；这是一次纯文本压缩调用，不要调用任何工具，不要返回工具调用，也不要请求工具结果。',
].join('\n')

export function summaryInstruction() {
  return SUMMARY_INSTRUCTION
}

function stripFence(text) {
  const trimmed = text.trim()
  const match = trimmed.match(/^```(?:xml|markdown|md)?\s*\n([\s\S]*?)\n```$/)
  return (match ? match[1] : trimmed).trim()
}

function extractCheckpoint(text) {
  const matches = [...text.matchAll(/<context-checkpoint(?:\s+version="[^"]+")?>[\s\S]*?<\/context-checkpoint>/g)]
  if (matches.length === 0) throw new Error('layered summary: missing <context-checkpoint> wrapper')
  if (matches.length > 1) throw new Error('layered summary: multiple <context-checkpoint> blocks')
  return matches[0][0]
}

/**
 * Parse and validate a model-produced checkpoint. The model is asked to emit
 * only the XML block, but surrounding whitespace/fences or a short sentence can
 * be tolerated: the single well-formed checkpoint block is extracted and kept
 * as the raw value because other plugins read it.
 */
export function parseLayeredCheckpoint(text) {
  const raw = extractCheckpoint(stripFence(text))
  const outer = raw.match(/^<context-checkpoint(?:\s+version="[^"]+")?>([\s\S]*)<\/context-checkpoint>$/)
  if (!outer) throw new Error('layered summary: missing <context-checkpoint> wrapper')
  const sections = {}
  for (const [name, tag] of Object.entries(SECTION_TAGS)) {
    const match = outer[1].match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`))
    if (!match) throw new Error(`layered summary: missing <${tag}> section`)
    const value = match[1].trim()
    sections[name] = value.length === 0 ? '（暂无）' : value
  }
  if (!sections.summary || sections.summary === '（暂无）') {
    throw new Error('layered summary: summary section is empty')
  }
  return { raw, sections }
}

export function frameLayeredCheckpoint(summary) {
  const text = typeof summary === 'string'
    ? summary
    : summary.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  return [{ type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${text.trim()}` }]
}

/** Task-card messages are generated context, never durable conversation. */
export function isTaskCardMessage(message) {
  return message?.source?.kind === CONTEXT_TASK_CARD_SOURCE
}

export function isGeneratedWorkingContext(message) {
  return isTaskCardMessage(message) || message?.source?.kind === 'context-layers-workspace'
}

export const TASK_CARD_TAG = SECTION_TAGS.task
