import { useEffect, useMemo, useRef, useState } from 'react'
import { useEditorStore, type EditorParams } from './store/editorStore';
import { useLayerStore } from './store/layerStore';
import { useHistoryStore } from './store/historyStore';
import { useUIStore } from './store/uiStore';
import { useUploadStore } from './store/uploadStore';
import { CanvasStage } from './components/Canvas/CanvasStage';
import { EditorProvider } from './context/EditorContext';
import { EditorEngine } from './core/EditorEngine';
import { DEFAULT_WORKSPACE_HEIGHT, DEFAULT_WORKSPACE_WIDTH } from './core/constants';
import { UploadStatusToast } from './components/common/UploadStatusToast';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

export type EditorModalProps = EditorParams;
let activeEditor: symbol | undefined

export function EditorModal(props: EditorModalProps) {
  const initialPropsRef = useRef(props);
  const owner = useRef(Symbol('image-editor'))
  const [ready, setReady] = useState(false)
  const [occupied, setOccupied] = useState(false)
  const setParams = useEditorStore(state => state.setParams);

  useEffect(() => {
    if (activeEditor && activeEditor !== owner.current) {
      setOccupied(true)
      return
    }
    activeEditor = owner.current
    setParams(initialPropsRef.current);
    setReady(true)

    // 弹窗关闭 / 卸载时重置编辑器各类核心状态
    return () => {
      if (activeEditor !== owner.current) return
      activeEditor = undefined
      if (useEditorStore.getState().params === initialPropsRef.current) setParams({})
      useEditorStore.setState({
        isDirty: false,
        collaborationSaving: false,
        documentVersion: 0,
        layers: [],
        activeIds: [],
        zoom: 1,
        activeTool: 'select',
        brushSettings: { color: '#000000', width: 5, hardness: 100 },
      });
      useLayerStore.setState({
        layers: [],
        activeIds: [],
      });
      useHistoryStore.setState({
        canUndo: false,
        canRedo: false,
        undoCount: 0,
        redoCount: 0,
      });
      useUIStore.setState({
        zoom: 1,
        panelCollapsed: { layer: false, props: false, material: false },
        gridVisible: false,
        rulersVisible: false,
      });
      useUploadStore.setState({
        status: 'idle',
        message: '',
      });
    };
  }, [setParams]);

  const editorEngine = useMemo(() => {
    return EditorEngine.getInstance({
      workspaceWidth: DEFAULT_WORKSPACE_WIDTH,
      workspaceHeight: DEFAULT_WORKSPACE_HEIGHT,
    });
  }, []);

  return (
    <EditorProvider engine={editorEngine}>
      <Dialog open modal={false}>
        <DialogTitle>图片编辑器</DialogTitle>
        <DialogContent
          showCloseButton={false}
          className='h-screen w-screen max-w-none rounded-none border-none p-0 -mt-[1px]'
          onInteractOutside={e => e.preventDefault()}
          onEscapeKeyDown={e => e.preventDefault()}
        >
          {ready && <CanvasStage />}
          {occupied && <div role='alert'>已有图片编辑器打开，请先关闭原编辑器。<button type='button' onClick={props.onClose}>关闭</button></div>}
          <UploadStatusToast />
        </DialogContent>
      </Dialog>
    </EditorProvider>
  );
}

export default EditorModal;
