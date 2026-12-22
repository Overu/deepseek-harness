import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'
import { standardDecoratorPlugin, vitestExecArgv } from '../../../vitest.shared.ts'

export default defineConfig({
  plugins: [tsconfigPaths({ projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: { include: ['packages/insight/session-share/tests/share.browser.ts'], execArgv: vitestExecArgv, testTimeout: 180_000, hookTimeout: 120_000, fileParallelism: false },
})
