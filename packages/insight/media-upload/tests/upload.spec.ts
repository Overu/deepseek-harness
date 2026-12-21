import { describe, expect, it, vi } from 'vitest'
import { AttachmentId, type FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { Context } from '@deepseek-ai/cordis'
import { mediaAgent } from './fixtures/media-agent.ts'
import { createDetachedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { InsightHttpClient, uploadCenterServiceBaseUrl } from '@insight-ai/desktop-integration/host'
import { apply } from '../src/index.ts'
import { currentTurnUploadsProjection, listLayeringSources, selectLayeringSource,
  selectUploadSource, uploadFileForSource, uploadTurnSeq } from '../src/upload-source.ts'
import { objectFileType, requestUploadSession, type UploadSession } from '../src/upload-center.ts'
import * as ossPut from '../src/oss-put.ts'

const file: FileAttachmentRef = { attachmentId: AttachmentId(`sha256:${'ab'.repeat(32)}`), name: 'clip.mp4', bytes: 4 }
const serviceBaseUrl = 'https://gapi-test.insight-aigc.com/game-ai-editor-center'
const ossUrl = 'https://company-files.oss-cn-shanghai.aliyuncs.com/users/stored-clip.mp4'
const session: UploadSession = {
  credentials: { bucket: 'company-files', region: 'oss-cn-shanghai',
    accessKeyId: 'temporary-id', accessKeySecret: 'temporary-secret', securityToken: 'temporary-token' },
  objectKey: 'users/stored-clip.mp4', uploadUrl: ossUrl,
}

function requestSession(transport: typeof fetch) {
  const http = new InsightHttpClient({ baseUrl: serviceBaseUrl, getAccessToken: () => 'account-token', transport })
  return requestUploadSession(http, file, new AbortController().signal, 15_000)
}

describe('direct upload-center protocol', () => {
  it('uses the fixed upload-center gateway path for both product environments', () => {
    expect(uploadCenterServiceBaseUrl('test')).toBe(serviceBaseUrl)
    expect(uploadCenterServiceBaseUrl('production')).toBe('https://gapi-dsh.idealead.com/game-ai-editor-center')
  })

  it('requests STS with the account token and uses the returned object name', async () => {
    const transport = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ token: 'account-token' })
      expect(new Headers(init?.headers).has('X-insight-Biz-Line')).toBe(false)
      expect(init?.body).toBe(JSON.stringify({ fileName: 'clip.mp4', libraryId: '1001', type: 1, fileType: 'video' }))
      return Response.json({ code: 'SUCCESS', data: { ...session.credentials,
        endPoint: 'oss-cn-shanghai.aliyuncs.com', dir: 'users/', fileName: 'stored-clip.mp4', fileType: 'video',
        expiration: new Date(Date.now() + 300_000).toISOString(), url: null } })
    })
    expect(await requestSession(transport)).toEqual(session)
    expect(transport.mock.calls[0]?.[0]).toBe(`${serviceBaseUrl}/upload/sts/token`)
  })

  it('classifies committed filenames without model-selected file types', () => {
    expect(['photo.jpg', 'clip.mp4', 'voice.mp3', 'report.pdf'].map(objectFileType))
      .toEqual(['image', 'video', 'audio', 'file'])
  })

  it('rejects a foreign OSS endpoint before transfer', async () => {
    const transport = vi.fn(async () => Response.json({ code: 'SUCCESS', data: { ...session.credentials,
      endPoint: 'other.example', dir: 'users/', fileName: 'clip.mp4', fileType: 'video',
      expiration: new Date(Date.now() + 300_000).toISOString() } }))
    await expect(requestSession(transport)).rejects.toMatchObject({ code: 'STS_RESPONSE_INVALID' })
  })

  it('rejects an expired credential or unsafe returned object name', async () => {
    const data = { ...session.credentials, endPoint: 'oss-cn-shanghai.aliyuncs.com', dir: 'users/',
      fileName: 'stored-clip.mp4', fileType: 'video', expiration: new Date(Date.now() + 300_000).toISOString() }
    for (const invalidData of [{ ...data, expiration: new Date(Date.now() - 1000).toISOString() },
      { ...data, fileName: '../other.mp4' }, { ...data, dir: 'users/../other/' }]) {
      const transport = vi.fn(async () => Response.json({ code: 'SUCCESS', data: invalidData }))
      await expect(requestSession(transport)).rejects.toMatchObject({ code: 'STS_RESPONSE_INVALID' })
    }
  })

  it('reports a rejected STS status and safe code without exposing the response message', async () => {
    const transport = vi.fn(async () => Response.json({ code: 'UPLOAD_STS_FAILED',
      msg: 'sensitive upstream detail' }, { status: 502 }))
    await expect(requestSession(transport)).rejects.toMatchObject({
      code: 'STS_REJECTED',
      message: 'Upload-center authorization failed (HTTP 502, UPLOAD_STS_FAILED); no OSS upload was started.',
    })
  })

  it('rejects a non-success business result even when HTTP succeeded', async () => {
    const transport = vi.fn(async () => Response.json({ code: 'USER_NOT_LOGIN' }))
    await expect(requestSession(transport)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
  })
})

describe('stored-byte OSS PUT', () => {
  it('streams the exact file and requires full consumption plus HTTP 200', async () => {
    const attachments = { readFileStream: async function* () { yield Uint8Array.from([1, 2]); yield Uint8Array.from([3, 4]) } }
    const chunks: Buffer[] = []
    await ossPut.putOssObject(attachments, file, session, 'video/mp4', 60_000, new AbortController().signal,
      async (authority, stream, type, bytes) => {
        expect(authority.objectKey).toBe('users/stored-clip.mp4')
        expect(type).toBe('video/mp4')
        expect(bytes).toBe(4)
        for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array))
        return { res: { status: 200 } }
      })
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([1, 2, 3, 4]))
  })

  it('reports an unconfirmed transfer when the PUT response arrives before the stream is consumed', async () => {
    const attachments = { readFileStream: async function* () { yield Uint8Array.from([1, 2, 3, 4]) } }
    await expect(ossPut.putOssObject(attachments, file, session, 'video/mp4', 60_000, new AbortController().signal,
      async () => ({ res: { status: 200 } }))).rejects.toMatchObject({ code: 'OSS_RESULT_UNKNOWN' })
  })

  it('destroys the source and reports an unconfirmed result when cancelled after PUT starts', async () => {
    const controller = new AbortController()
    const attachments = { readFileStream: async function* () { yield Uint8Array.from([1, 2, 3, 4]) } }
    await expect(ossPut.putOssObject(attachments, file, session, 'video/mp4', 60_000, controller.signal,
      async (_authority, stream) => { controller.abort(); expect(stream.destroyed).toBe(true)
        return { res: { status: 200 } } })).rejects.toMatchObject({ code: 'OSS_RESULT_UNKNOWN' })
  })
})

describe('current-turn attachment authority', () => {
  it('uploads verified normalized bytes with the encoding-matched filename', async () => {
    const ref = { attachmentId: AttachmentId(`sha256:${'cd'.repeat(32)}`), mediaType: 'image/jpeg' as const,
      bytes: 3, width: 1, height: 1 }
    const data = Uint8Array.of(1, 2, 3)
    const readImage = vi.fn(async () => ({ ref, data }))
    const saved = { attachmentId: ref.attachmentId, name: 'portrait.jpg', bytes: 3 }
    const saveFile = vi.fn(async () => saved)
    const signal = new AbortController().signal
    expect(await uploadFileForSource({ readImage, saveFile },
      { kind: 'image', ref, name: 'portrait.png' }, signal)).toEqual(saved)
    expect(readImage).toHaveBeenCalledWith(ref, signal)
    expect(saveFile).toHaveBeenCalledWith({ data, name: 'portrait.jpg' })
    expect(await uploadFileForSource({ readImage, saveFile }, { kind: 'file', ref: file }, signal)).toBe(file)
    expect(readImage).toHaveBeenCalledOnce()
  })

  it('retains images from exactly three user-message turns while ordinary upload stays current-turn only', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const projection = await ctx.sessionProjections.register(currentTurnUploadsProjection)
      const session = await createDetachedSession(ctx, { id: SessionId('three-turn-images') })
      const agent = mediaAgent(session)
      const images = [1, 2, 3, 4].map(n => ({ attachmentId: AttachmentId(`sha256:${String(n).repeat(64)}`),
        name: `photo-${String(n)}.png`, bytes: 8 }))
      for (let n = 0; n < 3; n++) {
        session.append('turn/start', { turn: n + 1 })
        session.append('user/message', createUserMessage({ source: { kind: 'user' },
          content: [{ type: 'file', attachment: images[n]! }] }), { surfaceOp: 'append' })
        session.append('turn/end', { turn: n + 1, reason: { kind: 'completed' } })
      }
      session.append('turn/start', { turn: 4 })
      expect(listLayeringSources(agent, projection).map(source => source.filename))
        .toEqual(['photo-1.png', 'photo-2.png', 'photo-3.png'])
      expect(() => selectLayeringSource(agent, undefined, projection)).toThrow('Choose one image')
      expect(selectLayeringSource(agent, `file:${String(images[0]!.attachmentId)}`, projection))
        .toEqual({ kind: 'file', ref: images[0] })
      expect(() => selectUploadSource(agent, 1, projection)).toThrow('No user attachment')
      session.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'file', attachment: images[3]! }] }), { surfaceOp: 'append' })
      expect(listLayeringSources(agent, projection).map(source => source.filename))
        .toEqual(['photo-2.png', 'photo-3.png', 'photo-4.png'])
      expect(() => selectLayeringSource(agent, `file:${String(images[0]!.attachmentId)}`, projection)).toThrow('outside')
      await projection.dispose()
    } finally { await ctx.fiber.dispose() }
  })
  it('selects normalized images, video, and text only from the open direct-user turn', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const projection = await ctx.sessionProjections.register(currentTurnUploadsProjection)
      const history = await createDetachedSession(ctx, { id: SessionId('older-turn') })
      history.append('turn/start', { turn: 1 })
      history.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'file', attachment: file }] }), { surfaceOp: 'append' })
      history.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const agent = mediaAgent(history)
      expect(() => selectUploadSource(agent, 1, projection)).toThrow('No user attachment')
      history.append('turn/start', { turn: 2 })
      const text: FileAttachmentRef = { attachmentId: AttachmentId(`sha256:${'ef'.repeat(32)}`), name: 'note.txt', bytes: 3 }
      history.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
        { type: 'image', attachment: { attachmentId: AttachmentId('normalized'), mediaType: 'image/png',
          bytes: 5, width: 1, height: 1 } },
        { type: 'file', attachment: file }, { type: 'file', attachment: text },
      ] }), { surfaceOp: 'append' })
      expect(() => selectUploadSource(agent, undefined, projection)).toThrow('Specify attachmentIndex')
      expect(selectUploadSource(agent, 1, projection)).toEqual({ kind: 'image',
        ref: { attachmentId: AttachmentId('normalized'), mediaType: 'image/png', bytes: 5, width: 1, height: 1 },
        name: null })
      expect(selectLayeringSource(agent, 'image:normalized', projection))
        .toMatchObject({ kind: 'image', ref: { attachmentId: AttachmentId('normalized') } })
      expect(selectUploadSource(agent, 2, projection)).toEqual({ kind: 'file', ref: file })
      expect(selectUploadSource(agent, 3, projection)).toEqual({ kind: 'file', ref: text })
      const firstTurnSeq = uploadTurnSeq(agent, projection)
      expect(firstTurnSeq).toBeGreaterThan(0)
      expect(() => selectUploadSource(agent, 0, projection)).toThrow('positive integer')
      expect(() => selectUploadSource(agent, 4, projection)).toThrow('outside')
      history.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
      expect(uploadTurnSeq(agent, projection)).toBeUndefined()
      history.append('turn/start', { turn: 3 })
      expect(uploadTurnSeq(agent, projection)).not.toBe(firstTurnSeq)
      expect(() => selectUploadSource(agent, 1, projection)).toThrow('No user attachment')
      await projection.dispose()
    } finally { await ctx.fiber.dispose() }
  })

  it('drops a replaced file and accepts a normalized image without original bytes', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const projection = await ctx.sessionProjections.register(currentTurnUploadsProjection)
      const session = await createDetachedSession(ctx, { id: SessionId('replaced-image') })
      const agent = mediaAgent(session)
      session.append('turn/start', { turn: 1 })
      const first = session.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'file', attachment: file }] }), { surfaceOp: 'append' })
      session.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'image', attachment: { attachmentId: AttachmentId('normalized'),
          mediaType: 'image/png', bytes: 4, width: 1, height: 1 } }] }),
      { surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: first.seq }, sourceEventSeqs: [first.seq] })
      expect(selectUploadSource(agent, 1, projection)).toMatchObject({ kind: 'image',
        ref: { mediaType: 'image/png', bytes: 4 } })
      expect(listLayeringSources(agent, projection)).toMatchObject([{
        sourceRef: 'image:normalized', filename: 'image',
      }])
      expect(() => selectUploadSource(agent, 2, projection)).toThrow('outside')
      await projection.dispose()
    } finally { await ctx.fiber.dispose() }
  })
})

describe('general upload tool', () => {
  it('uploads a current-turn attachment without an approval service', async () => {
    const ctx = new Context()
    const release = vi.fn()
    const disposeSkill = vi.fn()
    const registerPackagedSkillRoot = vi.fn(async () => disposeSkill)
    const imageRef = { attachmentId: AttachmentId(`sha256:${'cd'.repeat(32)}`), mediaType: 'image/jpeg' as const,
      bytes: 3, width: 1, height: 1, name: 'portrait.png' }
    const storedImage = { attachmentId: imageRef.attachmentId, name: 'portrait.jpg', bytes: 3 }
    const imageUrl = 'https://company-files.oss-cn-shanghai.aliyuncs.com/users/stored-photo.jpg'
    const put = vi.spyOn(ossPut, 'putOssObject').mockResolvedValue()
    const transport = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ token: 'account-token' })
      expect(new Headers(init?.headers).has('X-insight-Biz-Line')).toBe(false)
      return Response.json({ code: 'SUCCESS', data: { ...session.credentials,
        endPoint: 'oss-cn-shanghai.aliyuncs.com', dir: 'users/', fileName: 'stored-photo.jpg', fileType: 'image',
        expiration: new Date(Date.now() + 300_000).toISOString(), url: null } })
    })
    vi.stubGlobal('fetch', transport)
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const currentSession = await createDetachedSession(ctx, { id: SessionId('direct-upload-turn') })
      currentSession.append('turn/start', { turn: 1 })
      currentSession.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'image', attachment: imageRef }] }), { surfaceOp: 'append' })
      const agent = mediaAgent(currentSession)
      const register = vi.fn((_definition: ToolDefinition) => release)
      const getAccessToken = vi.fn(async () => 'account-token')
      const readImage = vi.fn(async () => ({ ref: imageRef, data: Uint8Array.of(1, 2, 3) }))
      const saveFile = vi.fn(async () => storedImage)
      ctx.provide('tools', { register } as never)
      ctx.provide('subagents', { rootOf: () => agent } as never)
      ctx.provide('insightAccount', { getAccessToken } as never)
      ctx.provide('attachments', { readImage, saveFile } as never)
      ctx.provide('connection', { fetch: { register: () => () => {} } } as never)
      ctx.provide('insightPlatformSkills', { registerPackagedSkillRoot } as never)
      await apply(ctx, { serviceEnvironment: 'test', requestTimeoutMs: 15_000, ossTimeoutMs: 180_000,
        generationRequestTimeoutMs: 15_000, generationPollIntervalMs: 10_000, generationWatchTimeoutMs: 3_900_000 })
      expect(registerPackagedSkillRoot).toHaveBeenCalledWith(
        expect.stringMatching(/media-upload[\\/]guidance[\\/]image-layering[\\/]?$/u), 'image-layering')
      const definition = register.mock.calls[0]?.[0]
      expect(definition?.name).toBe('upload_attachment')
      expect(definition?.output.schema.properties).not.toHaveProperty('attachmentId')
      expect(definition?.output.render({}, { url: ossUrl,
        urlAccess: 'unverified', filename: 'clip.mp4', sizeBytes: 4 })).toEqual([{
        type: 'text', text: JSON.stringify({ url: ossUrl,
          urlAccess: 'unverified', filename: 'clip.mp4', sizeBytes: 4 }),
      }])
      const exec = { agent, callId: ToolCallId('call-1'), name: 'upload_attachment', arguments: {},
        signal: new AbortController().signal } as ToolRunContext
      await expect(definition?.execute({}, { ...exec, agent: { ...agent } }))
        .rejects.toMatchObject({ code: 'AGENT_REQUIRED' })
      expect(getAccessToken).not.toHaveBeenCalled()
      await expect(definition?.execute({}, exec)).resolves.toEqual({ url: imageUrl,
        urlAccess: 'unverified', filename: storedImage.name, sizeBytes: storedImage.bytes })
      expect(getAccessToken).toHaveBeenCalledOnce()
      expect(readImage).toHaveBeenCalledOnce()
      expect(saveFile).toHaveBeenCalledWith({ data: Uint8Array.of(1, 2, 3), name: storedImage.name })
      expect(transport).toHaveBeenCalledOnce()
      expect(put).toHaveBeenCalledWith(expect.anything(), storedImage,
        expect.objectContaining({ uploadUrl: imageUrl }), 'image/jpeg', 180_000, expect.any(AbortSignal))
    } finally { await ctx.fiber.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() }
    expect(release).toHaveBeenCalledTimes(5)
    expect(disposeSkill).toHaveBeenCalledOnce()
  })

  it('still requires an account before contacting the upload center', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const session = await createDetachedSession(ctx, { id: SessionId('account-required-upload') })
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'file', attachment: file }] }), { surfaceOp: 'append' })
      const agent = mediaAgent(session)
      const definitions: ToolDefinition[] = []
      const getAccessToken = vi.fn(async () => { throw new Error('No account') })
      ctx.provide('tools', { register(definition: ToolDefinition) { definitions.push(definition); return () => {} } } as never)
      ctx.provide('subagents', { rootOf: () => agent } as never)
      ctx.provide('insightAccount', { getAccessToken } as never)
      ctx.provide('attachments', {} as never)
      ctx.provide('connection', { fetch: { register: () => () => {} } } as never)
      await apply(ctx, { serviceEnvironment: 'test', requestTimeoutMs: 15_000, ossTimeoutMs: 180_000,
        generationRequestTimeoutMs: 15_000, generationPollIntervalMs: 10_000, generationWatchTimeoutMs: 3_900_000 })
      const exec = { agent, callId: ToolCallId('call-1'), name: 'upload_attachment', arguments: {},
        signal: new AbortController().signal } as ToolRunContext
      await expect(definitions.find(tool => tool.name === 'upload_attachment')?.execute({}, exec))
        .rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
      expect(getAccessToken).toHaveBeenCalledOnce()
    } finally { await ctx.fiber.dispose() }
  })

  it('rejects a missing current-turn attachment before requesting credentials', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const currentSession = await createDetachedSession(ctx, { id: SessionId('missing-upload-source') })
      currentSession.append('turn/start', { turn: 1 })
      const agent = mediaAgent(currentSession)
      const definitions: ToolDefinition[] = []
      const getAccessToken = vi.fn(async () => 'account-token')
      ctx.provide('tools', { register(definition: ToolDefinition) { definitions.push(definition); return () => {} } } as never)
      ctx.provide('subagents', { rootOf: () => agent } as never)
      ctx.provide('insightAccount', { getAccessToken } as never)
      ctx.provide('attachments', {} as never)
      ctx.provide('connection', { fetch: { register: () => () => {} } } as never)
      await apply(ctx, { serviceEnvironment: 'test', requestTimeoutMs: 15_000, ossTimeoutMs: 180_000,
        generationRequestTimeoutMs: 15_000, generationPollIntervalMs: 10_000, generationWatchTimeoutMs: 3_900_000 })
      const exec = { agent, callId: ToolCallId('call-1'), name: 'upload_attachment', arguments: {},
        signal: new AbortController().signal } as ToolRunContext
      await expect(definitions.find(tool => tool.name === 'upload_attachment')?.execute({}, exec))
        .rejects.toThrow('No user attachment is available in the current turn.')
      expect(getAccessToken).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
})
