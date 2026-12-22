import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { readArchive } from '../src/viewer/archive.ts'

const log = JSON.stringify({ type: 'session', version: 4, id: 'test' }) + '\n'
  + JSON.stringify({ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }) + '\n'
const signal = () => new AbortController().signal

describe('session ZIP reader', () => {
  it('reads the root, descendants, and images', async () => {
    const result = await readArchive(zipSync({
      'session.v4.jsonl': strToU8(log),
      'subagents/child/session.v4.jsonl': strToU8(log.replace('"test"', '"child"')),
      'media/id.png': new Uint8Array([1, 2, 3]),
    }), signal())
    expect(result.header.id).toBe('test')
    expect(result.events).toHaveLength(1)
    expect(result.subagents.get('child')?.events).toHaveLength(1)
    expect(result.images.get('id')?.size).toBe(3)
  })

  it('rejects traversal, unsupported logs, and damaged content', async () => {
    await expect(readArchive(zipSync({ '../session.v4.jsonl': strToU8(log) }), signal())).rejects.toThrow()
    await expect(readArchive(zipSync({ 'session.v4.jsonl': strToU8(log.replace('"version":4', '"version":3')) }), signal())).rejects.toThrow()
    const damaged = zipSync({ 'session.v4.jsonl': strToU8(log) }, { level: 0 })
    damaged[50] = 0
    await expect(readArchive(damaged, signal())).rejects.toThrow()
  })

  it.each([1, 128 * 1024 * 1024 + 1])('rejects a false or oversized uncompressed size of %i', async (size) => {
    const archive = zipSync({ 'session.v4.jsonl': strToU8(log) })
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    const central = view.getUint32(archive.length - 6, true)
    view.setUint32(central + 24, size, true)
    await expect(readArchive(archive, signal())).rejects.toThrow()
  })

  it('stops on sequence gaps and cancelled selections', async () => {
    const archive = zipSync({ 'session.v4.jsonl': strToU8(log.replace('"seq":0', '"seq":1')) })
    await expect(readArchive(archive, signal())).rejects.toThrow()
    await expect(readArchive(archive, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  })
})
