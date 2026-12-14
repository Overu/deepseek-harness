import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { installAdvisor } from '../src/host/advisor/index.js'

test('Advisor starts with the injected LLM service and releases its reviewer on unload', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'memory-advisor-startup-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('llm', {})
  for (let attempt = 0; attempt < 2; attempt++) {
    let control
    const fiber = await ctx.plugin({
      name: 'advisor-startup-fixture',
      inject: ['llm'],
      apply(owner) {
        owner.effect(() => {
          const installation = installAdvisor(owner, { advisorEnabled: false }, {
            dataDir, logger: { debug() {}, warn() {} },
          })
          control = installation.ctrl
          return installation.dispose
        }, 'advisor startup fixture')
      },
    })
    assert.ok(control)
    assert.equal(control.configSnapshot().advisorEnabled, false)
    assert.equal(control.status('unopened-session').runtimeStatus, 'disabled')
    await fiber.dispose()
  }
})
