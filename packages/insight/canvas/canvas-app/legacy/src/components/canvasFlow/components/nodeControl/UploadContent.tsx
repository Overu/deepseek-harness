import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { CollaborationUpload } from '../../../../../../src/collaboration/CollaborationUpload'
import { CollaborationLibraryPicker } from '../../../../../../src/collaboration/LibraryPicker'
import { useFlowStore } from '@/store/flowStore'
import { UploadChoices } from './UploadChoices'
import fileUtil from '@/utils/file';
import useFileUpload from '@/hooks/useFileUpload';
import UploadPreview from '@/components/common/fileControl/UploadPreview';

const { convertToHtmlAccept } = fileUtil;

/** 上传校验使用的媒体类型（工具节点 UI type 需映射到 image/video/audio） */
const resolveUploadMediaType = (type: string) => {
  if (type === 'panoramaTool') return 'image';
  return type;
};

interface UploadContentProps {
  type: string;
  selected: boolean;
  nodeId?: string;
  tempFile?: File;
  onOk?: (url: string, meta?: { file: File; preview?: string }) => void;
  onClick: () => void;
}

const PersonalUpload = ({ type, selected, nodeId, tempFile, onOk = () => {}, onClick }: UploadContentProps) => {
  const uploadMediaType = resolveUploadMediaType(type);
  const { mediaFile, fileInputRef, acceptConfig, handleInputChange, handleDelete, handleRetry, triggerFileInput } = useFileUpload({
    type: uploadMediaType,
    onUploadSuccess: onOk,
    tempFile,
    assetLibrarySync: nodeId ? { nodeId } : undefined,
  });

  const handleClick = () => {
    if (type == 'text') {
      onClick();
    } else if (!mediaFile && fileInputRef.current) {
      triggerFileInput();
    }
  };

  return (
    <div className='w-full h-full'>
      <input ref={fileInputRef} type='file' accept={convertToHtmlAccept(acceptConfig.accept)} onChange={handleInputChange} className='hidden' />
      {mediaFile ? (
        <div className='w-full h-full flex items-center justify-center bg-black rounded-2xl'>
          <UploadPreview mediaFile={mediaFile} onDelete={handleDelete} onRetry={handleRetry} />
        </div>
      ) : (
        <UploadEntries type={type} selected={selected} onLocal={handleClick} onClick={onClick} />
      )}
    </div>
  );
};

function UploadEntries({ type, selected, nodeId, onLocal, onClick }: UploadContentProps & { onLocal?: () => void }) {
  const view = type === 'text' ? undefined : getCanvasViewBinding()?.collaboration
  const node = useFlowStore(state => view ? state.nodes.find(item => item.id === nodeId) : undefined)
  if (view && (!node || node.data.type === 'tool' || ('editable' in node && node.editable === false))) return null
  const sharedClass = ' nodrag disabled:pointer-events-none'
  return <UploadChoices type={type} selected={selected}>
    {({ local, library, localClass, libraryClass }) => view && node ? <>
      <CollaborationUpload view={view} node={node} className={localClass + sharedClass}>{local}</CollaborationUpload>
      <CollaborationLibraryPicker view={view} node={node} className={libraryClass + sharedClass}>{library}</CollaborationLibraryPicker>
    </> : <>
      <div className={localClass} onClick={onLocal}>{local}</div>
      {type !== 'text' && <div className={libraryClass} onClick={onClick}>{library}</div>}
    </>}
  </UploadChoices>
}

export default function UploadContent(props: UploadContentProps) {
  if (props.type === 'text') return <UploadEntries {...props} onLocal={props.onClick} />
  return getCanvasViewBinding()?.collaboration ? <UploadEntries {...props} /> : <PersonalUpload {...props} />
}
