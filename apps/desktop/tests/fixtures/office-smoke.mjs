/** Collect timings from the private smoke Host without forwarding document or engine diagnostics. */
import { channel, tracingChannel } from 'node:diagnostics_channel'
import { basename } from 'node:path'

const BEGIN = 'officeLoad begin\n'
const READY = 'officeLoad ready\n'

/**
 * Time one Office check. Kit starts a fresh dsoffice for each native operation and joins it before settling.
 * @param {string} extension Smoke document extension.
 * @param {boolean} traceOffice Whether this Host enables Kit load diagnostics for macOS x64.
 * @returns A runner that preserves operation results and errors.
 */
export function officeProbe(extension, traceOffice) {
  const workers = channel('worker_threads')
  const spawn = tracingChannel('child_process.spawn').start
  return async function run(operation, invoke) {
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    const timing = {}
    const active = new Map()
    const observeWorker = ({ worker }) => {
      let name
      if (worker.threadName === 'libreoffice-font-metadata') name = 'fonts'
      else if (worker.threadName === 'libreoffice-conversion') name = 'conversion'
      else return
      timing[name + 'StartMs'] = elapsed()
      const finish = () => {
        timing[name + 'EndMs'] = elapsed()
        active.delete(worker)
      }
      active.set(worker, finish)
      worker.once('exit', finish)
    }
    let helper
    let tail = ''
    // Kit may split a marker across pipe reads. Never forward callback payloads or file paths.
    const load = chunk => {
      const text = tail + chunk
      if (text.includes(BEGIN)) timing.loadStartMs ??= elapsed()
      if (text.includes(READY)) timing.loadReadyMs ??= elapsed()
      tail = text.slice(1 - Math.max(BEGIN.length, READY.length))
    }
    const attach = () => {
      timing.spawnMs = elapsed()
      helper.stderr?.on('data', load)
    }
    const observe = ({ process: child }) => {
      if (helper || basename(child.spawnfile) !== 'dsoffice') return
      const format = child.spawnargs.indexOf('--input-format')
      if (format < 0 || child.spawnargs[format + 1] !== extension) return
      helper = child
      child.once('spawn', attach)
    }
    if (traceOffice) {
      workers.subscribe(observeWorker)
      spawn.subscribe(observe)
    }
    let success = false
    try {
      const result = await invoke()
      success = true
      return result
    } finally {
      if (traceOffice) {
        workers.unsubscribe(observeWorker)
        spawn.unsubscribe(observe)
        for (const [worker, finish] of active) worker.off('exit', finish)
      }
      helper?.off('spawn', attach)
      helper?.stderr?.off('data', load)
      if (helper) {
        timing.exitCode = helper.exitCode
        timing.signal = helper.signalCode
      }
      console.log('desktop runtime: Office ' + JSON.stringify({ extension, operation, success, elapsedMs: elapsed(), ...timing }))
    }
  }
}
