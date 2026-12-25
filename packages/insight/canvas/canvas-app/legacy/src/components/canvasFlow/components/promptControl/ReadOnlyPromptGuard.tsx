import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { useFlowStore } from '@/store/flowStore';
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { canEditNativePrompt } from '../../../../../../src/collaboration/nativePromptPermission'

function isCopyableTarget(target: HTMLElement) {
  if (target.closest('[data-prompt-copyable]')) return true;
  if (target.closest('.ProseMirror')) return true;
  if (target.closest('textarea')) return true;
  return false;
}

function isCopyShortcut(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey)) return false;
  const key = event.key.toLowerCase();
  return key === 'c' || key === 'a';
}

interface ReadOnlyPromptGuardProps {
  children: ReactNode;
  nodeId?: string
}

const subscribeEmpty = () => () => {}
const emptyState = () => undefined

const ReadOnlyPromptGuard = ({ children, nodeId }: ReadOnlyPromptGuardProps) => {
  const readOnly = useFlowStore(state => state.readOnly)
  const view = getCanvasViewBinding()?.collaboration
  const state = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, view?.getState ?? emptyState, emptyState)
  const isPromptViewOnly = view ? !canEditNativePrompt(state, nodeId) : readOnly
  const containerRef = useRef<HTMLDivElement>(null);
  const [masks, setMasks] = useState<{ top: number; bottom: number } | null>(null);

  const blockIfNeeded = useCallback((event: SyntheticEvent) => {
    const target = event.target as HTMLElement;
    if (isCopyableTarget(target)) {
      if (event.type === 'keydown') {
        const keyboardEvent = event.nativeEvent as KeyboardEvent;
        if (!isCopyShortcut(keyboardEvent)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const blockMutation = useCallback((event: SyntheticEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }, [])

  useEffect(() => {
    if (!containerRef.current) return
    const textareas = containerRef.current.querySelectorAll('textarea');
    textareas.forEach(textarea => {
      textarea.readOnly = isPromptViewOnly
    });
  });

  useEffect(() => {
    if (!isPromptViewOnly || !containerRef.current) return;
    const container = containerRef.current;

    const updateMasks = () => {
      const editorEl = container.querySelector('.ProseMirror, textarea') as HTMLElement | null;
      if (!editorEl) {
        setMasks(null);
        return;
      }
      const containerRect = container.getBoundingClientRect();
      const editorRect = editorEl.getBoundingClientRect();
      setMasks({
        top: Math.max(0, editorRect.top - containerRect.top),
        bottom: Math.max(0, containerRect.bottom - editorRect.bottom),
      });
    };

    updateMasks();
    const observer = new ResizeObserver(updateMasks);
    observer.observe(container);
    const editorEl = container.querySelector('.ProseMirror, textarea');
    if (editorEl) observer.observe(editorEl);
    return () => observer.disconnect();
  }, [isPromptViewOnly]);

  if (!view && !isPromptViewOnly) {
    return <>{children}</>;
  }

  return (
    <div ref={containerRef} data-native-prompt={view && nodeId ? true : undefined} className='relative nodrag nopan nowheel' onPointerDownCapture={isPromptViewOnly ? blockIfNeeded : undefined} onClickCapture={isPromptViewOnly ? blockIfNeeded : undefined} onKeyDownCapture={isPromptViewOnly ? blockIfNeeded : undefined} onBeforeInputCapture={isPromptViewOnly ? blockMutation : undefined} onPasteCapture={isPromptViewOnly ? blockMutation : undefined} onCutCapture={isPromptViewOnly ? blockMutation : undefined} onDropCapture={isPromptViewOnly ? blockMutation : undefined}>
      {children}
      {isPromptViewOnly && masks && masks.top > 0 ? <div className='absolute inset-x-0 top-0 z-10' style={{ height: masks.top }} aria-hidden /> : null}
      {isPromptViewOnly && masks && masks.bottom > 0 ? <div className='absolute inset-x-0 bottom-0 z-10' style={{ height: masks.bottom }} aria-hidden /> : null}
    </div>
  );
};

export default ReadOnlyPromptGuard;
