import assert from 'node:assert/strict'
import test from 'node:test'
import { historyFor } from '../src/history.js'
import { assertNoActiveCompaction, inspectEntryState } from '../src/region.js'

test('history reads each event once across queue, claim, step and lock boundaries', () => {
  const events = []
  const reads = []
  const session = { get seq() { return events.length }, eventAt(i) { reads.push(i); return events[i] } }
  const append = (type, data) => events.push({ seq: events.length, type, data })
  const message = { id: 'wake', source: { kind: 'user' } }
  const splice = data => append('agent/inbox/spliced', { target: 'next-step', start: 0, ...data })
  splice({ inserted: [message] })
  assert.equal(historyFor(session).claims.size, 0)
  append('turn/start', { turn: 1 })
  splice({ removedCount: 1 })
  assert.equal(historyFor(session).claims.get('wake'), 'next-step')
  append('step/start')
  assert.equal(historyFor(session).claims.get('wake'), 'next-turn')
  append('compaction/start')
  assert.throws(() => assertNoActiveCompaction(session, 'test'), /already in progress/)
  append('session/end-seed')
  assertNoActiveCompaction(session, 'test')
  append('turn/end')
  assert.equal(inspectEntryState(session).openTurn, null)
  historyFor(session)
  assert.deepEqual(reads, events.map(e => e.seq))
  assert.equal(historyFor({ seq: 0 }).claims.size, 0)
})
