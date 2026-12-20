import assert from 'node:assert/strict'
import test from 'node:test'
import { compactionThreshold, resolveConfig } from '../src/engine.js'

test('config defaults keep two turns and a bounded token fallback', () => {
  const config = resolveConfig({})
  assert.equal(config.thresholdRatio, 0.8)
  assert.equal(config.retainTurns, 2)
  assert.equal(config.fallbackRetainTokens, 8192)
  assert.equal(config.maxTokens, 65536)
  assert.equal(config.headroomTokens, 65536)
  assert.equal(config.auto, true)
  assert.equal(config.background, true)
  assert.equal(config.backgroundIdleDelayMs, 30_000)
  assert.equal(config.backgroundMinIntervalMs, 300_000)
  assert.equal(config.backgroundIncludeSubagents, false)
})

test('the trigger leaves room for the routed reply and resumes at the ratio', () => {
  assert.equal(compactionThreshold({ contextWindow: 1000, ratio: 0.8, reserved: 100 }), 800)
  assert.equal(compactionThreshold({ contextWindow: 1000, ratio: 0.8, reserved: 300 }), 700)
  assert.throws(() => compactionThreshold({ contextWindow: 100, ratio: 0.8, reserved: 100 }), /no room/)
})

test('the pressure threshold includes the built-in compaction headroom', () => {
  assert.equal(
    compactionThreshold({ contextWindow: 131_072, ratio: 0.8, reserved: 8_192, headroom: 65_536 }),
    57_344,
  )
  assert.equal(
    compactionThreshold({ contextWindow: 1_048_576, ratio: 0.8, reserved: 8_192, headroom: 65_536 }),
    838_860,
  )
  assert.throws(
    () => compactionThreshold({ contextWindow: 32_768, ratio: 0.8, reserved: 4_096, headroom: 65_536 }),
    /no pressure budget/,
  )
})

test('invalid configuration fails at construction', () => {
  assert.throws(() => resolveConfig({ thresholdRatio: 0 }), /thresholdRatio/)
  assert.throws(() => resolveConfig({ retainTurns: -1 }), /retainTurns/)
  assert.throws(() => resolveConfig({ summarizationProvider: 'test' }), /both summarizationProvider and summarizationModel/)
  assert.throws(() => resolveConfig({ fallbackRetainTokens: 0 }), /fallbackRetainTokens/)
  assert.throws(() => resolveConfig({ background: 'yes' }), /background must be a boolean/)
  assert.throws(() => resolveConfig({ backgroundIdleDelayMs: -1 }), /backgroundIdleDelayMs/)
  assert.throws(() => resolveConfig({ backgroundMinIntervalMs: 1.5 }), /backgroundMinIntervalMs/)
  assert.throws(() => resolveConfig({ backgroundIncludeSubagents: 1 }), /backgroundIncludeSubagents/)
  assert.throws(() => resolveConfig({ headroomTokens: -1 }), /headroomTokens/)
})
