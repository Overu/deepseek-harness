import { expect, it, vi } from 'vitest'
import { ParameterQueue } from '../src/collaboration/parameterQueue'
import type { NativeParameterEdit } from '../src/collaboration/nativeParameters'

it('keeps the latest prompt and the order of changes during a pending receipt', async () => {
  const writes: NativeParameterEdit[][] = []
  const finish = vi.fn()
  let acknowledge!: () => void
  const queue = new ParameterQueue('a', () => {}, async (edits) => {
    writes.push(edits)
    if (writes.length === 1) await new Promise<void>((resolve) => { acknowledge = resolve })
  }, finish)
  queue.change('a', { prompt: 'first' })
  queue.change('a', { prompt: 'second' })
  const receipt = queue.flush()
  await Promise.resolve()
  expect(writes).toEqual([[{ prompt: 'second' }]])
  queue.change('a', { title: 'title' })
  queue.change('a', { prompt: '' })
  expect(queue.flush()).toBe(receipt)
  acknowledge()
  await receipt
  expect(writes[1]).toEqual([{ title: 'title' }, { prompt: '' }])
  expect(finish).toHaveBeenCalledExactlyOnceWith()
})

it('combines long lyrics input without losing another slider value', async () => {
  const write = vi.fn().mockResolvedValue(undefined)
  const queue = new ParameterQueue('a', () => {}, write, vi.fn())
  queue.change('a', { key: 'seniorParams', value: { speed: 2 } })
  for (let i = 0; i <= 550; i++) queue.change('a', { key: 'seniorParams', value: { lyrics: String(i) } })
  for (const value of [3, 5, 3]) queue.change('a', { key: 'duration', value })
  await queue.flush()
  expect(write).toHaveBeenCalledWith([{ key: 'seniorParams', value: { speed: 2, lyrics: '550' } }, { key: 'duration', value: 3 }])
})

it('stops before writing to a replaced selection and reports failed flushes', async () => {
  let locked = true
  const finish = vi.fn()
  const write = vi.fn()
  const queue = new ParameterQueue('a', () => { if (!locked) throw new Error('lost') }, write, finish)
  expect(() => queue.change('b', { prompt: 'wrong node' })).toThrow()
  queue.change('a', { prompt: 'stale' })
  locked = false
  await expect(queue.flush()).rejects.toThrow('lost')
  expect(finish).toHaveBeenCalledWith(expect.any(Error))
  expect(write).not.toHaveBeenCalled()
})
