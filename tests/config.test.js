import assert from 'node:assert/strict'
import test from 'node:test'
import { compactionThreshold, resolveConfig } from '../src/engine.js'

test('config defaults keep two turns and a bounded token fallback', () => {
  const config = resolveConfig({})
  assert.equal(config.thresholdRatio, 0.8)
  assert.equal(config.retainTurns, 2)
  assert.equal(config.fallbackRetainTokens, 8192)
  assert.equal(config.maxTokens, 65536)
  assert.equal(config.auto, true)
})

test('the trigger leaves room for the routed reply and resumes at the ratio', () => {
  assert.equal(compactionThreshold({ contextWindow: 1000, ratio: 0.8, reserved: 100 }), 800)
  assert.equal(compactionThreshold({ contextWindow: 1000, ratio: 0.8, reserved: 300 }), 700)
  assert.throws(() => compactionThreshold({ contextWindow: 100, ratio: 0.8, reserved: 100 }), /no room/)
})

test('invalid configuration fails at construction', () => {
  assert.throws(() => resolveConfig({ thresholdRatio: 0 }), /thresholdRatio/)
  assert.throws(() => resolveConfig({ retainTurns: -1 }), /retainTurns/)
  assert.throws(() => resolveConfig({ summarizationProvider: 'test' }), /both summarizationProvider and summarizationModel/)
  assert.throws(() => resolveConfig({ fallbackRetainTokens: 0 }), /fallbackRetainTokens/)
})
