import assert from 'node:assert/strict'
import test from 'node:test'
import { selectSurfaceRange, selectTokenSurfaceRange } from '../src/selection.js'

const ev = (type, source) => ({ type, data: source ? { source } : {} })
const user = (kind = 'user') => ev('user/message', { kind })

function input(nodes, events, extra = {}) {
  return {
    nodes,
    eventAt: seq => events[seq],
    balancedBefore: () => true,
    balancedAfter: () => true,
    retainTurns: 2,
    ...extra,
  }
}

test('keeps the latest N real user turns and compacts everything before them', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6]
  const events = {
    0: ev('system/message'),
    1: user(), 2: ev('assistant/message'),
    3: user(), 4: ev('assistant/message'),
    5: user(), 6: ev('assistant/message'),
  }
  assert.deepEqual(selectSurfaceRange(input(nodes, events)), { start: 1, end: 2, startIdx: 1, endIdx: 2 })
  assert.deepEqual(selectSurfaceRange(input(nodes, events, { retainTurns: 1 })), { start: 1, end: 4, startIdx: 1, endIdx: 4 })
  assert.deepEqual(selectSurfaceRange(input(nodes, events, { retainTurns: 0 })), { start: 1, end: 6, startIdx: 1, endIdx: 6 })
})

test('injected messages do not consume the retention budget', () => {
  const nodes = [10, 20, 30, 40, 50, 60]
  const events = {
    10: ev('system/message'),
    20: user(),
    30: user('memory'),
    40: user('task-card'),
    50: user(),
    60: ev('assistant/message'),
  }
  assert.deepEqual(selectSurfaceRange(input(nodes, events, { retainTurns: 1 })), { start: 20, end: 40, startIdx: 1, endIdx: 3 })
  assert.equal(selectSurfaceRange(input(nodes, events, { retainTurns: 2 })), null)
})

test('backs away from an unbalanced end and start', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6]
  const events = {
    0: ev('system/message'),
    1: user(), 2: ev('assistant/message'),
    3: user(), 4: ev('assistant/message'),
    5: user(), 6: ev('assistant/message'),
  }
  const unbalanced = selectSurfaceRange(input(nodes, events, {
    retainTurns: 1,
    balancedAfter: seq => seq !== 4,
    balancedBefore: seq => seq !== 1,
  }))
  assert.equal(unbalanced?.start, 2)
  assert.equal(unbalanced?.end, 3)
})

test('returns no range when only the retained window remains', () => {
  const nodes = [0, 1, 2]
  const events = {
    0: ev('system/message'),
    1: user(),
    2: ev('assistant/message'),
  }
  assert.equal(selectSurfaceRange(input(nodes, events, { retainTurns: 2 })), null)
})


test('token fallback keeps a recent tail when a single turn is too large', () => {
  const nodes = [0, 1, 2, 3, 4]
  const events = {
    0: ev('system/message'),
    1: user(), 2: ev('assistant/message'),
    3: ev('tool/result'), 4: ev('assistant/message'),
  }
  const tokens = [10, 100, 100, 100, 100]
  assert.deepEqual(
    selectTokenSurfaceRange({
      nodes, tokens,
      eventAt: seq => events[seq],
      balancedBefore: () => true,
      balancedAfter: () => true,
      retainTokens: 200,
    }),
    { start: 1, end: 2, startIdx: 1, endIdx: 2 },
  )
  assert.equal(selectTokenSurfaceRange({
    nodes, tokens,
    eventAt: seq => events[seq],
    balancedBefore: () => true,
    balancedAfter: () => true,
    retainTokens: 10000,
  }), null)
})
