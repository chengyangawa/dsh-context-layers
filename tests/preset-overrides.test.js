import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const patch = fs.readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

test('the bundle patch replaces compaction inside every shipped preset', () => {
  const sections = patch.split(/\n(?=- id: preset-)/).slice(1)
  assert.equal(sections.length, 5)
  assert.match(patch, /dsh-web-app 0\.3\.0-rc\.5/)
  assert.doesNotMatch(patch, /dsh-tool-(executor|office)/)
  assert.match(patch, /dsh-tool-registry-ptc/)
  assert.match(patch, /dsh-tool-document/)
  for (const [index, id] of ['standard', 'chat', 'ptc', 'minimal', 'cordis'].entries()) {
    const section = sections[index]
    assert.match(section, new RegExp(`^- id: preset-${id}$`, 'm'))
    assert.match(section, /^\s*id: .+$/m)
    assert.match(section, /^\s*- id: compaction$/m)
    assert.match(section, /^\s*- id: context-layers$/m)
    assert.match(section, /^\s*name: dsh-context-layers\/engine$/m)
    assert.match(section, /^\s*- id: command-compact\n\s+name: dsh-context-layers\/command-compact$/m)
    assert.doesNotMatch(section, /compaction-basic/)
  }
})

test('the Host runs shared policy but never mounts a second root engine by default', () => {
  assert.match(patch, /- insert:\n\s+- id: context-layers-policy\n\s+name: dsh-context-layers\n\s+- id: context-layers\n\s+name: dsh-context-layers\/engine\n\s+disabled: true/)
  assert.doesNotMatch(patch, /@deepseek-ai\/dsh-compaction-basic/)
})
