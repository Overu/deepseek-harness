/** Product-specific package rules must preserve the upstream policy for unrelated inputs. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { INSIGHT_PRESET_FILES, INSIGHT_PRODUCT_PACKAGES, INSIGHT_PRODUCT_ROLES, withInsightSafeExports } from './insight-package-policy.ts'
import { rescopeText } from './rescope-vendor.ts'

it.each(INSIGHT_PRESET_FILES)('keeps preset names and still rewrites package imports in %s', (file) => {
  const original = readFileSync(resolve(import.meta.dirname, '..', file), 'utf8')
  const unscoped = original.replace('@deepseek-ai/', '')
  expect(unscoped).not.toBe(original)
  expect(rescopeText(unscoped, file)).toEqual({ text: original, lines: 1 })
})

it('retains upstream exports and extends only reviewed imports', () => {
  const upstream = { '@deepseek-ai/dsh-llm': ['Other', 'ReasoningEffortId'], untouched: ['Original'] }
  const combined = withInsightSafeExports(upstream)
  expect(combined['@deepseek-ai/dsh-llm']).toEqual(['Other', 'ReasoningEffortId'])
  expect(combined['@deepseek-ai/dsh-attachment']).toEqual(['AttachmentId'])
  expect(combined.untouched).toEqual(['Original'])
  expect(upstream).not.toHaveProperty('@deepseek-ai/dsh-attachment')
})

it('classifies every private component outside the Desktop integration itself', () => {
  expect(Object.keys(INSIGHT_PRODUCT_ROLES).sort()).toEqual(
    Object.keys(INSIGHT_PRODUCT_PACKAGES).filter(name => name !== 'packages/insight/desktop-integration').sort(),
  )
})
