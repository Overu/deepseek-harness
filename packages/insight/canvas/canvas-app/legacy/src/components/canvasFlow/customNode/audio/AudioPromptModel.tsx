import ModelParamControls from '../../components/promptControl/ModelParamControls'
import { Textarea } from '@/components/ui/textarea';
import InputParams from '../../components/promptControl/InputParams';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFlowStore } from '@/store/flowStore';
import CustomTabs from '../../components/common/CustomTabs';
import Selection from '../../components/promptControl/Selection';
import CombinedParamSelection from '../../components/promptControl/CombinedParamSelection'
import { NativePromptSend } from '../../components/promptControl/NativePromptSend'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import hooks from '../../hooks';
import { getChoiceFlag, getModelRow, isBasicNodePermissionBlocked, isChoiceUsable, isModelPermissionEnforced, isModelSelectable } from '../../utils/modelPermission'
import util from '../../utils/util';
import MusicStyleRecommendation from './MusicStyleRecommendation';
import ToneSelectorButton from './ToneSelectorButton';
import {
  type AudioNodeParams,
  type MusicStyleOption,
  type ModelType,
  type Model,
  type SeniorParamerter,
  type BaseParameter,
  type MusicCoverAudioNodeParams,
  type MusicGenAudioNodeParams,
} from './types';
import { isTTS, isMusicCover, isMusicGen, AudioModelType } from './types'
import { TtsSeniorParams, CoverSeniorParams, GenSeniorParams } from './SeniorParams';
import { useAutoResizeHeight } from '@/hooks/useAutoResizeHeight';
import { transformModelParams, appendStyle } from './utils';
import { buildMediaModelOptionMeta, classifyMediaModel, collectUnifiedModels, getMediaNodeUnavailableParamsTip, sortModelsCBA, type MediaModelOptionMetaMap } from '../../utils/mediaNodeModelUtil'

const { useGetNodeInput, usePromptModelCommon, useNodeCostQuery } = hooks;
const { getAudioModelTypeMismatchReason, creareDefaultParamsV2 } = util;
const TTS_IGNORE_CACHED_KEYS: string[] = [];
const PROMPT_PLACEHOLDER_MAP: Record<AudioModelType, string> = {
  [AudioModelType.TTS]: '请输入你的指令……',
  [AudioModelType.MUSIC_GEN]: '请在这里输入你的音乐需求......',
  [AudioModelType.MUSIC_COVER]: '描述你想要的音乐风格，请输入你的指令……',
}

interface PromptModelProps {
  isExcute: boolean;
  props: any;
  status: string;
  onChangePrompt: (value: string) => void;
  onSelectChange: (key: string, value: string | number | boolean | object) => void;
  onSend: () => void;
  onEnter?: () => void;
  onLeave?: () => void;
}

const AudioPromptModel = ({ isExcute, props, status, onChangePrompt, onSelectChange, onSend, onEnter = () => {}, onLeave = () => {} }: PromptModelProps) => {
  const { data, type, id } = props;
  const collaborative = !!getCanvasViewBinding()?.collaboration
  const params = data.params as AudioNodeParams; // TODO
  const { modelsMap, modelNodePermission } = useFlowStore(state => state);
  const modelTypes = modelsMap[type as keyof typeof modelsMap] as ModelType[]; // TODO
  const category = String(type);
  const edges = useFlowStore(state => state.edges);
  const nodes = useFlowStore(state => state.nodes);
  const { textMap, imageMap, mediaInputs, mediaByTypeCounts } = useGetNodeInput(id, nodes, edges)
  const nonTextInputs = mediaInputs;
  const audioInputs = mediaInputs.filter(item => item.kind === 'audio');
  const mediaByTypeCount = mediaByTypeCounts.images + mediaByTypeCounts.videos + mediaByTypeCounts.audios
  const textValues = useMemo(() => textMap.map(t => t.value), [textMap]);
  const previousNonTextInputCountRef = useRef(0);
  const [selectedStyleIds, setSelectedStyleIds] = useState<Record<string, number[]>>({});
  const [defaultNodeParam, setDefaultNodeParam] = useState<AudioNodeParams>(params);
  const [modelParam, setModelParam] = useState<Model[]>([]);
  const [modelOptionMeta, setModelOptionMeta] = useState<MediaModelOptionMetaMap>({});
  const [modelParamsOption, setModelParamsOption] = useState<BaseParameter[]>([]);
  const [seniorParamsOption, setSeniorParamsOption] = useState<SeniorParamerter[]>([]);
  const maxPrompt = useMemo(() => {
    const model = modelParam.find(item => item.value == params.model) || modelParam[0];
    return model?.maxPrompt;
  }, [modelParam, params.model]);

  const {
    prompt: editorValue,
    setPrompt: setEditorValue,
    allowSend: promptAllowSend,
    disabledReason,
    updateValue,
    debouncedUpdateValue,
    flushPrompt,
  } = usePromptModelCommon({
    nodeId: id,
    nodePrompt: params.prompt,
    model: params.model,
    status,
    hasExtraInputs: Boolean(textMap.length),
    inputTextsForLen: textValues,
    maxPrompt,
    onChangePrompt,
  });
  const editorRef = useAutoResizeHeight(editorValue);

  const applyAudioParamState = useCallback(
    (modelTypeOverride?: string, modelOverride?: string) => {
      const modelType = String(modelTypeOverride ?? params.modelType ?? '');
      const currentModelKey = modelOverride ?? params.model ?? '';
      const unifiedModels = collectUnifiedModels(modelsMap, type, modelType, currentModelKey);
      const classify = (modelKey: string) => classifyMediaModel(modelsMap, type, modelType, modelKey, modelNodePermission);
      const modelParam = sortModelsCBA(unifiedModels, classify);
      const modelOptionMeta = buildMediaModelOptionMeta(modelNodePermission, type, unifiedModels, modelType, modelsMap, type);
      setModelParam(modelParam as any);
      setModelOptionMeta(modelOptionMeta);
      const { params: modelParams, seniorParams } = transformModelParams(modelParam as any, currentModelKey);
      setModelParamsOption(modelParams);
      setSeniorParamsOption(seniorParams);
      setDefaultNodeParam({
        ...params,
        ...creareDefaultParamsV2(modelsMap, type, modelType, currentModelKey, modelNodePermission),
      });
    },
    [category, modelNodePermission, modelTypes, params.model, params.modelType]
  );

  const handleChange = useCallback(
    (key: string, value: string | number | boolean | object) => {
      if (data.modelParamsReadOnly === true) return
      if (key == 'modelType' && modelTypes && typeof value === 'string') {
        applyAudioParamState(value, params.model);
      } else if (key == 'model') {
        applyAudioParamState(params.modelType, String(value));
      }
      onSelectChange(key, value);
    },
    [applyAudioParamState, data.modelParamsReadOnly, onSelectChange],
  );

  useEffect(() => {
    const previousCount = previousNonTextInputCountRef.current;
    if (!collaborative && previousCount === 0 && mediaByTypeCount > 0 && params.modelType !== AudioModelType.MUSIC_COVER) handleChange('modelType', AudioModelType.MUSIC_COVER)
    previousNonTextInputCountRef.current = mediaByTypeCount
  }, [mediaByTypeCount, handleChange, params.modelType])

  const modelTypeTabs = useMemo(() => modelTypes.map(item => ({ key: item.value, label: item.label })), [modelTypes]);

  const findSeniorOption = useCallback((field: string) => seniorParamsOption.find(option => option.field === field), [modelParamsOption]);

  const durationSection = useMemo(() => {
    if (!isMusicGen(params)) return
    const model = modelTypes.find(mode => mode.value === params.modelType)?.params.find(item => item.value === params.model)
    const duration = model?.params.find(option => option.field === 'duration')
    if (!duration || !('choices' in duration)) return
    const options = duration.choices.filter(option =>
      isChoiceUsable(getChoiceFlag(modelNodePermission, category, params.model, duration.field, option.value)),
    )
    return { key: duration.field, label: duration.label, options, value: data.params.duration }
  }, [params, modelTypes, modelNodePermission, category])
  const durationTip =
    durationSection &&
    getMediaNodeUnavailableParamsTip(true, [{ key: durationSection.key, option: durationSection.options }], data.params)

  const permissionBlocked = useMemo(() => isBasicNodePermissionBlocked(modelNodePermission, category, data.params), [modelNodePermission, category, data.params]);
  const modelSelectable = useMemo(() => {
    if (!isModelPermissionEnforced(modelNodePermission)) return true;
    return modelParam.some(model => isModelSelectable(modelNodePermission, category, String(model.value)));
  }, [category, modelNodePermission, modelParam]);

  const voiceCustomizable = useMemo(() => {
    if (!isModelPermissionEnforced(modelNodePermission)) return true;
    const row = getModelRow(modelNodePermission, category, String(params.model || ''));
    return row ? row._voiceCustomizable : false;
  }, [modelNodePermission, category, params.model]);

  const renderConfig = useMemo(() => {
    if (isTTS(params) || isTTS(defaultNodeParam)) {
      return {
        instrumental: false,
        customMode: false,
      };
    }
    return {
      instrumental: params.seniorParams.instrumental ?? defaultNodeParam.seniorParams.instrumental,
      customMode: params.seniorParams.customMode ?? defaultNodeParam.seniorParams.customMode,
    };
  }, [params, defaultNodeParam]);

  const modelTypeMismatchTip = useMemo(
    () => getAudioModelTypeMismatchReason(String(params.modelType || ''), nonTextInputs.length, audioInputs.length),
    [audioInputs.length, nonTextInputs.length, params.modelType]
  );

  const seniorParamsMismatchTip = useMemo(() => {
    if (isTTS(params)) return undefined;

    if (renderConfig.customMode && !isTTS(params)) {
      const title = params.seniorParams.title;
      const lyrics = params.seniorParams.lyrics;

      if (!title || !title.trim()) {
        return '请输入歌曲标题';
      }
      if (!renderConfig.instrumental && (!lyrics || !lyrics.trim())) {
        return '请输入歌词';
      }
    }
    return undefined;
  }, [params, renderConfig]);

  const queryEnabled = !permissionBlocked && modelSelectable && !modelTypeMismatchTip && !durationTip
  const {
    data: cost,
    isFetching: pointLoading,
    isSuccess: pointSuccess,
    isError: pointError,
  } = useNodeCostQuery(id, data.params, queryEnabled, isTTS(params) ? TTS_IGNORE_CACHED_KEYS : undefined);
  const caculatePoint = cost?.caculatePoint ?? 0;
  const allowSend = promptAllowSend && queryEnabled && (collaborative || (pointSuccess && !pointLoading)) && !seniorParamsMismatchTip
  const sendDisabledReason = (modelTypeMismatchTip ?? durationTip ?? seniorParamsMismatchTip ?? disabledReason)

  const handleSend = () => {
    if (isExcute || !allowSend) return;
    flushPrompt();
    onSend();
  };

  useEffect(() => {
    if (modelTypes) {
      applyAudioParamState();
    }
  }, [applyAudioParamState, modelNodePermission, modelTypes, modelsMap, onSelectChange, params, type]);

  const handleStyleSelect = (item: MusicStyleOption) => {
    const nextValue = appendStyle(editorValue, item.value);
    const modelType = String(params.modelType || '');
    setEditorValue(nextValue);
    setSelectedStyleIds(current => ({ ...current, [modelType]: [...new Set([...(current[modelType] || []), item.id])] }));
    updateValue(nextValue);
  };

  const renderSelection = (field: string, params: MusicCoverAudioNodeParams | MusicGenAudioNodeParams, onChange: (v: unknown) => void) => {
    const option = findSeniorOption(field);
    if (!option) {
      return null;
    }
    const value = (params.seniorParams as Record<string, any>)[field] ?? option.default ?? '';
    return 'choices' in option ? <Selection options={option.choices} label={option.label} value={value} onChange={onChange} /> : null;
  };

  return (
    <div
      className='z-10 grid w-max min-w-[560px] grid-cols-[minmax(0,1fr)] select-none overflow-hidden rounded-2xl border border-outline-default dark:border-border bg-popover pt-4'
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className='px-4'>
        <ModelParamControls readOnly={data.modelParamsReadOnly === true}>
          <CustomTabs tabs={modelTypeTabs} activeKey={params.modelType} onChange={value => handleChange('modelType', value)} />
        </ModelParamControls>
        <InputParams nodeId={id} textMap={textMap} imageMap={imageMap} mediaMap={mediaInputs} />
        <div className='mb-4 min-h-24 min-w-0 [contain:inline-size]'>
          <Textarea
            ref={editorRef}
            value={editorValue}
            preventWheelZoom
            onKeyDown={event => event.stopPropagation()}
            onChange={event => {
              setEditorValue(event.target.value);
              debouncedUpdateValue(event.target.value);
            }}
            rows={4}
            placeholder={PROMPT_PLACEHOLDER_MAP[params.modelType] ?? PROMPT_PLACEHOLDER_MAP[AudioModelType.TTS]}
            className='nowheel resize-none border-none bg-transparent px-0 focus-visible:ring-0 focus-visible:ring-offset-0 [&::-webkit-scrollbar]:hidden'
          />
        </div>
        <div className='mb-4 flex items-center justify-between gap-2 nodrag'>
          <ModelParamControls readOnly={data.modelParamsReadOnly === true} className='flex min-w-0 items-center'>
            <Selection options={modelParam} label='模型' value={params.model} onChange={value => handleChange('model', value)} optionMeta={modelOptionMeta} />
            <div className='mx-1 my-2 h-5 w-px bg-neutral-control-active' />
            {isTTS(params) ? (
              <ToneSelectorButton voiceId={params.voiceId} allowCustomTone={voiceCustomizable} onSelectVoice={voiceId => handleChange('voiceId', voiceId)} />
            ) : (
              <>
                {durationSection && <CombinedParamSelection nodeId={id} sections={[durationSection]} onChange={handleChange} />}
                {renderSelection('instrumental', params, value => handleChange('seniorParams', { instrumental: value, lyrics: '' }))}
                {findSeniorOption('customMode') && <div className='mx-1 my-2 h-5 w-px bg-neutral-control-active' />}
                {renderSelection('customMode', params, value => handleChange('seniorParams', { customMode: value, title: '', lyrics: '' }))}
              </>
            )}
          </ModelParamControls>
          <div className='shrink-0'>
            <NativePromptSend
              collaborationQuoteEnabled={queryEnabled && !seniorParamsMismatchTip && !disabledReason && status !== 'running'}
              id={id}
              flushPrompt={flushPrompt}
              isExcute={isExcute}
              allowSend={allowSend}
              caculatePoint={caculatePoint}
              originalPoint={cost?.originalPoints}
              onClick={handleSend}
              disabledReason={sendDisabledReason}
              pointLoading={pointLoading || pointError}
            />
          </div>
        </div>
      </div>

      {isTTS(params) ? (
        <ModelParamControls readOnly={data.modelParamsReadOnly === true}>
          <TtsSeniorParams nodeId={id} params={params} seniorParamsOption={seniorParamsOption} onSelectChange={handleChange} />
        </ModelParamControls>
      ) : (
        <>
          <MusicStyleRecommendation selectedStyleIds={selectedStyleIds[String(params.modelType || '')] || []} onSelect={handleStyleSelect} />
          {renderConfig.customMode ? (
            <ModelParamControls readOnly={data.modelParamsReadOnly === true}>
              {isMusicCover(params) ? (
                <CoverSeniorParams
                  nodeId={id}
                  params={params}
                  instrumental={renderConfig.instrumental}
                  seniorParamsOption={seniorParamsOption}
                  onSelectChange={handleChange}
                />
              ) : (
                <GenSeniorParams
                  nodeId={id}
                  params={params}
                  instrumental={renderConfig.instrumental}
                  seniorParamsOption={seniorParamsOption}
                  onSelectChange={handleChange}
                />
              )}
            </ModelParamControls>
          ) : null}
        </>
      )}
    </div>
  );
};

export default memo(AudioPromptModel);
