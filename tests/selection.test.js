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

test('goal and schedule messages that wake a turn count as real turns', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6]
  const events = {
    0: ev('system/message'),
    1: user('goal'), 2: ev('assistant/message'),
    3: user('goal'), 4: ev('assistant/message'),
    5: user('schedule'), 6: ev('assistant/message'),
  }
  for (const seq of [1, 3, 5]) events[seq].data.id = `wake-${seq}`
  const wakingIds = new Set(['wake-1', 'wake-3', 'wake-5'])
  assert.deepEqual(
    selectSurfaceRange(input(nodes, events, { wakingIds })),
    { start: 1, end: 2, startIdx: 1, endIdx: 2 },
  )
  assert.deepEqual(
    selectSurfaceRange(input(nodes, events)),
    { start: 1, end: 2, startIdx: 1, endIdx: 2 },
  )
})

test('one human turn plus goal turns keeps the last two real turns', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  const events = {
    0: ev('system/message'),
    1: user(), 2: ev('assistant/message'),
    3: user('goal'), 4: ev('assistant/message'),
    5: user('goal'), 6: ev('assistant/message'),
    7: user('goal'), 8: ev('assistant/message'),
    9: ev('assistant/message'),
  }
  for (const seq of [3, 5, 7]) events[seq].data.id = `goal-${seq}`
  events[1].data.id = 'legacy-user'
  const inboxClaims = new Map(['goal-3', 'goal-5', 'goal-7'].map(id => [id, 'next-turn']))
  assert.deepEqual(
    selectSurfaceRange(input(nodes, events, { inboxClaims })),
    { start: 1, end: 4, startIdx: 1, endIdx: 4 },
  )
})

test('a schedule notice that did not wake a turn does not consume retention', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  const events = {
    0: ev('system/message'),
    1: user(), 2: ev('assistant/message'),
    3: user(), 4: ev('assistant/message'),
    5: user('schedule'), 6: ev('assistant/message'),
    7: user(), 8: ev('assistant/message'),
    9: ev('assistant/message'),
  }
  events[1].data.id = 'u1'
  events[3].data.id = 'u2'
  events[5].data.id = 'notice'
  events[7].data.id = 'u3'
  const inboxClaims = new Map([['u1', 'next-turn'], ['u2', 'next-turn'], ['notice', 'next-step'], ['u3', 'next-turn']])
  assert.deepEqual(
    selectSurfaceRange(input(nodes, events, { wakingIds: new Set(['u1', 'u2', 'u3']) })),
    { start: 1, end: 2, startIdx: 1, endIdx: 2 },
  )
  assert.deepEqual(
    selectSurfaceRange(input(nodes, events, { inboxClaims })),
    { start: 1, end: 2, startIdx: 1, endIdx: 2 },
  )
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
