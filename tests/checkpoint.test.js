import assert from 'node:assert/strict'
import test from 'node:test'
import {
  frameLayeredCheckpoint,
  isTaskCardMessage,
  parseLayeredCheckpoint,
  summaryInstruction,
} from '../src/checkpoint.js'

const valid = `<context-checkpoint version="1">
<context-summary>用户要求修复登录接口。已完成复现。</context-summary>
<context-notes>文件：src/auth/login.js；错误：JWT expired。</context-notes>
<context-task>目标：修复登录接口；下一步：检查过期判断；完成标准：auth 测试通过。</context-task>
</context-checkpoint>`

test('parses the three layered sections and keeps the raw checkpoint', () => {
  const parsed = parseLayeredCheckpoint(valid)
  assert.equal(parsed.sections.summary, '用户要求修复登录接口。已完成复现。')
  assert.match(parsed.sections.notes, /JWT expired/)
  assert.match(parsed.sections.task, /auth 测试通过/)
  assert.equal(parsed.raw, valid)
})

test('accepts a fenced model response and rejects incomplete checkpoints', () => {
  assert.equal(parseLayeredCheckpoint('```xml\n' + valid + '\n```').sections.task.startsWith('目标'), true)
  assert.throws(() => parseLayeredCheckpoint('<context-checkpoint version="1"><context-summary>x</context-summary></context-checkpoint>'), /missing/)
  assert.throws(() => parseLayeredCheckpoint(valid.replace(/<context-summary>[\s\S]*?<\/context-summary>/, '<context-summary>  </context-summary>')), /summary section is empty/)
  assert.throws(() => parseLayeredCheckpoint('just prose'), /wrapper/)
})

test('extracts one valid checkpoint block surrounded by prose', () => {
  const parsed = parseLayeredCheckpoint('好的，以下是检查点：\n\n' + valid + '\n\n以上。')
  assert.equal(parsed.raw, valid)
  assert.equal(parsed.sections.summary, '用户要求修复登录接口。已完成复现。')
  assert.throws(
    () => parseLayeredCheckpoint(valid + '\n\n' + valid),
    /multiple <context-checkpoint> blocks/,
  )
})

test('frames the checkpoint without mutating the section tags', () => {
  const content = frameLayeredCheckpoint(valid)
  assert.equal(content.length, 1)
  assert.equal(content[0].type, 'text')
  assert.match(content[0].text, /<context-task>/)
  assert.match(content[0].text, /已知背景/)
})

test('task cards are identified by source kind only', () => {
  assert.equal(isTaskCardMessage({ source: { kind: 'task-card' } }), true)
  assert.equal(isTaskCardMessage({ source: { kind: 'user' } }), false)
  assert.equal(isTaskCardMessage({}), false)
})

test('summary instructions require separation of the three sections', () => {
  const instruction = summaryInstruction()
  assert.match(instruction, /context-summary/)
  assert.match(instruction, /context-notes/)
  assert.match(instruction, /context-task/)
  assert.match(instruction, /不要调用任何工具/)
  assert.match(instruction, /压缩指令本身不属于被压缩的对话/)
  assert.match(instruction, /不要.*提及本次摘要请求/)
  assert.match(instruction, /<compacted-summary>/)
  assert.match(instruction, /第一行必须是 <context-checkpoint/)
})
