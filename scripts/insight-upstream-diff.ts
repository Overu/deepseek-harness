/** Compare Insight's changes to existing upstream files before and after a DSH sync. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
}

function commit(root: string, ref: string): string {
  return git(root, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim()
}

function changes(root: string, upstream: string, head?: string): Set<string> {
  const output = git(root, 'diff', '--no-renames', '--diff-filter=MDT', '--name-only', '-z',
    upstream, ...(head === undefined ? [] : [head]), '--')
  return new Set(output.split('\0').filter(Boolean))
}

/**
 * Compare tracked modifications, type changes and deletions against the respective official trees.
 * @param root - Checkout with both histories and the official tag.
 * @param base - Reviewed Insight revision before the sync.
 * @param upstream - Official revision being integrated.
 * @returns Current, newly modified and retired upstream paths, including staged and unstaged edits.
 */
export function insightUpstreamDiff(root: string, base: string, upstream: string) {
  const before = commit(root, base)
  const official = commit(root, upstream)
  const previous = git(root, 'merge-base', before, official).trim()
  if (git(root, 'ls-files', '-u', '-z') !== '') throw new Error('Resolve unmerged paths before reviewing the upstream diff.')
  const old = changes(root, previous, before)
  const current = changes(root, official)
  return {
    previous, official, before,
    added: [...current].filter(path => !old.has(path)),
    removed: [...old].filter(path => !current.has(path)),
    current: [...current],
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const { values } = parseArgs({ options: {
    base: { type: 'string' }, upstream: { type: 'string' }, check: { type: 'boolean' },
  } })
  if (!values.base) throw new Error('Pass --base <reviewed Insight revision> before comparing upstream changes.')
  const root = resolve(import.meta.dirname, '..')
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  const report = insightUpstreamDiff(root, values.base, values.upstream ?? `dsh-v${version}`)
  console.log(JSON.stringify(report, undefined, 2))
  if (values.check && report.added.length > 0) process.exitCode = 1
}
