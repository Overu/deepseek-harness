/** Compare both sides of a sync in an isolated Git history. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { insightUpstreamDiff } from './insight-upstream-diff.ts'

it('distinguishes new upstream edits from inherited changes, restored files and product-only additions', () => {
  // A hook may point child Git commands at the real checkout or its temporary index.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) {
    vi.stubEnv(key, undefined)
  }
  onTestFinished(() => { vi.unstubAllEnvs() })
  const root = mkdtempSync(join(tmpdir(), 'insight-upstream-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=disabled-hooks', ...args,
  ], { cwd: root, encoding: 'utf8' }).trim()
  const write = (path: string, text: string) => { writeFileSync(join(root, path), text) }
  git('init', '-q', '-b', 'official')
  for (const name of ['retained', 'restored', 'removed', 'with spaces']) write(name, 'original')
  git('add', '.')
  git('commit', '-qm', 'first')
  const previous = git('rev-parse', 'HEAD')
  git('switch', '-qc', 'product')
  write('retained', 'custom')
  write('restored', 'custom')
  write('product', 'local only')
  git('add', '.')
  git('commit', '-qm', 'product')
  const before = git('rev-parse', 'HEAD')
  git('switch', '-q', 'official')
  write('upstream', 'new')
  git('add', '.')
  git('commit', '-qm', 'next')
  const official = git('rev-parse', 'HEAD')
  git('switch', '-q', 'product')
  git('merge', '-q', '--no-edit', 'official')
  write('restored', 'original')
  write('upstream', 'changed')
  git('add', 'upstream')
  write('with spaces', 'worktree')
  unlinkSync(join(root, 'removed'))
  expect(insightUpstreamDiff(root, before, 'official')).toEqual({
    before, official, previous,
    added: ['removed', 'upstream', 'with spaces'],
    removed: ['restored'],
    current: ['removed', 'retained', 'upstream', 'with spaces'],
  })
})
