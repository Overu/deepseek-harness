import { request, type CustomResponse, type RequestConfig } from '../request'
import { CollaborationError } from './protocol'
import { getCanvasViewBinding, type CanvasViewBinding } from '../canvas-service-binding'
import type { AddAssetListItem, GetAssetByFileUrlParams } from '@/api/asset'

export interface ImageLayeringTaskData {
  modelId: string
  mode: 'PROMPT_LAYERING'
  imageUrlList: [string]
  resolution: string
  imageParam: { shortside: number; numLayers: 8 }
  prompt: string
  childNodeIds: [string]
}
export interface ImageLayeringTaskPsd {
  fileUrl: string
  coverUrl?: string
  width?: number
  height?: number
  layerCount?: number
}
export interface ImageLayeringTaskResult {
  taskId?: string
  status: string
  message?: string
  errInfo?: string
  versionNumber?: number | string
  result?: { imageList?: string[]; childNodeInfo?: Record<string, string>; psd?: ImageLayeringTaskPsd }
}
export interface ImageLayeringTaskListPage {
  records: Array<{ taskId?: string; nodeId: string; type: string; status?: string; inputParam?: { childNodeIds?: string[] } }>
  total: number
}

/** Bind each request to the canvas view and actor that initiated the operation. */
export function personalImageLayerApi(binding: CanvasViewBinding, actorUserId: string, environment: string, signal: AbortSignal) {
  if (!/^[1-9][0-9]*$/.test(actorUserId) || !['test', 'production'].includes(environment)) throw new CollaborationError('CONTEXT_GONE', '桌面账号信息无效，请重新登录')
  const active = () => getCanvasViewBinding() === binding
    && binding.store.getState().canvasId === binding.canvasId && !binding.collaboration
  const validVersion = (value: unknown): value is string | number =>
    typeof value === 'string' ? !!value.trim() && value.length <= 100 :
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  const options: RequestConfig = { signal, receiptMode: 'agent', silentError: true, headers: {
    'x-canvas-actor': actorUserId, 'x-canvas-environment': environment,
  } }
  const call = async <T>(path: string, body: unknown, extra?: RequestConfig): Promise<CustomResponse<T>> => {
    if (!active()) throw new CollaborationError('CONTEXT_GONE', '画布状态已变化，请重新打开')
    const response = await request<T>(path, body, { ...options, ...extra })
    if (!active()) throw new CollaborationError('CONTEXT_GONE', '画布状态已变化，请重新打开')
    return response
  }
  return {
    create: (data: { type: string; canvasId: string; nodeId: string; data: ImageLayeringTaskData }) =>
      call<{ taskId?: string; versionNumber?: string | number }>('game-ai-editor-center/api/v2/workflow/external-task', data),
    list: (canvasId: string, page: number, pageSize: number) =>
      call<ImageLayeringTaskListPage>('game-ai-editor-center/api/v2/workflow/external-task/list',
        { canvasId, type: 'IMAGE_LAYERING', page, pageSize }, { method: 'GET' }),
    query: (taskId: string) => binding.barrier.runPolling(
      () => call<ImageLayeringTaskResult>('game-ai-editor-center/api/v2/workflow/external-task/result', { taskId }),
      (response) => {
        const version = response.data?.versionNumber
        if (!active() || !validVersion(version)) return false
        binding.store.getState().actions.setVersionNumber(version)
        return true
      },
    ),
    canvas: (id: string) => binding.barrier.runPolling(
      () => call<{ data: string; versionNumber?: string | number }>('game-ai-editor-center/api/canvas/get', { id }),
      (response) => {
        const version = response.data?.versionNumber
        if (!active() || !validVersion(version)) return false
        binding.store.getState().actions.setVersionNumber(version)
        return true
      },
    ),
    asset: (data: GetAssetByFileUrlParams) =>
      call<{ id?: number; fileUrl?: string } | null>('material-server/asset/getByFileUrl', data),
    addAssets: (data: AddAssetListItem[]) => call<unknown>('material-server/asset/addList', data),
  }
}
