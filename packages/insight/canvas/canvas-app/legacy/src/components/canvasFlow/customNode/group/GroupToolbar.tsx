import { SelectionActions, selectionToolbarClass } from '../../components/canvasControl/SelectionActions'
import { getNonDeletableNodeIds } from '../../../../../../src/canvas-node-protection'
import { LoaderCircle, Play, Workflow } from 'lucide-react'
import hooks from '../../hooks';
import toolUtil from '../../utils/toolUtil';
import styles from './index.module.less';
import pointImage from '@/assets/images/point.png';
import { useFlowStore } from '@/store/flowStore';
import { useMemo } from 'react'
import { usePointStore } from '@/store/pointStore';
import { openDialog } from '@/components/globalDialog';
import CreatePersonalWorkflowDialog from '../../components/personalWorkflow/CreatePersonalWorkflowDialog';
import { buildPersonalWorkflowSubgraph } from '../../utils/personalWorkflow';
import Dialog from '../../components/common/Dialog';

const { useGroupPointCaculate, useDeleteSelection } = hooks;
const { getGroupAllChild } = toolUtil

interface GroupToolbarProps {
  id: string;
  status: string;
  onExecute: () => void;
  onUngroup: () => void;
}

const GroupToolbar: React.FC<GroupToolbarProps> = ({ id, status, onExecute, onUngroup }) => {
  const { setNeedPoint } = usePointStore(state => state.actions);
  const { deleteSelection, confirmDialog, closeConfirmDialog } = useDeleteSelection();
  const nodes = useFlowStore(state => state.nodes);
  const childNodes = useMemo(() => {
    return getGroupAllChild(nodes, id);
  }, [id, nodes]);
  const { point: caculatePoint, loading: pointLoading } = useGroupPointCaculate(childNodes || [], id);

  const handleExecute = () => {
    setNeedPoint(caculatePoint);
    onExecute();
  };

  const handleCreateWorkflow = () => {
    const state = useFlowStore.getState();
    const workflow = buildPersonalWorkflowSubgraph(state.nodes, state.edges, [id]);
    void openDialog(CreatePersonalWorkflowDialog, workflow).catch(() => undefined);
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    deleteSelection({ groupId: id });
  };

  const protectedGroup = useFlowStore(state => getNonDeletableNodeIds(state.nodes, state.edges).has(id))
  const group = nodes.find(node => node.id === id)
  return (
    <div className={selectionToolbarClass}>
      {status === 'running' ? (
        <div className={styles.interrupt_btn} onClick={onExecute}>
          <div className='absolute w-full h-full top-0 left-0 rounded-lg bg-fill duration-200 hover:bg-fill'></div>
          <div className='icon-termination iconfont text-lg'></div>
          <div className='text-sm'>中断执行</div>
        </div>
      ) : (
        <div className={styles.excute_btn} onClick={handleExecute}>
          <div className='absolute w-full h-full top-0 left-0 rounded-lg bg-fill duration-200 hover:bg-fill'></div>
          <div className='flex items-center gap-1'>
            <Play size={16} fill='white'></Play>
            <div className='text-sm'>开始执行</div>
          </div>
          <div className='flex items-center gap-1'>
            <img src={pointImage}></img>
            {pointLoading ? <LoaderCircle size={14} className='animate-spin' /> : <div>{caculatePoint}</div>}
          </div>
        </div>
      )}
      <button
        type='button'
        onClick={handleCreateWorkflow}
        className='flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm text-foreground transition-colors hover:bg-fill focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60'
      >
        <Workflow size={18} />
        <span>创建工作流</span>
      </button>
      <SelectionActions nodes={childNodes} onUngroup={!protectedGroup && group?.data.ungroupable !== false ? onUngroup : undefined}
        onDelete={protectedGroup ? undefined : handleDelete} />
      <Dialog confirmDialog={confirmDialog} closeConfirmDialog={closeConfirmDialog} />
    </div>
  );
};

export default GroupToolbar;
