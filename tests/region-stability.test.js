import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { compactSurfaceRegion } from '../src/region.js'
import { SummaryBudgetError } from '../src/summary.js'
import { hostFixture } from './fixture.js'

const original = 'alpha '.repeat(80)
const projected = 'omega '.repeat(80)
const summary = { summary: [{ type: 'text', text: 'Summary' }], provider: 'test', model: 'test', maxTokens: 100 }

async function fixture(t, stability) {
  const { ctx } = await hostFixture(t)
  const projectionType = 'test/message-projection'
  const data = await ctx.sessionData.create(SessionId('region-stability'))
  const session = Session.fromData(data, { mode: 'create', projections: [{
    type: projectionType,
    project({ data: { seq, text } }, { events, messages }) {
      const before = messages.get(seq) ?? events[seq].data
      const content = Object.freeze([Object.freeze({ type: 'text', text })])
      return new Map([[seq, Object.freeze({ ...before, content })]])
    },
  }] })
  const whole = stability === 'whole-surface'
  if (whole) session.append('turn/start', { turn: 0 })
  const add = text => session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' }).seq
  const selected = add(original)
  const retained = add(original)
  const surface = [selected, retained]
  const project = seq => {
    const measurement = ctx.tokenMeter.measure(session).nodes
    session.append(projectionType, { seq, text: projected })
    assert.equal(session.deriveEventMessage(session.eventAt(seq)).content[0].text, projected)
    assert.deepEqual(session.surface.nodes, surface)
    assert.deepEqual(ctx.tokenMeter.measure(session).nodes, measurement)
  }
  const compact = (summarize, recover = () => false) => compactSurfaceRegion({
    meter: ctx.tokenMeter, frame: content => content, recover, summarize,
  }, { session }, selected, selected, { stability, owner: whole ? 'current-turn' : null })
  const assertNoCommit = () => {
    assert.deepEqual(session.surface.nodes, surface)
    const end = session.eventAt(session.seq - 1)
    assert.equal(end.type, 'compaction/end')
    assert.match(end.data.error, /during summarization/)
    assert.equal(session.eventAt(session.seq - 2).type, projectionType)
  }
  return { compact, project, assertNoCommit, session, selected, retained }
}

test('commit failure cannot escape as a retryable budget error', async t => {
  const { session, compact } = await fixture(t, 'whole-surface')
  const append = session.append.bind(session)
  const failure = new SummaryBudgetError('commit hook failed')
  t.mock.method(session, 'append', (type, ...args) => {
    if (type === 'compaction/summary') throw failure
    return append(type, ...args)
  })
  await assert.rejects(compact(async () => summary), error => {
    assert.equal(error.cause, failure)
    assert.ok(!(error instanceof SummaryBudgetError))
    return true
  })
  assert.equal(session.eventAt(session.seq - 1).type, 'compaction/end')
})

test('whole-surface stability rejects a same-priced rewrite outside the selected span', async t => {
  const { compact, project, assertNoCommit, retained } = await fixture(t, 'whole-surface')
  await assert.rejects(compact(async messages => {
    assert.equal(messages[0].content[0].text, original)
    project(retained)
    return summary
  }), /session surface changed during summarization/)
  assertNoCommit()
})

test('selected-span stability rejects a same-priced rewrite inside the span', async t => {
  const { compact, project, assertNoCommit, selected } = await fixture(t, 'selected-span')
  await assert.rejects(compact(async messages => {
    assert.equal(messages[0].content[0].text, original)
    project(selected)
    return summary
  }), { code: 'changed' })
  assertNoCommit()
})

test('selected-span stability allows a same-priced rewrite outside the span', async t => {
  const { compact, project, retained, session } = await fixture(t, 'selected-span')
  const result = await compact(async () => {
    project(retained)
    return summary
  })
  assert.equal(session.eventAt(result.summarySeq).type, 'compaction/summary')
  assert.equal(session.surface.nodes[1], retained)
  assert.equal(session.deriveEventMessage(session.eventAt(retained)).content[0].text, projected)
})

test('a stale summary failure cannot invoke recovery on the rewritten span', async t => {
  const { compact, project, assertNoCommit, selected } = await fixture(t, 'selected-span')
  let recovered = false
  await assert.rejects(compact(async () => {
    project(selected)
    throw new Error('request failed')
  }, () => { recovered = true; return false }), { code: 'changed' })
  assert.equal(recovered, false)
  assertNoCommit()
})

for (const stability of ['whole-surface', 'selected-span']) {
  test(`${stability} retries with a fresh snapshot after intentional recovery`, async t => {
    const { compact, project, session, selected } = await fixture(t, stability)
    const inputs = []
    const failure = new Error('request failed')
    const result = await compact(async messages => {
      inputs.push(messages[0].content[0].text)
      if (inputs.length === 1) throw failure
      return summary
    }, (error, _agent, seqs) => {
      assert.equal(error, failure)
      assert.deepEqual(seqs, [selected])
      project(selected)
      return true
    })
    assert.deepEqual(inputs, [original, projected])
    assert.equal(session.eventAt(result.summarySeq).type, 'compaction/summary')
  })
}
