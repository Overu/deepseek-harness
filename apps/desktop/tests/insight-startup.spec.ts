/** Insight login gate: authentication, Home selection, and IPC ownership stay in Main. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow } from 'electron'
import { INSIGHT_DESKTOP_IPC } from '@insight-ai/desktop-integration/protocol'

const fixture = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const callbacks = new Map<string, () => void>()
  const listeners = new Map<string, (event: { preventDefault(): void }) => void>()
  const account = { userId: 'user-1', summary: { userId: 'user-1', displayName: '测试账号', maskedPhone: '188****0000' } }
  const manager = {
    current: vi.fn(), getAccount: vi.fn(), subscribe: vi.fn(), sendSmsCode: vi.fn(), loadCaptcha: vi.fn(),
    loginSms: vi.fn(), loginPassword: vi.fn(), resetLocal: vi.fn(), signOut: vi.fn(), restore: vi.fn(),
    getAccessToken: vi.fn(), dispose: vi.fn(),
  }
  const window = {
    webContents: {
      mainFrame: {}, send: vi.fn(), setWindowOpenHandler: vi.fn(),
      on: vi.fn((name: string, listener: (event: { preventDefault(): void }) => void) => { listeners.set(name, listener) }),
    },
    loadFile: vi.fn(), isDestroyed: vi.fn(), destroy: vi.fn(), show: vi.fn(), hide: vi.fn(), focus: vi.fn(),
    once: vi.fn((name: string, callback: () => void) => { callbacks.set(name, callback) }), on: vi.fn(),
  }
  return { handlers, callbacks, listeners, account, manager, window, subscriptions: [] as Array<(value: unknown) => void>,
    prepareHome: vi.fn(), credentialClear: vi.fn(), authFetch: vi.fn(), appActivate: vi.fn(), appQuit: vi.fn(),
    showMessageBox: vi.fn(), insertMenu: vi.fn(), clearCache: vi.fn(), packaged: true }
})

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return fixture.packaged }, getPath: () => '/user-data', getAppPath: () => '/desktop-app',
    on: (_name: string, callback: () => void) => { fixture.appActivate.mockImplementation(callback) },
    off: vi.fn(), once: vi.fn(), quit: fixture.appQuit,
  },
  BrowserWindow: vi.fn(function () { return fixture.window }),
  dialog: { showMessageBox: fixture.showMessageBox },
  Menu: { getApplicationMenu: () => ({ items: [{ submenu: { insert: fixture.insertMenu } }] }), setApplicationMenu: vi.fn() },
  MenuItem: vi.fn(function (options: object) { return options }),
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { fixture.handlers.set(name, handler) },
    removeHandler: (name: string) => { fixture.handlers.delete(name) },
  },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value), decryptString: () => 'token' },
  session: {
    fromPartition: () => ({
      fetch: fixture.authFetch,
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      closeAllConnections: vi.fn(),
      clearStorageData: vi.fn(),
      clearCache: fixture.clearCache,
    }),
  },
}))

vi.mock('@insight-ai/desktop-integration/desktop', async importOriginal => ({
  AuthApiClient: vi.fn(function () {}),
  AuthSessionManager: vi.fn(function () { return fixture.manager }),
  CredentialStore: vi.fn(function () { return { load: vi.fn(), save: vi.fn(), clear: fixture.credentialClear } }),
  prepareInsightAccountHome: fixture.prepareHome,
  resolveAuthEnvironment: (await importOriginal<typeof import('@insight-ai/desktop-integration/desktop')>()).resolveAuthEnvironment,
}))

vi.mock('../src/insight-developer.ts', () => import('../src/insight-developer-rc.ts'))

const { InsightLoginClosedError, insightLoginInput, prepareInsightDesktop } = await import('../src/insight-startup.ts')

const product = {
  kind: 'insight' as const, productName: '因赛AI' as const, appId: 'com.insight-aigc.desktop' as const,
  userDataName: 'insight-desktop' as const, developmentUserDataName: 'insight-desktop-dev' as const,
  productVersion: '1.0.0', runtimeVersion: '0.2.0',
  branding: {
    macIcon: 'branding/icon.icns' as const,
    windowsIcon: 'branding/icon.ico' as const,
    resourceIcon: 'branding/app-icon.png' as const,
  },
}

function own() { return { sender: fixture.window.webContents, senderFrame: fixture.window.webContents.mainFrame } }

function reset(): void {
  fixture.packaged = true
  fixture.handlers.clear(); fixture.callbacks.clear(); fixture.listeners.clear(); fixture.subscriptions.length = 0
  fixture.prepareHome.mockReset(); fixture.credentialClear.mockReset(); fixture.authFetch.mockReset(); fixture.appQuit.mockReset()
  fixture.window.loadFile.mockReset().mockResolvedValue(undefined); fixture.window.isDestroyed.mockReset().mockReturnValue(false)
  fixture.window.destroy.mockReset(); fixture.window.show.mockReset(); fixture.window.focus.mockReset()
  fixture.window.hide.mockReset(); fixture.clearCache.mockReset()
  fixture.window.webContents.send.mockReset()
  fixture.window.webContents.setWindowOpenHandler.mockReset(); fixture.window.webContents.on.mockClear(); fixture.window.once.mockClear()
  fixture.manager.current.mockReset().mockReturnValue({ kind: 'unauthenticated' })
  fixture.manager.getAccount.mockReset().mockReturnValue(undefined)
  fixture.manager.subscribe.mockReset().mockImplementation((listener: (value: unknown) => void) => {
    fixture.subscriptions.push(listener)
    return vi.fn()
  })
  fixture.manager.sendSmsCode.mockReset(); fixture.manager.loadCaptcha.mockReset()
  fixture.manager.loginSms.mockReset(); fixture.manager.loginPassword.mockReset()
  fixture.manager.resetLocal.mockReset(); fixture.manager.signOut.mockReset().mockResolvedValue(undefined)
  fixture.manager.restore.mockReset().mockResolvedValue(undefined)
  fixture.showMessageBox.mockReset().mockResolvedValue({ response: 1 })
  fixture.insertMenu.mockClear()
  fixture.manager.getAccessToken.mockReset().mockResolvedValue('secret-token'); fixture.manager.dispose.mockReset()
}

beforeEach(reset)
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

async function begin() {
  const pending = prepareInsightDesktop(product, '0.2.0', () => {})
  await vi.waitFor(() => { expect(fixture.handlers.has(INSIGHT_DESKTOP_IPC.loginCurrent)).toBe(true) })
  return { pending }
}

async function authenticate(home: { kind: 'ready'; dshHome: string } | { kind: 'pre-release-data' }) {
  fixture.manager.current.mockReturnValue({ kind: 'authenticated', account: fixture.account.summary })
  fixture.manager.getAccount.mockReturnValue(fixture.account)
  fixture.prepareHome.mockResolvedValue(home)
  fixture.subscriptions[0]!({ kind: 'authenticated', account: fixture.account.summary })
  await vi.waitFor(() => { expect(fixture.prepareHome).toHaveBeenCalledOnce() })
}

describe('Insight desktop login startup', () => {
  it.each([true, false])('schedules a login switch before closing the last window (cleanup succeeds=%s)', async (clears) => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const cleanup = Promise.withResolvers<undefined>()
    fixture.manager.signOut.mockReturnValueOnce(cleanup.promise)
    const restart = vi.fn()
    const pending = prepareInsightDesktop(product, '0.2.0', () => {}, undefined, restart)
    const stopped = expect(pending).rejects.toThrow(clears ? 'Insight login restarted' : 'credential cleanup failed')
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    const menu = fixture.insertMenu.mock.calls[0]?.[1] as { click: () => void }
    menu.click()
    await vi.waitFor(() => { expect(fixture.manager.signOut).toHaveBeenCalledOnce() })
    expect(restart).not.toHaveBeenCalled()
    expect(fixture.window.destroy).not.toHaveBeenCalled()
    if (clears) cleanup.resolve(undefined)
    else cleanup.reject(new Error('credential cleanup failed'))
    await stopped
    if (clears) {
      expect(restart).toHaveBeenCalledOnce()
      expect(restart).toHaveBeenCalledBefore(fixture.window.destroy)
      expect(fixture.window.hide).toHaveBeenCalledBefore(fixture.clearCache)
      expect(fixture.clearCache).toHaveBeenCalledBefore(restart)
      expect(restart.mock.calls[0]?.[0]).toHaveProperty('args', [...process.argv.slice(1), '--insight-rc-service-environment=test'])
    }
    else expect(restart).not.toHaveBeenCalled()
    expect(fixture.prepareHome).not.toHaveBeenCalled()
  })

  it.each([true, false])('switches through Launch Services only for a packaged Mac app (packaged=%s)', async (packaged) => {
    fixture.packaged = packaged
    const bundle = '/Applications/因赛 AI.app'
    const flag = '--insight-rc-service-environment='
    vi.stubGlobal('process', { ...process, platform: 'darwin', resourcesPath: `${bundle}/Contents/Resources`,
      argv: ['desktop', `${flag}production`, '--lang=zh-CN', `${flag}test`] })
    const restart = vi.fn()
    const pending = prepareInsightDesktop(product, '0.2.0', () => {}, undefined, restart)
    const stopped = expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    const menu = fixture.insertMenu.mock.calls[0]?.[1] as { click: () => void }
    menu.click()
    await stopped
    if (packaged) {
      expect(restart).toHaveBeenCalledExactlyOnceWith({
        execPath: '/usr/bin/open', args: ['-n', '-a', bundle, '--args', '--lang=zh-CN', `${flag}test`],
      })
    } else {
      expect(restart).toHaveBeenCalledExactlyOnceWith({ args: ['--lang=zh-CN', `${flag}production`] })
    }
  })

  it('does not relaunch if the login window is destroyed during session cleanup', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin', resourcesPath: '/Applications/因赛AI.app/Contents/Resources' })
    const cleanup = Promise.withResolvers<undefined>()
    fixture.clearCache.mockReturnValueOnce(cleanup.promise)
    const restart = vi.fn()
    const pending = prepareInsightDesktop(product, '0.2.0', () => {}, undefined, restart)
    const stopped = expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    const menu = fixture.insertMenu.mock.calls[0]?.[1] as { click: () => void }
    menu.click()
    await vi.waitFor(() => { expect(fixture.clearCache).toHaveBeenCalledOnce() })
    expect(restart).not.toHaveBeenCalled()
    fixture.callbacks.get('closed')!()
    cleanup.resolve(undefined)
    await stopped
    expect(restart).not.toHaveBeenCalled()
  })

  it('shows test as the default for an unpackaged Insight launch', async () => {
    fixture.packaged = false
    fixture.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const restart = vi.fn()
    const pending = prepareInsightDesktop(product, '0.2.0', () => {}, undefined, restart)
    const stopped = expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    const menu = fixture.insertMenu.mock.calls[0]?.[1] as { click: () => void }
    menu.click()
    expect(fixture.showMessageBox.mock.lastCall?.[1]).toMatchObject({
      message: '当前环境：测试', detail: '切换会停止当前任务、退出登录并重启。下次手动打开客户端时恢复测试环境。',
    })
    fixture.callbacks.get('closed')!()
    await stopped
    expect(restart).not.toHaveBeenCalled()
  })
  it('opens a fresh login for the launch override and binds the account Home to it', async () => {
    const pending = prepareInsightDesktop(product, '0.2.0', () => {}, {
      name: 'test', baseUrl: 'https://gapi-test.insight-aigc.com', partition: 'insight-auth-test',
    })
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    expect(fixture.manager.restore).not.toHaveBeenCalled()
    expect(vi.mocked(BrowserWindow).mock.calls[0]?.[0]?.webPreferences?.partition).toBe('insight-auth-test')
    await authenticate({ kind: 'ready', dshHome: '/target-home' })
    const context = await pending
    expect(context.info.environment).toBe('test')
    expect(fixture.prepareHome).toHaveBeenCalledWith(expect.objectContaining({ environment: 'test' }))
    context.dismissLogin()
  })
  it('does not prepare an account Home before authentication', async () => {
    const { pending } = await begin()
    expect(BrowserWindow).toHaveBeenCalledWith(expect.objectContaining({
      width: 1024, height: 720, minWidth: 800, minHeight: 480, resizable: true, show: false,
    }))
    expect(vi.mocked(BrowserWindow).mock.calls[0]?.[0]?.webPreferences).toMatchObject({
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    })
    expect(fixture.prepareHome).not.toHaveBeenCalled()
    expect(fixture.window.webContents.send).not.toHaveBeenCalled()
    fixture.callbacks.get('closed')!()
    await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
  })

  it('keeps login hidden while restoring credentials, then reveals it when no session is restored', async () => {
    let finishRestore!: () => void
    fixture.manager.restore.mockImplementation(() => new Promise<void>((resolve) => { finishRestore = resolve }))
    const pending = prepareInsightDesktop(product, '0.2.0', () => {})
    await vi.waitFor(() => { expect(fixture.handlers.has(INSIGHT_DESKTOP_IPC.loginCurrent)).toBe(true) })
    expect(fixture.window.show).not.toHaveBeenCalled()
    fixture.appActivate()
    expect(fixture.window.show).not.toHaveBeenCalled()
    finishRestore()
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    fixture.callbacks.get('closed')!()
    await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
  })

  it('reveals the login page when credential restoration fails', async () => {
    fixture.manager.restore.mockRejectedValueOnce(new Error('credential storage is unavailable'))
    const { pending } = await begin()
    await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
    fixture.callbacks.get('closed')!()
    await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
  })

  it('opens the workspace from a restored account without revealing the login window', async () => {
    fixture.prepareHome.mockResolvedValue({ kind: 'ready', dshHome: '/native-home' })
    fixture.manager.restore.mockImplementation(async () => {
      fixture.manager.current.mockReturnValue({ kind: 'authenticated', account: fixture.account.summary })
      fixture.manager.getAccount.mockReturnValue(fixture.account)
      fixture.subscriptions[0]!({ kind: 'authenticated', account: fixture.account.summary })
    })
    const { pending } = await begin()
    const context = await pending
    expect(context.dshHome).toBe('/native-home')
    expect(fixture.window.show).not.toHaveBeenCalled()
    fixture.appActivate()
    expect(fixture.window.show).not.toHaveBeenCalled()
  })

  it.each(['pre-release-data', 'failed'] as const)(
    'reveals the existing login page when restored account Home preparation is %s',
    async (kind) => {
      fixture.prepareHome.mockImplementation(async () => {
        if (kind === 'pre-release-data') return { kind }
        throw new Error('cannot prepare home')
      })
      fixture.manager.restore.mockImplementation(async () => {
        fixture.manager.current.mockReturnValue({ kind: 'authenticated', account: fixture.account.summary })
        fixture.manager.getAccount.mockReturnValue(fixture.account)
        fixture.subscriptions[0]!({ kind: 'authenticated', account: fixture.account.summary })
      })
      const { pending } = await begin()
      await vi.waitFor(() => { expect(fixture.window.show).toHaveBeenCalledOnce() })
      fixture.callbacks.get('closed')!()
      await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
    },
  )

  it('does not reveal the login window after closing during credential restoration', async () => {
    let finishRestore!: () => void
    fixture.manager.restore.mockImplementation(() => new Promise<void>((resolve) => { finishRestore = resolve }))
    const pending = prepareInsightDesktop(product, '0.2.0', () => {})
    await vi.waitFor(() => { expect(fixture.handlers.has(INSIGHT_DESKTOP_IPC.loginCurrent)).toBe(true) })
    const unhandled = vi.fn()
    process.once('unhandledRejection', unhandled)
    try {
      fixture.callbacks.get('closed')!()
      await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      expect(unhandled).not.toHaveBeenCalled()
      finishRestore()
      await Promise.resolve()
      expect(fixture.window.show).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('keeps the login window until the visible workspace accepts its fixed context', async () => {
    const { pending } = await begin()
    await authenticate({ kind: 'ready', dshHome: '/user-data/insight/accounts/scope/harness-native' })
    const context = await pending
    expect(context.summary).toEqual(fixture.account.summary)
    expect(context.info).toEqual({ productName: '因赛AI', productVersion: '1.0.0', runtimeVersion: '0.2.0',
      platform: process.platform, environment: 'production' })
    expect(fixture.window.destroy).not.toHaveBeenCalled()
    context.dismissLogin()
    expect(fixture.window.destroy).toHaveBeenCalledOnce()
    expect(fixture.handlers.size).toBe(0)
  })

  it('rejects unknown senders and child frames before admitting login actions', async () => {
    const { pending } = await begin()
    const current = fixture.handlers.get(INSIGHT_DESKTOP_IPC.loginCurrent)!
    expect(() => current({ sender: {}, senderFrame: {} })).toThrow('unowned frame')
    expect(() => current({ ...own(), senderFrame: {} })).toThrow('unowned frame')
    fixture.callbacks.get('closed')!()
    await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
  })

  it('reports pre-release-only data without resolving an empty fallback context', async () => {
    const { pending } = await begin()
    await authenticate({ kind: 'pre-release-data' })
    let settled = false
    void pending.finally(() => { settled = true }).catch(() => undefined)
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(fixture.window.webContents.send).toHaveBeenLastCalledWith(
      INSIGHT_DESKTOP_IPC.loginChanged,
      expect.objectContaining({ workspace: { kind: 'pre-release-data' } }),
    )
    fixture.callbacks.get('closed')!()
    await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
  })

  it.each(['closed', 'failed load'] as const)(
    'cleans handlers and aborts the auth manager on %s without clearing credentials',
    async (kind) => {
      if (kind === 'failed load') fixture.window.loadFile.mockRejectedValueOnce(new Error('missing login page'))
      const pending = prepareInsightDesktop(product, '0.2.0', () => {})
      if (kind === 'closed') {
        await vi.waitFor(() => { expect(fixture.callbacks.has('closed')).toBe(true) })
        fixture.callbacks.get('closed')!()
        await expect(pending).rejects.toBeInstanceOf(InsightLoginClosedError)
      } else await expect(pending).rejects.toThrow('missing login page')
      expect(fixture.handlers.size).toBe(0)
      expect(fixture.manager.dispose).toHaveBeenCalledOnce()
      expect(fixture.credentialClear).not.toHaveBeenCalled()
    },
  )

  it('withdraws credential admission after expiry or explicit close without exposing account internals', async () => {
    const { pending } = await begin()
    await authenticate({ kind: 'ready', dshHome: '/native-home' })
    const context = await pending
    expect(context).not.toHaveProperty('token')
    expect(context.summary.userId).toBe('user-1')
    expect(context.summary).not.toHaveProperty('path')
    context.closeAdmission()
    await expect(context.requestCredential(new AbortController().signal)).rejects.toThrow('unavailable')
    const expired = vi.fn()
    context.onExpired(expired)
    fixture.subscriptions[1]!({ kind: 'expired' })
    expect(expired).toHaveBeenCalledOnce()
    await expect(context.requestCredential(new AbortController().signal)).rejects.toThrow('unavailable')
  })

  it('admits only exact agreed SMS and password payloads', () => {
    expect(insightLoginInput({ phone: '18800000000', code: '1234' }, true, 'sms')).toEqual({ phone: '18800000000', code: '1234' })
    expect(insightLoginInput({ phone: '18800000000', code: '1234', extra: 'x' }, true, 'sms')).toBeUndefined()
    expect(insightLoginInput({ phone: '18800000000', code: '1234' }, false, 'sms')).toBeUndefined()
    expect(insightLoginInput({ phone: '18800000000', password: 'pass', uuid: 'id', imageCode: 'code' }, true, 'password'))
      .toEqual({ phone: '18800000000', password: 'pass', uuid: 'id', imageCode: 'code' })
    expect(insightLoginInput({ phone: '18800000000', password: '', uuid: 'id', imageCode: 'code' }, true, 'password')).toBeUndefined()
  })
})
