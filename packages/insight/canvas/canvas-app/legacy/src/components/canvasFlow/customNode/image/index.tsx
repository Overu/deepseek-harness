import { Handle, NodeToolbar, Position, NodeResizer, useUpdateNodeInternals } from '@xyflow/react'
import PromptModel from './ImagePromptModel'
import NodeOperation from '../../components/nodeControl/NodeOperation'
import { useMediaResults } from '../../components/nodeControl/useMediaResults'
import ProductList from '../../components/nodeControl/ProductList'
import UploadModal from '../../components/uploadControl/UploadModal'
import UploadContent from '../../components/nodeControl/UploadContent'
import StatusOverlay from '../../components/nodeControl/StatusOverlay'
import NodeTitle from '../../components/nodeControl/NodeTitle'
import { useState, useMemo, useEffect, useRef, memo } from 'react'
import setting from '../../settings/setting'
import { useFlowStore } from '@/store/flowStore'
import util from '../../utils/util'
import hooks from '../../hooks'
import toolUtil from '../../utils/toolUtil'
import type { Handler } from '../../utils/type'
import { isNonGenerativeMedia } from '../../utils/type'
import { ChevronRight, ChevronLeft } from 'lucide-react'
import { createPortal } from 'react-dom'
import styles from './index.module.less'
import { isCanvasGifUrl, isCanvasImageLayerOutput, readCanvasNodePsdPreview } from '@/utils/imageLayerPsd'
import { isSvgImageUrl } from '@/utils'
import CanvasAssetPreview from '../../components/CanvasAssetPreview'
import ReadOnlyPromptGuard from '../../components/promptControl/ReadOnlyPromptGuard'
import { useImageLocalPreview, type UploadSuccessMeta } from './useImageLocalPreview'
import { PsdCoverPreview } from './PsdCoverPreview'
import { runGridCrop } from '../../../../../../src/collaboration/gridCrop'
import { collaborationMessage } from '../../../../../../src/collaboration/error-message'
import GridCropMenu from './GridCropMenu'
import { cropAndUploadGridImage, isGridCropAbortError } from './gridCropImage'
import { buildGridCropNodes } from './gridCropNodes'
import { toast } from 'sonner'
import { addAssetList } from '@/api/asset'

import { applyMediaModelTypeChange } from '../../utils/mediaNodeModelUtil'
import { calculateAspectRatioNodeDimensions } from '../../utils/mediaDimensions'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'

const nodeType = 'image'
// [media-node-model-unification] modelType 切换保留参数；同系列则同步切 model
const { resolveParamsOnModelChange, buildMediaUploadNodeData, getSourceMap, transformImageType, getImageModelTypeMismatchReason } = util
const { defaultWidth, defaultHeight, minHeight, minWidth, clearTemplatesByValue } = toolUtil
const { useImageNodeDimensions, useNodeOperations, useNodeResizeObserver, useButtonScale, useHandleSend, useTopNodeToolbarVisible } = hooks
const { handlersMap } = setting
const handlers = handlersMap[nodeType]
const pendingImageLoadCallbacks = new Set<() => void>()
let imageLoadTimer: ReturnType<typeof setTimeout> | null = null

const isSafariBrowser = () => typeof navigator !== 'undefined' && /safari/i.test(navigator.userAgent) && !/chrome|chromium|crios|fxios|android/i.test(navigator.userAgent)
const getImageLoadBatchSize = () => (isSafariBrowser() ? 2 : 8)
const getImageLoadBatchDelay = () => (isSafariBrowser() ? 220 : 80)
const getImageLoadInitialDelay = () => (isSafariBrowser() ? 600 : 0)

const scheduleImageLoadBatch = () => {
  if (imageLoadTimer || pendingImageLoadCallbacks.size === 0) return

  imageLoadTimer = setTimeout(() => {
    imageLoadTimer = null
    const callbacks = Array.from(pendingImageLoadCallbacks).slice(0, getImageLoadBatchSize())
    callbacks.forEach((callback) => {
      if (!pendingImageLoadCallbacks.delete(callback)) return
      callback()
    })
    scheduleImageLoadBatch()
  }, getImageLoadBatchDelay())
}

const requestImageLoad = (callback: () => void) => {
  let enqueueTimer: ReturnType<typeof setTimeout> | null = null
  const enqueue = () => {
    enqueueTimer = null
    pendingImageLoadCallbacks.add(callback)
    scheduleImageLoadBatch()
  }

  const initialDelay = getImageLoadInitialDelay()
  if (initialDelay > 0) {
    enqueueTimer = setTimeout(enqueue, initialDelay)
  } else {
    enqueue()
  }

  return () => {
    if (enqueueTimer) clearTimeout(enqueueTimer)
    pendingImageLoadCallbacks.delete(callback)
  }
}

interface productItem {
  value: string
}

const ImageNode = (props: any) => {
  const updateNodeInternals = useUpdateNodeInternals()
  const { data, id, selected, width, height, positionAbsoluteX, positionAbsoluteY } = props
  const position = {
    x: positionAbsoluteX,
    y: positionAbsoluteY,
  }
  const { product, value, taskInfo, title, titleStyle, tempFile, time, type: contentType } = data
  const { status, errorMsg } = taskInfo
  const [isSingleExcute, setIsSingleExcute] = useState(false)
  const [modalVisible, setModalVisible] = useState(false)
  const [previewVisible, setPreviewVisible] = useState(false)
  const [showProduct, setShowProduct] = useState(false)
  const [focus, setFocus] = useState(false)
  const [allowLocal, setAllowLocal] = useState(true)
  const [displayValue, setDisplayValue] = useState<string | undefined>(value)
  const [previousValue, setPreviousValue] = useState<string | undefined>(value)
  if (previousValue !== value) {
    setPreviousValue(value)
    setDisplayValue(value)
  }
  const [displayProduct, setDisplayProduct] = useState<productItem[]>(Array.isArray(product) ? product : [])
  const [shouldLoadImage, setShouldLoadImage] = useState(false)
  const [isGridCropping, setIsGridCropping] = useState(false)
  const nodeRef = useRef<any>(null)
  const gridCropAbortControllerRef = useRef<AbortController | null>(null)
  const isSelection = useFlowStore(state => state.isSelection)
  const modelsMap = useFlowStore(state => state.modelsMap)
  const canvasId = useFlowStore(state => state.canvasId)
  const { updateNode, updateNodeData } = useFlowStore(state => state.actions)
  const modelNodePermission = useFlowStore(state => state.modelNodePermission)
  const {
    handleCopy,
    handleDelete,
    handleEdit,
    handleChangePrompt,
    handleChangeTitleStyle,
    handleAddNextNode,
    handleNativeSelectChange,
    handleCascadeChange: handleNativeCascadeChange,
  } = useNodeOperations(id, data)
  const collaboration = getCanvasViewBinding()?.collaboration
  const { isExcute, handleSend } = useHandleSend(id, setIsSingleExcute)
  useNodeResizeObserver(nodeRef, id, updateNodeInternals)

  const psd = useMemo(() => readCanvasNodePsdPreview(data), [data])
  const layerOutput = useMemo(() => isCanvasImageLayerOutput(data), [data])
  const imageUrl = collaboration ? value : displayValue ?? value
  const currentUrl = psd?.coverUrl ?? psd?.fileUrl ?? imageUrl
  const remoteUrl = psd ? psd.coverUrl : currentUrl
  const {
    localPreviewSrc, remoteSrc, remoteStatus, remoteAttempt, measureSrc, setLocalPreviewFromMeta, onRemoteLoad, onRemoteError,
  } = useImageLocalPreview({
    remoteUrl,
    enabled: true,
  })
  useImageNodeDimensions(id, measureSrc || '', width, height, time)
  const buttonScale = useButtonScale()

  const actualWidth = useMemo(() => {
    return width || defaultWidth
  }, [width])
  const actualHeight = useMemo(() => {
    return height || defaultHeight
  }, [height])

  const { otherProduct, previewUrls, canSet, handleSet } = useMediaResults(
    id,
    currentUrl,
    collaboration ? product : displayProduct,
    contentType,
    (url, results) => {
      setDisplayValue(url)
      setDisplayProduct(results)
      updateNodeData(id, { ...data, value: url, product: results })
    })

  const promptModalVisible = useMemo(() => {
    return !isSelection && selected && !isNonGenerativeMedia(contentType)
  }, [isSelection, selected, contentType])

  // NodeResizer / NodeOperation 共用显隐：单选且未在编辑标题时显示；只读预览不展示操作栏与缩放
  const nodeControlVisible = useTopNodeToolbarVisible(!focus && !isSelection && selected, id)
  const isSvgImage = useMemo(() => isSvgImageUrl(currentUrl || ''), [currentUrl])
  const formatBadge = useMemo(() => {
    if (psd) return 'PSD'
    if (isSvgImage) return 'SVG'
    if (isCanvasGifUrl(currentUrl)) return 'GIF'
  }, [psd, isSvgImage, currentUrl])
  const hasMultipleProduct = !psd && previewUrls.length > 1

  useEffect(
    () => () => {
      gridCropAbortControllerRef.current?.abort()
    },
    [],
  )

  const prevImageCountRef = useRef<string | null>(null)

  useEffect(() => {
    if (collaboration || !promptModalVisible) {
      prevImageCountRef.current = null
      return
    }

    const syncInputMedia = () => {
      const { nodes, edges, actions, modelsMap: storeModelsMap } = useFlowStore.getState()
      const node = nodes.find(n => n.id === id)
      if (!node) return

      const { images, mediaByTypeCounts } = getSourceMap(nodes, edges, id)
      const imageTypeCount = mediaByTypeCounts.images
      const countKey = `${imageTypeCount}-${images.length}`
      if (prevImageCountRef.current !== null && prevImageCountRef.current === countKey) return
      prevImageCountRef.current = countKey

      const nodeData = node.data as typeof data
      const { params } = nodeData
      const newPrompt = clearTemplatesByValue(params.prompt, images.length)
      const newModelType = transformImageType(imageTypeCount)
      const mismatch = getImageModelTypeMismatchReason(String(params.modelType || ''), imageTypeCount)
      const switchModel = nodeData.modelParamsReadOnly !== true && mismatch && newModelType !== params.modelType
      if (!switchModel && newPrompt === params.prompt) return

      let nextParams = { ...params }
      if (switchModel) {
        nextParams = applyMediaModelTypeChange(storeModelsMap, nodeType, newModelType, params)
        if (params.cameraControl) nextParams.cameraControl = params.cameraControl
      }
      nextParams.prompt = newPrompt
      actions.updateNodeData(id, { ...nodeData, params: nextParams }, true)
    }

    syncInputMedia()
    return useFlowStore.subscribe((state, prev) => {
      if (state.nodes !== prev.nodes || state.edges !== prev.edges) syncInputMedia()
    })
  }, [promptModalVisible, id, collaboration])

  useEffect(() => {
    setDisplayProduct(Array.isArray(product) ? product : [])
  }, [product])

  useEffect(() => {
    if (status === 'running') {
      setShowProduct(false)
    }
  }, [status])

  useEffect(() => {
    if (!currentUrl || tempFile) {
      setShouldLoadImage(false)
      return
    }

    if (shouldLoadImage) return

    if (selected) {
      setShouldLoadImage(true)
      return
    }

    let cancelPendingLoad: (() => void) | undefined
    const queueImageLoad = () => {
      if (cancelPendingLoad) return
      cancelPendingLoad = requestImageLoad(() => setShouldLoadImage(true))
    }

    const nodeElement = nodeRef.current
    if (!nodeElement || typeof IntersectionObserver === 'undefined') {
      queueImageLoad()
      return () => {
        cancelPendingLoad?.()
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(entry => entry.isIntersecting)) return
        queueImageLoad()
        observer.disconnect()
      },
      { rootMargin: '1000px' },
    )

    observer.observe(nodeElement)

    return () => {
      observer.disconnect()
      cancelPendingLoad?.()
    }
  }, [currentUrl, selected, tempFile, shouldLoadImage])

  useEffect(() => {
    // 单点执行时自动展开所有生成物
    if (isSingleExcute) {
      setIsSingleExcute(false)
      setShowProduct(true)
    }
  }, [value])

  const getEmptyNodeAspectRatioDimensions = (aspectRatio: string) => {
    if (value || tempFile) return null

    return calculateAspectRatioNodeDimensions(aspectRatio, actualWidth, actualHeight)
  }

  const getUpdatedAspectRatioDimensions = (params: any) => {
    if (params.aspect_ratio === data.params.aspect_ratio) return null
    return getEmptyNodeAspectRatioDimensions(String(params.aspect_ratio || ''))
  }

  const updateNodeParams = (params: any) => {
    const dimensions = getUpdatedAspectRatioDimensions(params)
    updateNode(id, {
      data: {
        ...data,
        params,
      },
      ...(dimensions
        ? {
          width: dimensions.width,
          height: dimensions.height,
          measured: dimensions.measured,
        }
        : {}),
    })
  }

  const handleSelectChange = (key: string, value: string | number | boolean) => {
    if (data.modelParamsReadOnly === true) return
    if (collaboration) return handleNativeSelectChange(key, value)
    let params = { ...data.params }
    if (key === 'modelType') {
      params = applyMediaModelTypeChange(modelsMap, nodeType, String(value), data.params)
      params.prompt = data.params.prompt
      // 切换模型类型保留相机控制参数但禁用
      if (data.params.cameraControl) {
        params.cameraControl = data.params.cameraControl
      }
    } else if (key === 'model') {
      params = resolveParamsOnModelChange(modelsMap, nodeType, String(value), data.params, modelNodePermission)
    } else {
      params[key] = value
    }
    updateNodeParams(params)
  }

  const handleCascadeChange = (changeParams: Record<string, string>) => {
    if (data.modelParamsReadOnly === true) return
    if (collaboration) return handleNativeCascadeChange(changeParams)
    updateNodeParams({ ...data.params, ...changeParams })
  }

  const handleUploadSuccess = (url: string, meta?: UploadSuccessMeta) => {
    // 上传成功后先用本地预览图占位，避免远端 URL 加载耗时导致空白
    setDisplayValue(url)
    setLocalPreviewFromMeta(url, meta)
    updateNodeData(id, buildMediaUploadNodeData(data, url), tempFile ? false : true)
    setModalVisible(false)
  }

  const handleOpenModal = (type?: string) => {
    if (type === 'all') {
      setAllowLocal(true)
    } else {
      setAllowLocal(false)
    }
    setModalVisible(true)
  }

  const toggoleProduct = () => {
    setShowProduct(!showProduct)
  }

  const handleGridCropSelect = async (columns: number, rows: number) => {
    if (isGridCropping || (columns === 1 && rows === 1)) return
    if (!currentUrl) {
      toast.error('请先添加图片素材')
      return
    }
    if (isSvgImage) {
      toast.error('SVG 图片暂不支持宫格裁切')
      return
    }
    if (!collaboration && useFlowStore.getState().readOnly) return

    const sourceUrl = currentUrl
    const controller = new AbortController()
    gridCropAbortControllerRef.current?.abort()
    gridCropAbortControllerRef.current = controller
    setIsGridCropping(true)

    try {
      if (collaboration) {
        await runGridCrop(collaboration, id, sourceUrl, columns, rows, controller.signal)
        toast.success(`已生成 ${columns * rows} 张裁切图片`)
        return
      }
      const crops = await cropAndUploadGridImage({
        url: sourceUrl,
        sourceNodeId: id,
        columns,
        rows,
        signal: controller.signal,
      })
      const latestState = useFlowStore.getState()
      const sourceNode = latestState.nodes.find(node => node.id === id)
      if (!sourceNode || sourceNode.data.value !== sourceUrl) {
        throw new Error('原图片已发生变化，请重新裁切')
      }
      await addAssetList(crops.map(({ url }) => ({ assetType: 1, fileUrl: url, canvasId: Number(canvasId), nodeId: id })))

      const nodes = buildGridCropNodes({
        crops,
        existingNodes: latestState.nodes,
        sourcePosition: position,
        sourceWidth: actualWidth,
        modelsMap: latestState.modelsMap,
        modelNodePermission: latestState.modelNodePermission,
      })

      await latestState.actions.addNode(nodes)
      toast.success(`已生成 ${crops.length} 张裁切图片`)
    } catch (error) {
      controller.abort()
      if (!isGridCropAbortError(error)) {
        toast.error(collaborationMessage(error))
      }
    } finally {
      if (gridCropAbortControllerRef.current === controller) {
        gridCropAbortControllerRef.current = null
        setIsGridCropping(false)
      }
    }
  }

  return (
    // 修改容器样式，使用动态计算的尺寸
    <div ref={nodeRef} className={`rounded-2xl relative hover:ring-2 ring-white/65 transition-all ${selected && 'ring-2'}`} style={{ width: actualWidth, height: actualHeight }}>
      <NodeResizer
        minWidth={value ? minWidth : defaultWidth}
        minHeight={minHeight}
        keepAspectRatio={true}
        isVisible={nodeControlVisible && !collaboration && data.dimensionMeta?.status !== 'pending'}
      />
      {handlers.map((item: Handler) => {
        return <Handle type={item.type} position={item.position} id={item.id} style={item.style} key={item.id} />
      })}
      {currentUrl && !tempFile ? (
        <div className='relative border border-white/25 rounded-2xl w-full h-full'>
          {psd && !psd.coverUrl ? (
            <button type='button' className='nodrag h-full w-full rounded-2xl bg-[#262626] text-white' onClick={() => setPreviewVisible(true)}>
              {shouldLoadImage ? <PsdCoverPreview fileUrl={psd.fileUrl} /> : '预览 PSD'}
            </button>
          ) : shouldLoadImage ? (
            <>
              <div className='absolute inset-0 rounded-2xl bg-[#262626]' />
              {localPreviewSrc && remoteStatus !== 'ready' ? (
                <img
                  src={localPreviewSrc}
                  decoding='async'
                  draggable={false}
                  onDoubleClick={() => setPreviewVisible(true)}
                  className={`absolute inset-0 rounded-2xl w-full h-full bg-[#262626] ${layerOutput ? 'object-contain' : ''}`}
                />
              ) : null}
              {remoteSrc ? (
                <img
                  key={`${remoteSrc}:${remoteAttempt}`}
                  src={remoteSrc}
                  loading={selected ? 'eager' : 'lazy'}
                  decoding='async'
                  draggable={false}
                  onLoad={onRemoteLoad}
                  onError={onRemoteError}
                  onDoubleClick={() => setPreviewVisible(true)}
                  className={`absolute inset-0 rounded-2xl w-full h-full bg-[#262626] ${layerOutput ? 'object-contain' : ''} ${remoteStatus === 'ready' ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                />
              ) : null}
            </>
          ) : (
            <div className='rounded-2xl w-full h-full bg-[#262626]' />
          )}
          {formatBadge ? (
            <div
              className={`absolute top-2 bg-black/45 text-white text-xs rounded-md px-2 h-6 flex items-center justify-center pointer-events-none ${
                hasMultipleProduct ? 'right-[5.5rem]' : 'right-2'
              }`}
              style={{ transform: `scale(${buttonScale})`, transformOrigin: 'top right' }}
            >
              {formatBadge}
            </div>
          ) : null}
          {hasMultipleProduct ? (
            <div
              className='nodrag absolute top-2 right-2 bg-black/45 text-white text-sm rounded-lg cursor-pointer w-20 h-8 flex items-center justify-center gap-2'
              onClick={toggoleProduct}
              style={{ transform: `scale(${buttonScale})`, transformOrigin: 'top right' }}
            >
              <div>{showProduct ? '收起' : '展开'}</div>
              <div>{previewUrls.length}</div>
              {showProduct ? <ChevronLeft size={14}></ChevronLeft> : <ChevronRight size={14}></ChevronRight>}
            </div>
          ) : null}
          {hasMultipleProduct && showProduct && (
            <ProductList type={nodeType} width={actualWidth} height={actualHeight} list={otherProduct} previewUrls={previewUrls} nodeId={id} canSet={canSet && status !== 'running'} onSet={handleSet}></ProductList>
          )}
        </div>
      ) : (
        <div className={styles.image}>
          <UploadContent
            type={nodeType}
            nodeId={id}
            selected={selected}
            tempFile={tempFile}
            onClick={() => handleOpenModal()}
            onOk={handleUploadSuccess}
          />
        </div>
      )}
      <NodeTitle
        name={title}
        nodeId={id}
        nodeType={nodeType}
        selected={selected}
        titleStyle={titleStyle}
        setTitleStyle={handleChangeTitleStyle}
        onEdit={handleEdit}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
      ></NodeTitle>
      <StatusOverlay status={status} errorMsg={errorMsg} type={nodeType} id={id} />
      {nodeControlVisible && (
        <NodeToolbar isVisible={nodeControlVisible} position={Position.Top} align='center' offset={36}>
          <NodeOperation
            type={nodeType}
            nodeId={id}
            url={currentUrl}
            onPreview={() => setPreviewVisible(true)}
            status={status}
            previewUrls={previewUrls}
            downloadFileInfo={psd ? { url: psd.fileUrl, filename: `${title?.trim().replace(/[<>:"/\\|?*]/g, '_').replace(/\.psd$/i, '') || '图像分层'}.psd` } : undefined}
            showTools={!psd || !!psd.coverUrl}
            contentType={contentType}
            onAddNextTool={(toolType) => {
              if (toolType === 'gridCrop') return
              handleAddNextNode(nodeType, toolType, position)
            }}
            renderToolItem={(tool, disabled) =>
              tool.type === 'gridCrop' ? <GridCropMenu tool={tool} onSelect={handleGridCropSelect} disabled={disabled || isGridCropping || status === 'running' || isSvgImage || !!psd} loading={isGridCropping} /> : undefined
            }
            onUpload={() => handleOpenModal('all')}
            onCopy={handleCopy}
            onDelete={handleDelete}
          ></NodeOperation>
        </NodeToolbar>
      )}
      {promptModalVisible && (
        <NodeToolbar isVisible={promptModalVisible} position={Position.Bottom} align='center'>
          <ReadOnlyPromptGuard nodeId={id}>
            <PromptModel
              isExcute={isExcute}
              status={status}
              props={props}
              onChangePrompt={handleChangePrompt}
              onSelectChange={handleSelectChange}
              onCascadeChange={handleCascadeChange}
              onSend={handleSend}
            ></PromptModel>
          </ReadOnlyPromptGuard>
        </NodeToolbar>
      )}
      {!collaboration && modalVisible &&
        createPortal(
          <UploadModal
            accept={nodeType}
            allowLocal={allowLocal}
            maxSize={20}
            nodeId={id}
            visible={modalVisible}
            onCancel={() => setModalVisible(false)}
            onOk={handleUploadSuccess}
          ></UploadModal>,
          document.body,
        )}
      {previewVisible &&
        createPortal(
          <CanvasAssetPreview
            psd={psd}
            visible={previewVisible}
            nodeId={id}
            urls={previewUrls}
            onClose={() => setPreviewVisible(false)}
          />,
          document.body,
        )}
    </div>
  )
}

export default memo(ImageNode)
