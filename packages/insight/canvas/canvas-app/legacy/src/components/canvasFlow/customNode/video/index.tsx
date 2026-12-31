import { Handle, NodeToolbar, Position, NodeResizer, useUpdateNodeInternals } from '@xyflow/react';
import VideoPromptModel from './VideoPromptModel';
import NodeOperation from '../../components/nodeControl/NodeOperation';
import { useMediaResults } from '../../components/nodeControl/useMediaResults'
import ProductList from '../../components/nodeControl/ProductList';
import UploadModal from '../../components/uploadControl/UploadModal';
import UploadContent from '../../components/nodeControl/UploadContent';
import StatusOverlay from '../../components/nodeControl/StatusOverlay';
import NodeTitle from '../../components/nodeControl/NodeTitle';
import VideoPlayer from '@/components/common/fileControl/VideoPlayer';
import { useState, useMemo, useEffect, useRef, memo } from 'react';
import setting from '../../settings/setting';
import { useFlowStore } from '@/store/flowStore';
import util from '../../utils/util';
import hooks from '../../hooks';
import toolUtil from '../../utils/toolUtil';
import type { Handler } from '../../utils/type';
import { isNonGenerativeMedia } from '../../utils/type';
import { ChevronRight, ChevronLeft } from 'lucide-react';
import { createPortal } from 'react-dom';
import styles from './index.module.less';
import CanvasAssetPreview from '../../components/CanvasAssetPreview';
import ReadOnlyPromptGuard from '../../components/promptControl/ReadOnlyPromptGuard';
import type { CameraMovementParam } from './cameraMovementTypes';

import { applyMediaModelTypeChange } from '../../utils/mediaNodeModelUtil';
import { calculateAspectRatioNodeDimensions } from '../../utils/mediaDimensions';
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { SeedanceFormalControl } from '../../../../../../src/collaboration/SeedanceFormalControl'
import { PersonalSeedanceFormalControl } from '../../../../../../src/collaboration/PersonalSeedanceFormalControl'
import { CollaborationRunControls } from '../../../../../../src/collaboration/RunControls'

const nodeType = 'video';
// [media-node-model-unification] modelType 切换保留参数；同系列则同步切 model
const { resolveParamsOnModelChange, getSourceMap, buildMediaUploadNodeData, resolveVideoModelTypeOnInputChange, getVideoModelTypeMismatchReason } = util;
const { useVideoNodeDimensions, useNodeOperations, useNodeResizeObserver, useButtonScale, useHandleSend, useTopNodeToolbarVisible } = hooks;
const { handlersMap } = setting;
const { defaultWidth, defaultHeight, minHeight, minWidth, clearMentionTemplatesByCounts } = toolUtil;
const handlers = handlersMap[nodeType];

interface productItem {
  value: string;
}

const VideoNode = (props: any) => {
  const updateNodeInternals = useUpdateNodeInternals();
  const { data, id, selected, width, height, positionAbsoluteX, positionAbsoluteY } = props;
  const position = {
    x: positionAbsoluteX,
    y: positionAbsoluteY,
  };
  const { product, value, taskInfo, title, titleStyle, tempFile, time, type: contentType } = data;
  const { status, errorMsg } = taskInfo;
  const [isSingleExcute, setIsSingleExcute] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [showProduct, setShowProduct] = useState(false);
  const [focus, setFocus] = useState(false);
  const [allowLocal, setAllowLocal] = useState(true);
  const [displayValue, setDisplayValue] = useState<string | undefined>(value);
  const [displayProduct, setDisplayProduct] = useState<productItem[]>(Array.isArray(product) ? product : [])
  const nodeRef = useRef<any>(null);
  const isSelection = useFlowStore(state => state.isSelection);
  const modelsMap = useFlowStore(state => state.modelsMap);
  const { updateNode, updateNodeData } = useFlowStore(state => state.actions);
  const modelNodePermission = useFlowStore(state => state.modelNodePermission);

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
  const sharedFormal = !!collaboration && !!(data.params?.seedanceDraftSource || data.params?.draft_task_id)
  const confirmedNode = useFlowStore(state => state.nodes.find(node => node.id === id))
  const { isExcute, handleSend } = useHandleSend(id, setIsSingleExcute);
  useNodeResizeObserver(nodeRef, id, updateNodeInternals);
  const currentUrl = collaboration ? value : displayValue ?? value
  useVideoNodeDimensions(id, currentUrl, width, height, time);
  const buttonScale = useButtonScale();

  const actualWidth = useMemo(() => {
    return width || defaultWidth;
  }, [width]);
  const actualHeight = useMemo(() => {
    return height || defaultHeight;
  }, [height]);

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
    return !sharedFormal && !isSelection && selected && !isNonGenerativeMedia(contentType)
  }, [sharedFormal, isSelection, selected, contentType])

  // NodeResizer / NodeOperation 共用显隐：单选且未在编辑标题时显示；只读预览不展示操作栏与缩放
  const nodeControlVisible = useTopNodeToolbarVisible(!focus && !isSelection && selected, id)
  useEffect(() => {
    setDisplayValue(value);
  }, [value]);

  useEffect(() => {
    setDisplayProduct(Array.isArray(product) ? product : [])
  }, [product]);

  useEffect(() => {
    if (status === 'running') {
      setShowProduct(false);
    }
  }, [status]);

  useEffect(() => {
    // 单点执行时自动展开所有生成物
    if (isSingleExcute) {
      setIsSingleExcute(false);
      setShowProduct(true);
    }
  }, [value]);

  const prevMediaCountsRef = useRef<string | null>(null);

  useEffect(() => {
    if (collaboration || !promptModalVisible) {
      prevMediaCountsRef.current = null;
      return;
    }

    const syncInputMedia = () => {
      const { nodes, edges, actions, modelsMap: storeModelsMap } = useFlowStore.getState();
      const node = nodes.find(n => n.id === id);
      if (!node) return;

      const { images, videos, audios, mediaByTypeCounts } = getSourceMap(nodes, edges, id)
      const { images: imageTypeCount, videos: videoTypeCount, audios: audioTypeCount } = mediaByTypeCounts
      const countsKey = `${imageTypeCount}-${videoTypeCount}-${audioTypeCount}-${images.length}-${videos.length}-${audios.length}`
      if (prevMediaCountsRef.current !== null && prevMediaCountsRef.current === countsKey) return;
      prevMediaCountsRef.current = countsKey;

      const nodeData = node.data as typeof data;
      const { params } = nodeData;
      const newPrompt = clearMentionTemplatesByCounts(params.prompt, {
        图片: images.length,
        视频: videos.length,
        音频: audios.length,
      });
      const newModelType = resolveVideoModelTypeOnInputChange(imageTypeCount, videoTypeCount, audioTypeCount)
      const mismatch = getVideoModelTypeMismatchReason(String(params.modelType || ''), imageTypeCount, videoTypeCount > 0 || audioTypeCount > 0)
      const switchModel = nodeData.modelParamsReadOnly !== true && mismatch && newModelType !== params.modelType
      if (!switchModel && newPrompt === params.prompt) return;

      let nextParams = { ...params };
      if (switchModel) {
        nextParams = applyMediaModelTypeChange(storeModelsMap, nodeType, newModelType, params);
        if (params.cameraMovement) nextParams.cameraMovement = params.cameraMovement;
      }
      nextParams.prompt = newPrompt;
      actions.updateNodeData(id, { ...nodeData, params: nextParams }, true);
    };

    syncInputMedia();
    return useFlowStore.subscribe((state, prev) => {
      if (state.nodes !== prev.nodes || state.edges !== prev.edges) syncInputMedia();
    });
  }, [promptModalVisible, id, collaboration])

  const getEmptyNodeAspectRatioDimensions = (aspectRatio: string) => {
    if (value || tempFile) return null;

    return calculateAspectRatioNodeDimensions(aspectRatio, actualWidth, actualHeight);
  };

  const getUpdatedAspectRatioDimensions = (params: any) => {
    if (params.aspect_ratio === data.params.aspect_ratio) return null;
    return getEmptyNodeAspectRatioDimensions(String(params.aspect_ratio || ''));
  };

  const updateNodeParams = (params: any, ignore = false) => {
    const dimensions = getUpdatedAspectRatioDimensions(params);
    updateNode(
      id,
      {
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
      },
      !ignore
    );
  };

  const handleSelectChange = (key: string, value: string | number | boolean | CameraMovementParam, ignore?: boolean) => {
    if (data.modelParamsReadOnly === true) return
    if (collaboration) return handleNativeSelectChange(key, value)
    let params = { ...data.params };
    if (key === 'modelType') {
      params = applyMediaModelTypeChange(modelsMap, nodeType, String(value), data.params);
      params.prompt = data.params.prompt;
      if (data.params.cameraMovement) {
        params.cameraMovement = data.params.cameraMovement;
      }
    } else if (key === 'model') {
      params = resolveParamsOnModelChange(modelsMap, nodeType, String(value), data.params, modelNodePermission);
    } else {
      params[key] = value;
    }
    updateNodeParams(params, ignore);
  };

  const handleCascadeChange = (changeParams: Record<string, string>) => {
    if (data.modelParamsReadOnly === true) return
    if (collaboration) return handleNativeCascadeChange(changeParams)
    updateNodeParams({ ...data.params, ...changeParams });
  };

  const handleUploadSuccess = (url: string) => {
    updateNodeData(id, buildMediaUploadNodeData(data, url), tempFile ? false : true);
    setModalVisible(false);
  };

  const handleOpenModal = (type?: string) => {
    if (type === 'all') {
      setAllowLocal(true);
    } else {
      setAllowLocal(false);
    }
    setModalVisible(true);
  };

  const toggoleProduct = () => {
    setShowProduct(!showProduct);
  };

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
        return <Handle type={item.type} position={item.position} id={item.id} style={item.style} key={item.id} />;
      })}
      {currentUrl && !tempFile ? (
        <div className='relative border border-white/25 rounded-2xl w-full h-full'>
          <VideoPlayer url={currentUrl} pauseWhileRunning={status === 'running'} playOnHover onPreview={() => setPreviewVisible(true)}></VideoPlayer>
          {previewUrls.length > 1 ? (
            <div
              className='nodrag absolute top-2 right-2 bg-black/45 text-white text-sm rounded-lg cursor-pointer w-20 h-8 flex items-center justify-center gap-2'
              onClick={toggoleProduct}
              style={{ transform: `scale(${buttonScale})`, transformOrigin: 'top right' }}
            >
              <div>{showProduct ? '收起' : '展开'}</div>
              <div>{previewUrls.length}</div>
              {showProduct ? <ChevronLeft size={16}></ChevronLeft> : <ChevronRight size={16}></ChevronRight>}
            </div>
          ) : null}
          {showProduct && otherProduct.length > 0 && (
            <ProductList type={nodeType} width={actualWidth} height={actualHeight} list={otherProduct} previewUrls={previewUrls} nodeId={id} canSet={canSet && status !== 'running'} onSet={handleSet}></ProductList>
          )}
        </div>
      ) : (
        <div className={styles.video}>
          <UploadContent type={nodeType} nodeId={id} selected={selected} tempFile={tempFile} onClick={() => handleOpenModal()} onOk={handleUploadSuccess}></UploadContent>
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
      {collaboration && status !== 'running' && <SeedanceFormalControl nodeId={id} view={collaboration} />}
      {!collaboration && status !== 'running' && <PersonalSeedanceFormalControl nodeId={id} url={currentUrl} />}
      {collaboration && sharedFormal && !currentUrl && status !== 'running' && confirmedNode && <NodeToolbar nodeId={id} isVisible position={Position.Right} align='start'>
        <CollaborationRunControls view={collaboration} node={confirmedNode}
          renderTrigger={(enabled, busy, quote) => <button type='button' disabled={!enabled || busy} onClick={quote}
            className='nodrag rounded bg-black/70 px-2 py-1 text-xs text-white disabled:opacity-50'>生成正片</button>} />
      </NodeToolbar>}
      <StatusOverlay status={status} errorMsg={errorMsg} type={nodeType} id={id} />
      <NodeToolbar isVisible={nodeControlVisible} position={Position.Top} align='center' offset={36}>
        <NodeOperation
          type={nodeType}
          nodeId={id}
          url={currentUrl}
          status={status}
          onPreview={() => setPreviewVisible(true)}
          previewUrls={previewUrls}
          contentType={contentType}
          onAddNextTool={toolType => handleAddNextNode(nodeType, toolType, position)}
          onUpload={() => handleOpenModal('all')}
          onCopy={handleCopy}
          onDelete={handleDelete}
        ></NodeOperation>
      </NodeToolbar>
      {promptModalVisible && (
        <NodeToolbar isVisible={promptModalVisible} position={Position.Bottom} align='center'>
          <ReadOnlyPromptGuard nodeId={id}>
            <VideoPromptModel
              isExcute={isExcute}
              props={props}
              status={status}
              onChangePrompt={handleChangePrompt}
              onSelectChange={handleSelectChange}
              onCascadeChange={handleCascadeChange}
              onSend={handleSend}
            ></VideoPromptModel>
          </ReadOnlyPromptGuard>
        </NodeToolbar>
      )}
      {!collaboration && modalVisible &&
        createPortal(
          <UploadModal
            accept={nodeType}
            allowLocal={allowLocal}
            maxSize={200}
            nodeId={id}
            visible={modalVisible}
            onCancel={() => setModalVisible(false)}
            onOk={handleUploadSuccess}
          ></UploadModal>,
          document.body
        )}
      {previewVisible && createPortal(<CanvasAssetPreview visible={previewVisible} nodeId={id} urls={previewUrls} onClose={() => setPreviewVisible(false)} />, document.body)}
    </div>
  );
};

export default memo(VideoNode);
