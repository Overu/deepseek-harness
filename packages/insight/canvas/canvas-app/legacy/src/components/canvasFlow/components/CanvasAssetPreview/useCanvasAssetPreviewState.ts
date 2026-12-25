import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { getAssetByFileUrl, type AssetByFileUrlDetail } from '@/api/asset';
import { useFlowStore } from '@/store/flowStore';
import { useFieldMapsFromModelsMap } from '@/components/Asset/hooks/useFieldMapsFromModelsMap';
import { parseSourceParam } from '@/components/Asset/AssetDetail/utils';
import type { SourceParamParsed } from '@/components/Asset/types';

export interface UseCanvasAssetPreviewStateProps {
  visible: boolean;
  nodeId: string;
  currentUrl: string;
}

interface DetailRequestState {
  key: string
  data: AssetByFileUrlDetail | null;
  loading: boolean;
}

export function useCanvasAssetPreviewState({ visible, nodeId, currentUrl }: UseCanvasAssetPreviewStateProps) {
  const canvasId = useFlowStore(s => s.canvasId);
  const modelsMap = useFlowStore(s => s.modelsMap);
  const { fieldChoicesMap, fieldLabelsMap } = useFieldMapsFromModelsMap(modelsMap);

  const [detailRequest, setDetailRequest] = useState<DetailRequestState>({ key: '', data: null, loading: false })
  const [expandedPromptIndices, setExpandedPromptIndices] = useState<Set<number>>(() => new Set());
  const fetchIdRef = useRef(0);
  const requestKey = JSON.stringify([canvasId, nodeId, currentUrl])
  const detailData = detailRequest.key === requestKey ? detailRequest.data : null
  const detailLoading = visible && Boolean(currentUrl) && (detailRequest.key !== requestKey || detailRequest.loading)

  useEffect(() => {
    if (!visible) return;
    setExpandedPromptIndices(() => new Set());
  }, [currentUrl, visible]);

  useEffect(() => {
    const fetchId = ++fetchIdRef.current;
    if (!visible || !currentUrl || !canvasId || !nodeId) {
      setDetailRequest({ key: requestKey, data: null, loading: false })
      return;
    }

    setDetailRequest({ key: requestKey, data: null, loading: true })

    getAssetByFileUrl({ fileUrl: currentUrl })
      .then((res: any) => {
        if (fetchId !== fetchIdRef.current) return;
        if (res?.code === 'SUCCESS' && res?.data) {
          setDetailRequest({ key: requestKey, data: res.data as AssetByFileUrlDetail, loading: false })
        } else {
          setDetailRequest({ key: requestKey, data: null, loading: false })
        }
      })
      .catch(() => {
        if (fetchId === fetchIdRef.current) {
          setDetailRequest({ key: requestKey, data: null, loading: false })
        }
      });
    return () => { fetchIdRef.current += 1 }
  }, [visible, currentUrl, canvasId, nodeId, requestKey])

  const sourceParam: SourceParamParsed | null = useMemo(() => {
    const raw = detailData?.sourceParam;
    return raw ? parseSourceParam(raw) : null;
  }, [detailData?.sourceParam]);

  const onTogglePromptExpand = useCallback((index: number) => {
    setExpandedPromptIndices(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  return {
    detailData,
    detailLoading,
    sourceParam,
    fieldChoicesMap,
    fieldLabelsMap,
    expandedPromptIndices,
    onTogglePromptExpand,
  };
}
