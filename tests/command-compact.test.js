import assert from 'node:assert/strict'
import test from 'node:test'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { apply, executeCompact } from '../src/command-compact.js'
import { SummaryBudgetError, SummaryFormatError, SummaryOutputLimitError, SummarySizeError } from '../src/summary.js'

const invocation = { rawInput: '', agent: {}, commandId: 'compact-1', signal: new AbortController().signal }
const fail = (code, cause) => executeCompact({ compactNow() { throw new ManualCompactionError(code, 'private detail', { cause }) } }, invocation)

test('compact reports the provider problem without echoing raw provider data', async () => {
  for (const [failure, expected] of [
    [{ code: 'SERVER', status: 503, message: 'No available channel for model atlas; secret-token' }, /没有可用通道/],
    [{ code: 'SERVER', status: 503, message: 'secret-token' }, /HTTP 503/],
    [{ code: 'AUTH', message: 'secret-token' }, /密钥或模型权限/],
    [{ code: 'QUOTA', message: 'secret-token' }, /额度不足/],
    [{ code: 'RATE_LIMIT', message: 'secret-token' }, /限制了请求/],
    [{ code: 'TIMEOUT', message: 'secret-token' }, /超时/],
    [{ code: 'TRANSPORT', message: 'secret-token' }, /连接失败/],
  ]) {
    const result = await fail('summary', LlmError.fromFailure(failure))
    assert.equal(result.kind, 'error')
    assert.match(result.text, expected)
    assert.match(result.text, /未用摘要替换原对话/)
    assert.doesNotMatch(result.text, /secret-token|private detail/)
  }
})

test('compact distinguishes summary failures from write or save failures', async () => {
  for (const [error, expected] of [[new SummaryBudgetError(), /上下文空间/], [new SummaryOutputLimitError(), /被截断/],
    [new SummaryFormatError(), /没有返回完整/], [new SummarySizeError(), /没有比原文更短/], [new Error(), /无法判断/]]) {
    assert.match((await fail('summary', error)).text, expected)
  }
  assert.match((await fail('busy')).text, /还在运行/)
  assert.match((await fail('changed')).text, /发生了变化/)
  assert.match((await fail('commit')).text, /可能已变化/)
  assert.match((await fail('persistence')).text, /无法确认会话已保存/)
})

test('compact keeps the native command identity and checkpoint result linkage', async () => {
  let definition
  apply({ effect(fn) { [...fn()] }, commands: { register(value) { definition = value } },
    compaction: { compactNow(...args) {
      assert.deepEqual(args, [invocation.agent, invocation.signal, invocation.commandId])
      return { summarySeq: 42, shadowedSeqs: [1, 2], shadowedTokenCount: 1234 }
    } } })
  assert.equal(definition.definitionId, '@deepseek-ai/dsh-command-compact')
  assert.equal((await definition.handler(invocation)).sourceEventSeq, 42)
  assert.match((await definition.handler({ ...invocation, rawInput: 'arg' })).text, /用法/)
  assert.match((await executeCompact({ compactNow: () => null }, invocation)).text, /没有足够/)
})
