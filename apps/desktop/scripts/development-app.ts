/** macOS development bundle that loads the current workspace through Electron. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Workspace and runtime settings captured for Launch Services cold starts. */
export interface DevelopmentAppOptions {
  readonly electron: string
  readonly appRoot: string
  readonly directory: string
  readonly home: string
  readonly userData: string
  readonly mainPort: number
  readonly rendererPort: number
  readonly hostPort: number
  readonly openDevtools: string
  /** Display identity for a product-specific disposable application. */
  readonly productName?: string
  /** Product application identifier, before its development-only suffix. */
  readonly productAppId?: string
  /** Optional macOS product icon copied into the disposable bundle. */
  readonly macIcon?: string
  /** Explicit Insight selection preserved by Finder and account relaunches. */
  readonly insightProductVersion?: string
}

function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'` }

/**
 * Prepare and register a disposable .app without changing the installed Electron package.
 * @param options - Current workspace, Electron binary, and private development locations.
 * @returns executable used by the supported desktop development launcher.
 */
export function prepareDevelopmentApp(options: DevelopmentAppOptions): string {
  const source = dirname(dirname(dirname(options.electron)))
  const productName = options.productName ?? 'Harness'
  const bundle = join(options.directory, `${productName} Dev.app`)
  const executable = join(bundle, 'Contents', 'MacOS', 'HarnessDev')
  const stamp = join(bundle, 'Contents', 'Resources', 'dsh-development.json')
  const launcher = developmentLauncher(options, bundle)
  const suffix = createHash('sha256').update(options.appRoot).digest('hex').slice(0, 12)
  const bundleId = `${options.productAppId ?? 'com.deepseek.harness'}.dev.${suffix}`
  const electronId = options.productAppId === undefined ? undefined : bundleId
  const identity = JSON.stringify({ ...options, launcher, electronId, plist: readFileSync(join(source, 'Contents', 'Info.plist'), 'utf8') })
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== identity) {
    rmSync(bundle, { recursive: true, force: true })
    execFileSync('/usr/bin/ditto', [source, bundle])
    const plist = join(bundle, 'Contents', 'Info.plist')
    const values = {
      CFBundleIdentifier: bundleId,
      CFBundleName: `${productName} Dev`,
      CFBundleDisplayName: `${productName} Dev`,
      CFBundleExecutable: 'HarnessDev',
      CFBundleURLTypes: [{ CFBundleURLName: options.productName ?? 'DeepSeek Harness', CFBundleURLSchemes: ['dsh'], CFBundleTypeRole: 'Viewer' }],
      ...(options.macIcon === undefined ? {} : { CFBundleIconFile: 'icon.icns' }),
    }
    if (options.macIcon !== undefined) copyFileSync(options.macIcon, join(bundle, 'Contents', 'Resources', 'icon.icns'))
    for (const [key, value] of Object.entries(values)) {
      execFileSync('/usr/bin/plutil', ['-replace', key, '-json', JSON.stringify(value), plist])
    }
    writeFileSync(executable, launcher, { mode: 0o755 })
    writeFileSync(stamp, identity, { mode: 0o600 })
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' })
    if (electronId !== undefined) {
      // macOS checks the running Electron binary's identifier against the bundle containing the HarnessDev launcher.
      const binary = join(bundle, 'Contents', 'MacOS', 'Electron')
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', electronId, binary], { stdio: 'pipe' })
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle], { stdio: 'pipe' })
    }
  }
  execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', bundle])
  return executable
}

/**
 * Create the development executable used by both the CLI and Launch Services.
 * @param options - Persisted development locations and debugging settings.
 * @param bundle - Generated application bundle.
 * @returns shell program with literal arguments and environment values.
 */
export function developmentLauncher(options: DevelopmentAppOptions, bundle: string): string {
  const environment = {
    DSH_HOME: options.home,
    DSH_DESKTOP_USER_DATA_DIR: options.userData,
    ...(options.insightProductVersion === undefined ? {} : {
      DSH_DESKTOP_PRODUCT: 'insight', INSIGHT_DESKTOP_VERSION: options.insightProductVersion,
    }),
    DSH_DESKTOP_DEV_APP: '1',
    DSH_DESKTOP_HOST_INSPECT_PORT: String(options.hostPort),
    DSH_DESKTOP_OPEN_DEVTOOLS: options.openDevtools,
    ELECTRON_ENABLE_LOGGING: '1',
  }
  const args = [
    join(bundle, 'Contents', 'MacOS', 'Electron'),
    `--inspect=127.0.0.1:${String(options.mainPort)}`,
    `--remote-debugging-port=${String(options.rendererPort)}`,
    `--user-data-dir=${options.userData}`,
    options.appRoot,
  ]
  return [
    '#!/bin/sh',
    ...Object.entries(environment).map(([key, value]) => `export ${key}=${quote(value)}`),
    `cd ${quote(options.appRoot)}`,
    `exec ${args.map(quote).join(' ')} "$@"`,
    '',
  ].join('\n')
}
