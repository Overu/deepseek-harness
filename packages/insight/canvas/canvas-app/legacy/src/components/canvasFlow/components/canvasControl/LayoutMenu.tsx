import { Columns3, LayoutGrid, Rows3 } from 'lucide-react';
import type { Node } from '@xyflow/react';
import { cn } from '@/lib/utils';
import type { LayoutMode } from '../../utils/autoLayout'
import { useAutoLayoutMenu } from '../../hooks/useAutoLayoutMenu';

interface LayoutMenuProps {
  nodes: Node[] | undefined;
  disabled?: boolean
  onLayout?: (mode: LayoutMode) => void
}

/** 多选顶栏 / 组操作栏共用的「排列」菜单（宫格 / 纵向 / 横向） */
const LayoutMenu = ({ nodes, disabled, onLayout }: LayoutMenuProps) => {
  const { layoutMenuOpen, layoutMenuRef, toggleMenu, applyLayout } = useAutoLayoutMenu(nodes, onLayout)

  return (
    <div className='relative' ref={layoutMenuRef}>
      <button type="button" aria-label="排列" aria-expanded={layoutMenuOpen} disabled={disabled}
        onClick={toggleMenu}
        className={cn(
          'flex items-center gap-1.5 h-8 px-3 cursor-pointer rounded-lg transition-colors text-sm text-foreground whitespace-nowrap hover:bg-fill',
          layoutMenuOpen && 'bg-fill',
        )}
      >
        <LayoutGrid size={16} className='shrink-0' />
        <span>排列</span>
      </button>
      {layoutMenuOpen && !disabled && (
        <div className='absolute left-0 top-[calc(100%+8px)] z-20 min-w-[180px] rounded-xl border border-outline-default dark:border-border bg-fill p-1 shadow-[0_8px_24px_rgba(0,0,0,0.35)]'>
          <button type="button"
            onClick={() => applyLayout('vertical')}
            className='flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-foreground cursor-pointer transition-colors hover:bg-fill'
          >
            <Columns3 size={16} className='shrink-0' />
            <span>纵向排列</span>
          </button>
          <button type="button"
            onClick={() => applyLayout('horizontal')}
            className='flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-foreground cursor-pointer transition-colors hover:bg-fill'
          >
            <Rows3 size={16} className='shrink-0' />
            <span>横向排列</span>
          </button>
          <button type="button" onClick={() => applyLayout('grid')} className='flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-foreground cursor-pointer transition-colors hover:bg-fill'>
            <LayoutGrid size={16} className='shrink-0' />
            <span>宫格排列</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default LayoutMenu;
