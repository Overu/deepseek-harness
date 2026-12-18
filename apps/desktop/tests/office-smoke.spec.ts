/** The private Host reports where a spreadsheet operation stopped without exposing native diagnostics. */
import { channel, tracingChannel } from 'node:diagnostics_channel'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { officeProbe } from './fixtures/office-smoke.mjs'

const spawn = tracingChannel('child_process.spawn').start

function helper(format = 'xlsx') {
  const child = Object.assign(new EventEmitter(), {
    spawnfile: '/engine/bin/dsoffice', spawnargs: ['dsoffice', '--input-format', format],
    stderr: new EventEmitter(), exitCode: null, signalCode: 'SIGKILL',
  })
  spawn.publish({ process: child })
  child.emit('spawn')
  return child
}

afterEach(() => { vi.restoreAllMocks() })

it('reports native load progress and propagates the original timeout without repeating the operation', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const failure = Object.assign(new Error('conversion'), { code: 'timeout' })
  const children: ReturnType<typeof helper>[] = []
  const invoke = vi.fn(async () => {
    const unrelated = helper('docx')
    expect(unrelated.stderr.listenerCount('data')).toBe(0)
    const child = helper()
    children.push(child)
    child.stderr.emit('data', 'officeLoad be')
    child.stderr.emit('data', 'gin\nofficeLoad {"payload":"private"}\nofficeLoad re')
    child.stderr.emit('data', 'ady\n')
    throw failure
  })
  await expect(officeProbe('xlsx', true)('recalculate', invoke)).rejects.toBe(failure)
  expect(invoke).toHaveBeenCalledOnce()
  expect(log).toHaveBeenCalledOnce()
  const line = String(log.mock.calls[0]![0])
  expect(line).not.toContain('private')
  const result: unknown = JSON.parse(line.slice(line.indexOf('{')))
  expect(result).toMatchObject({
    extension: 'xlsx', operation: 'recalculate', success: false,
    exitCode: null, signal: 'SIGKILL',
  })
  for (const key of ['elapsedMs', 'spawnMs', 'loadStartMs', 'loadReadyMs']) expect(result).toHaveProperty(key, expect.any(Number))
  expect(children[0]!.stderr.listenerCount('data')).toBe(0)
  expect(helper().stderr.listenerCount('data')).toBe(0)
})

it('distinguishes a stall before launch from a stall during load', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const probe = officeProbe('xlsx', true)
  const failure = new Error('deadline')
  await expect(probe('images', async () => { throw failure })).rejects.toBe(failure)
  await expect(probe('convertTo', async () => {
    helper().stderr.emit('data', 'officeLoad begin\n')
    throw failure
  })).rejects.toBe(failure)
  expect(log.mock.calls[0]![0]).not.toContain('spawnMs')
  expect(log.mock.calls[1]![0]).toContain('loadStartMs')
  expect(log.mock.calls[1]![0]).not.toContain('loadReadyMs')
})

it('accounts for font indexing and worker exit independently of native startup', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const fonts = Object.assign(new EventEmitter(), { threadName: 'libreoffice-font-metadata' })
  const conversion = Object.assign(new EventEmitter(), { threadName: 'libreoffice-conversion' })
  const workers = channel('worker_threads')
  const failure = new Error('conversion')
  await expect(officeProbe('docx', true)('pdf', async () => {
    workers.publish({ worker: fonts })
    fonts.emit('exit', 0)
    workers.publish({ worker: conversion })
    throw failure
  })).rejects.toBe(failure)
  const line = String(log.mock.calls[0]![0])
  expect(line).toContain('fontsStartMs')
  expect(line).toContain('fontsEndMs')
  expect(line).toContain('conversionStartMs')
  expect(line).not.toContain('conversionEndMs')
  expect(conversion.listenerCount('exit')).toBe(0)
  workers.publish({ worker: fonts })
  expect(fonts.listenerCount('exit')).toBe(0)
})

it('keeps the result and leaves helpers alone when tracing is disabled', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const result = Buffer.from('fixture')
  await expect(officeProbe('xlsx', false)('pdf', async () => {
    expect(helper().stderr.listenerCount('data')).toBe(0)
    return result
  })).resolves.toBe(result)
  expect(log.mock.calls[0]![0]).toContain('"success":true')
  expect(log.mock.calls[0]![0]).not.toContain('spawnMs')
})
