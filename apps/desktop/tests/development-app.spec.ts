/** Cold-start launcher preserves workspace paths without evaluating shell syntax. */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { developmentLauncher, prepareDevelopmentApp } from '../scripts/development-app.ts'

vi.mock('node:child_process', async (importOriginal) => {
  const child = await importOriginal<typeof import('node:child_process')>()
  return { ...child, execFileSync: vi.fn(child.execFileSync) }
})

it('signs the Insight Electron process with the development bundle identifier and seals the outer bundle last', () => {
  const root = mkdtempSync(join(tmpdir(), 'insight-dev-signing-'))
  const run = vi.mocked(execFileSync)
  onTestFinished(() => {
    run.mockReset()
    rmSync(root, { recursive: true, force: true })
  })
  const source = join(root, 'Electron.app')
  const bundle = join(root, 'Insight Dev.app')
  mkdirSync(join(source, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(source, 'Contents', 'Resources'))
  writeFileSync(join(source, 'Contents', 'Info.plist'), 'fixture')
  run.mockClear().mockImplementation((file) => {
    if (file === '/usr/bin/ditto') cpSync(source, bundle, { recursive: true })
    return Buffer.alloc(0)
  })
  prepareDevelopmentApp({
    electron: join(source, 'Contents', 'MacOS', 'Electron'), appRoot: root, directory: root,
    home: join(root, 'home'), userData: join(root, 'user'), mainPort: 9229, rendererPort: 9222, hostPort: 9230,
    openDevtools: '0', productName: 'Insight', productAppId: 'com.example.insight',
  })
  const id = run.mock.calls.find(([file, args]) => file === '/usr/bin/plutil' && args?.[1] === 'CFBundleIdentifier')?.[1]?.[3]
  expect(id).toMatch(/^"com\.example\.insight\.dev\.[a-f0-9]{12}"$/u)
  expect(run.mock.calls.filter(([file]) => file === '/usr/bin/codesign').slice(-2).map(([, args]) => args)).toEqual([
    ['--force', '--sign', '-', '--identifier', id?.slice(1, -1), join(bundle, 'Contents', 'MacOS', 'Electron')],
    ['--force', '--sign', '-', bundle],
  ])
})

it.skipIf(process.platform === 'win32')('passes literal workspace paths and cold-start settings to Electron', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-development-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const bundle = join(root, "Harness ' $(false).app")
  const binary = join(bundle, 'Contents', 'MacOS', 'Electron')
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$DSH_HOME" "$DSH_DESKTOP_DEV_APP" "$DSH_DESKTOP_OPEN_DEVTOOLS" "$@"\n', { mode: 0o755 })
  const launcher = join(root, 'launcher')
  const home = join(root, "home ' $(false)")
  writeFileSync(launcher, developmentLauncher({ electron: binary, appRoot: root, directory: root,
    home, userData: join(root, 'browser data'), mainPort: 9229, rendererPort: 9222, hostPort: 9230, openDevtools: '0' }, bundle))
  const result = execFileSync('/bin/sh', [launcher, '--test-launch-argument'], { encoding: 'utf8' })
  expect(result.trimEnd().split('\n')).toEqual([home, '1', '0', '--inspect=127.0.0.1:9229',
    '--remote-debugging-port=9222', `--user-data-dir=${join(root, 'browser data')}`, root, '--test-launch-argument'])
})

it.skipIf(process.platform === 'win32')('preserves Insight selection and isolated user data on a cold launch', () => {
  const root = mkdtempSync(join(tmpdir(), 'insight-development-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const bundle = join(root, 'Insight Dev.app')
  const binary = join(bundle, 'Contents', 'MacOS', 'Electron')
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$DSH_DESKTOP_PRODUCT" "$INSIGHT_DESKTOP_VERSION" "$DSH_DESKTOP_USER_DATA_DIR"\n', { mode: 0o755 })
  const launcher = join(root, 'launcher')
  const userData = join(root, 'isolated user data')
  writeFileSync(launcher, developmentLauncher({ electron: binary, appRoot: root, directory: root,
    home: join(root, 'home'), userData, mainPort: 9229, rendererPort: 9222, hostPort: 9230,
    openDevtools: '0', insightProductVersion: '1.0.9-p2.0' }, bundle))
  const result = execFileSync('/bin/sh', [launcher], { encoding: 'utf8' })
  expect(result.trimEnd().split('\n')).toEqual(['insight', '1.0.9-p2.0', userData])
})
