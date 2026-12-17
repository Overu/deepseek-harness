import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import yaml from 'js-yaml'
import { expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const workflow = yaml.load(await readFile(resolve(root, '.github/workflows/insight-package.yml'), 'utf8')) as {
  name: string
  permissions: { contents: string }
  on: { workflow_dispatch: { inputs: {
    target: { options: string[] }
    create_release: { type: string; default: boolean; required: boolean }
  } } }
  jobs: Record<'validate-input' | 'aggregate-checks' | 'cua-helper' | 'arm64' | 'x64' | 'windows' | 'finalize-release', {
    if?: string
    environment?: string
    needs: string | string[]
    'runs-on': string
    env?: Record<string, string>
    outputs?: Record<string, string>
    permissions?: { contents?: string }
    steps: Array<{
      id?: string
      if?: string
      name?: string
      uses?: string
      run?: string
      env?: Record<string, string>
      with?: Record<string, string>
    }>
  }>
}

it('validates branch and version before any platform package or Release job', () => {
  const validation = workflow.jobs['validate-input']
  expect(validation.if).toBeUndefined()
  expect(validation.steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.ref).toBe('${{ github.sha }}')
  const source = validation.steps.find(step => step.name === 'Validate the package source')
  expect(source?.env).toEqual({ INSIGHT_DESKTOP_VERSION: '${{ inputs.version }}' })
  expect(source?.run).toBe('node scripts/insight-release/package-source.ts')
  for (const name of ['aggregate-checks', 'cua-helper', 'arm64', 'x64', 'windows', 'finalize-release'] as const) {
    const job = workflow.jobs[name]
    expect(job.needs).toContain('validate-input')
    expect(job.if ?? '').not.toContain('refs/heads/insight')
    expect(job.steps.some(step => step.run?.includes('refs/heads/insight'))).toBe(false)
  }
  expect(workflow.jobs['finalize-release'].if).toContain("needs.validate-input.result == 'success'")
  for (const name of ['cua-helper', 'arm64', 'x64', 'windows', 'finalize-release'] as const) {
    expect(workflow.jobs[name].steps.some(step => step.run?.includes('git rev-parse HEAD'))).toBe(true)
  }
})

it('passes optional analytics settings only to Insight installer commands', () => {
  const settings = {
    DSH_INSIGHT_ANALYTICS_OTLP_URL: '${{ vars.DSH_INSIGHT_ANALYTICS_OTLP_URL }}',
    DSH_INSIGHT_ANALYTICS_AUTHORIZATION: '${{ secrets.DSH_INSIGHT_ANALYTICS_AUTHORIZATION }}',
  }
  for (const [name, job] of Object.entries(workflow.jobs)) {
    const buildsInstaller = ['arm64', 'x64', 'windows'].includes(name)
    if (buildsInstaller) expect(job.environment).toBe('desktop-release')
    expect(JSON.stringify(job.env ?? {})).not.toContain('DSH_INSIGHT_ANALYTICS_')
    const consumers = job.steps.filter(step => JSON.stringify(step).includes('DSH_INSIGHT_ANALYTICS_'))
    expect(consumers).toHaveLength(buildsInstaller ? 1 : 0)
    if (buildsInstaller) {
      expect(consumers[0]?.run).toContain('pnpm run package:desktop:')
      expect(consumers[0]?.env).toEqual(settings)
    }
  }
})

it('keeps verified platform artifacts when Release creation is disabled', () => {
  expect(workflow.permissions).toEqual({ contents: 'read' })
  expect(workflow.on.workflow_dispatch.inputs.create_release).toMatchObject({
    type: 'boolean', default: true, required: true,
  })
  expect(workflow.jobs['finalize-release'].if).toMatch(/^inputs\.create_release && always\(\) && /u)
  expect(workflow.jobs['finalize-release'].permissions).toEqual({ contents: 'write' })
  expect(workflow.jobs['finalize-release'].steps.filter(step => step.env?.INSIGHT_RELEASE_MODE === 'finalize')).toHaveLength(1)
  for (const target of ['arm64', 'x64', 'windows'] as const) {
    const job = workflow.jobs[target]
    expect(job.if).not.toContain('create_release')
    expect(job.permissions?.contents).not.toBe('write')
    expect(job.steps.some(step => step.env?.INSIGHT_RELEASE_MODE === 'finalize')).toBe(false)
    expect(job.steps.find(step => step.id === 'collected')).toBeDefined()
    expect(job.steps.some(step => step.uses?.startsWith('actions/upload-artifact@'))).toBe(true)
  }
})

it('checks the same source once without delaying independent platform builds', () => {
  const checks = workflow.jobs['aggregate-checks']
  expect(checks.needs).toBe('validate-input')
  expect(checks['runs-on']).toBe('ubuntu-24.04')
  expect(checks.steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.ref).toBe('${{ github.sha }}')
  expect(checks.steps.filter(step => step.run === 'pnpm run typecheck')).toHaveLength(1)
  for (const target of ['cua-helper', 'windows'] as const) expect(workflow.jobs[target].needs).toBe('validate-input')
  expect(workflow.jobs['finalize-release'].needs).toContain('aggregate-checks')
  expect(workflow.jobs['finalize-release'].if).toContain("needs.aggregate-checks.result == 'success'")
})

it('retains phase summaries separately from installer artifacts after packaging failures', () => {
  for (const target of ['arm64', 'x64', 'windows'] as const) {
    const steps = workflow.jobs[target].steps
    const metrics = steps.find(step => step.id === 'metrics')
    expect(metrics?.if).toBe("always() && steps.dependencies.outcome == 'success'")
    expect(metrics?.run).toContain('scripts/insight-release/collect-packaging-metrics.ts')
    const upload = steps.find(step => step.name === 'Upload packaging metrics')
    expect(upload?.if).toBe("always() && steps.metrics.outcome == 'success'")
    expect(upload?.with?.path).toBe('${{ runner.temp }}/insight-packaging-metrics/*')
  }
})

it('samples macOS memory around packaging and preserves its exit status', () => {
  for (const target of ['arm64', 'x64'] as const) {
    const build = workflow.jobs[target].steps.find(step => step.name === 'Build signed Insight installers')!.run!
    const before = build.indexOf('vm_stat > "$metrics/memory-before.txt"')
    const command = build.indexOf('/usr/bin/time -l -o "$metrics/package-resources.txt"')
    const after = build.indexOf('vm_stat > "$metrics/memory-after.txt"')
    const exit = build.indexOf('exit "$package_status"')
    expect(before).toBeGreaterThanOrEqual(0)
    expect(command).toBeGreaterThan(before)
    expect(after).toBeGreaterThan(command)
    expect(exit).toBeGreaterThan(after)
    expect(build.match(/\|\| package_status=\$\?/gu)).toHaveLength(2)
    expect(workflow.jobs[target].steps.find(step => step.id === 'metrics')?.run).not.toContain('vm_stat')
  }
})

it('uses the isolated runtime when creating an Insight GitHub Release', () => {
  expect(workflow.name).toBe('Package Insight desktop')
  expect(workflow.on.workflow_dispatch.inputs.target.options).toEqual(['all', 'arm64', 'x64', 'windows'])
  const steps = workflow.jobs['finalize-release'].steps
  expect(steps.some(step => step.uses?.startsWith('pnpm/action-setup@'))).toBe(false)
  expect(steps.some(step => step.run === 'pnpm install --frozen-lockfile')).toBe(false)
  expect(steps.find(step => step.uses?.startsWith('actions/setup-node@'))?.with).toMatchObject({
    'cache': 'npm',
    'cache-dependency-path': 'scripts/insight-release/runtime/package-lock.json',
  })
  expect(steps.find(step => step.name === 'Install isolated release runtime')?.run)
    .toBe('npm ci --prefix scripts/insight-release/runtime --ignore-scripts --no-audit --no-fund')
  expect(steps.find(step => step.name === 'Prepare immutable Release helper')?.run)
    .toBe('node scripts/insight-release/runtime/prepare-github-release-runtime.mjs')
  for (const name of ['Write package-run buildRunRecord', 'Finalize immutable GitHub Release']) {
    expect(steps.find(step => step.name === name)?.run)
      .toBe('node --import "${{ steps.runtime.outputs.loader }}" "${{ steps.runtime.outputs.entry }}"')
  }
})
it('passes every configured platform artifact directory to the collector', () => {
  for (const [jobName, target] of [['arm64', 'darwin-arm64'], ['x64', 'darwin-x64'], ['windows', 'win32-x64']] as const) {
    const steps = workflow.jobs[jobName].steps
    expect(steps.find(step => step.id === 'configuration')).toBeDefined()
    expect(steps.find(step => step.id === 'collected')?.env).toMatchObject({
      INSIGHT_RELEASE_TARGET: target,
      INSIGHT_ARTIFACT_DIRECTORY: '${{ steps.configuration.outputs.artifact_directory }}',
    })
  }
  expect(workflow.jobs.windows.steps.find(step => step.id === 'configuration')?.run)
    .toContain('artifact_directory=$artifacts')
})

it('builds both notarized helpers once and binds each macOS installer to the same artifact and build key', () => {
  const helper = workflow.jobs['cua-helper']
  expect(helper.if).toBe("inputs.target != 'windows'")
  expect(helper['runs-on']).toBe('macos-26')
  expect(helper.env?.DEVELOPER_DIR).toBe('/Applications/Xcode_26.6.app/Contents/Developer')
  expect(workflow.jobs.arm64['runs-on']).toBe('macos-26')
  expect(workflow.jobs.arm64.env?.DEVELOPER_DIR).toBe('/Applications/Xcode_26.3.app/Contents/Developer')
  expect(helper.steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.ref).toBe('${{ github.sha }}')
  expect(helper.steps.find(step => step.id === 'inputs')?.run).toBe('node scripts/cua-helper/build-inputs.ts')
  const build = helper.steps.find(step => step.run?.includes('scripts/cua-helper/package.ts --out dist/cua-helper'))
  expect(build?.env?.CUA_EXPECTED_BUILD_KEY).toBe('${{ steps.inputs.outputs.build-key }}')
  expect(helper.steps.find(step => step.id === 'upload')?.with?.path).toBe('dist/cua-helper/cua-helper.tgz')
  expect(helper.outputs).toEqual({
    'artifact-id': '${{ steps.upload.outputs.artifact-id }}',
    'build-key': '${{ steps.inputs.outputs.build-key }}',
  })
  expect(helper.steps.find(step => step.env?.INSIGHT_MACOS_CONFIGURATION_ACTION === 'cleanup')?.if)
    .toBe("always() && steps.configuration.outcome == 'success'")
  for (const target of ['arm64', 'x64'] as const) {
    const job = workflow.jobs[target]
    expect(job.needs).toContain('cua-helper')
    const download = job.steps.findIndex(step => step.uses?.startsWith('actions/download-artifact@'))
    const stage = job.steps.findIndex(step => step.run?.includes('scripts/cua-helper/stage.ts --from dist/cua-helper/extracted'))
    const installer = job.steps.findIndex(step => step.name === 'Build signed Insight installers')
    expect(job.steps[download]?.with).toMatchObject({
      'artifact-ids': '${{ needs.cua-helper.outputs.artifact-id }}',
      path: 'dist/cua-helper',
    })
    expect(stage).toBeGreaterThan(download)
    expect(installer).toBeGreaterThan(stage)
    expect(job.steps[stage]?.if).toBeUndefined()
    expect(job.steps[stage]?.env?.CUA_EXPECTED_BUILD_KEY).toBe('${{ needs.cua-helper.outputs.build-key }}')
    expect(job.steps.some(step => step.run?.includes('scripts/cua-helper/package.ts'))).toBe(false)
  }
})

it('checks the Windows capture helper protocol', () => {
  expect(workflow.jobs.windows.steps.find(step => step.name === 'Check the built capture helper protocol')?.run)
    .toBe('node --test packages/computer-use/app-cast/native/tests/protocol.test.mjs')
})

it('checks Rosetta on Apple Silicon before installing dependencies and still packages Intel binaries', () => {
  const intel = workflow.jobs.x64
  expect(intel['runs-on']).toBe('macos-26')
  expect(intel.env?.DEVELOPER_DIR).toBe(workflow.jobs.arm64.env?.DEVELOPER_DIR)
  expect(intel.env?.INSIGHT_MACOS_TARGET).toBe('mac-x64')
  const rosetta = intel.steps.findIndex(step => step.run?.includes('arch -x86_64 /usr/bin/true'))
  expect(rosetta).toBeGreaterThanOrEqual(0)
  expect(intel.steps[rosetta]?.run).toContain('test "$(uname -m)" = arm64')
  expect(rosetta).toBeLessThan(intel.steps.findIndex(step => step.id === 'dependencies'))
  expect(intel.steps.find(step => step.name === 'Build signed Insight installers')?.run)
    .toContain('pnpm run package:desktop:mac:x64')
})

it('shares the host pnpm store through the helper and isolates runtime downloads by target', () => {
  for (const name of ['cua-helper', 'arm64', 'x64'] as const) {
    const { steps } = workflow.jobs[name]
    const store = steps.findIndex(step => step.id === 'store')
    expect(steps[store]?.run).toContain('test "$(node -p process.arch)" = arm64')
    expect(steps[store]?.run).toContain('pnpm store path --silent')
    expect(steps.find(step => step.uses?.startsWith('actions/setup-node@'))?.with)
      .toEqual({ 'node-version': '24', 'package-manager-cache': false })
    const cache = steps.findIndex(step => step.with?.path === '${{ steps.store.outputs.path }}')
    expect(cache).toBeGreaterThan(store)
    expect(cache).toBeLessThan(steps.findIndex(step => step.name === 'Install locked dependencies'))
    expect(steps[cache]?.uses).toMatch(name === 'cua-helper' ? /^actions\/cache@/u : /^actions\/cache\/restore@/u)
    expect(steps[cache]?.with).toMatchObject({
      'key': "node-cache-macOS-arm64-pnpm-${{ hashFiles('pnpm-lock.yaml') }}",
      'restore-keys': 'node-cache-macOS-arm64-pnpm-',
    })
  }
  for (const [job, target] of [['arm64', 'macos-arm64'], ['x64', 'macos-x64'], ['windows', 'windows-x64']] as const) {
    const cache = workflow.jobs[job].steps.find(step => step.name === 'Restore Electron and Desktop runtime caches')
    const prefix = `insight-${target}-`
    expect(cache?.with?.key).toBe(prefix + "${{ hashFiles('pnpm-lock.yaml', 'apps/desktop/package.json') }}")
    expect(cache?.with?.['restore-keys']).toBe(prefix)
  }
})
