// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({ collaboration: {}, createEditorDebounce: (_id: string, fn: (value: number) => void) => Object.assign(fn, { cancel: () => {}, flush: fn }) }) }))
vi.mock('@/components/ui/slider', () => ({ Slider: ({ onValueChange }: { onValueChange?: (value: number[]) => void }) => createElement('button', { 'data-slider': true, onClick: (event: React.MouseEvent<HTMLButtonElement>) => onValueChange?.([Number(event.currentTarget.dataset.index ?? 1)]) }, 'slider') }))
import DurationSliderControl from '../legacy/src/components/canvasFlow/components/promptControl/DurationSliderControl'
import { GenSeniorParams } from '../legacy/src/components/canvasFlow/customNode/audio/SeniorParams'
import { AudioModelType, type MusicGenAudioNodeParams } from '../legacy/src/components/canvasFlow/customNode/audio/types'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => { act(() => root.unmount()); act(() => vi.runAllTimers()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const input = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
  const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
})

it('queues audio title and lyrics immediately for a quote', () => {
  const commit = vi.fn()
  const params: MusicGenAudioNodeParams = { model: 'fixture', modelType: AudioModelType.MUSIC_GEN, prompt: '', gen_count: 1, seniorParams: { title: 'old', lyrics: 'old', audioWeight: 0, instrumental: false, customMode: true, styleWeight: 0, vocalGender: 0, weirdnessConstraint: 0 } }
  act(() => root.render(createElement(GenSeniorParams, { nodeId: 'n', params, seniorParamsOption: [], instrumental: false, onSelectChange: commit })))
  input(container.querySelector('input')!, 'new title')
  input(container.querySelector('textarea')!, 'new lyrics')
  expect(commit.mock.calls).toEqual([['seniorParams', { title: 'new title' }], ['seniorParams', { lyrics: 'new lyrics' }]])
})

it('does not rewrite unsupported duration on mount and queues slider changes immediately', () => {
  const commit = vi.fn()
  const options = [3, 5].map(value => ({ value, label: String(value) }))
  act(() => root.render(createElement(DurationSliderControl, { nodeId: 'n', label: '时长', value: 4, options, onChange: commit })))
  expect(commit).not.toHaveBeenCalled()
  act(() => container.querySelector<HTMLButtonElement>('[data-slider]')!.click())
  expect(commit).toHaveBeenCalledExactlyOnceWith(5)
  act(() => root.render(null))
  expect(commit).toHaveBeenCalledOnce()
})

it('queues a return to the confirmed duration while the preceding choice is pending', () => {
  const commit = vi.fn()
  const options = [3, 5].map(value => ({ value, label: String(value) }))
  act(() => root.render(createElement(DurationSliderControl, { nodeId: 'n', label: '时长', value: 3, options, onChange: commit })))
  const slider = container.querySelector<HTMLButtonElement>('[data-slider]')!
  act(() => slider.click())
  slider.dataset.index = '0'
  act(() => slider.click())
  expect(commit.mock.calls).toEqual([[5], [3]])
})

it('blocks pointer and keyboard interactions with read-only model controls', async () => {
  const { default: ModelParamControls } = await import('../legacy/src/components/canvasFlow/components/promptControl/ModelParamControls')
  const commit = vi.fn()
  act(() => root.render(createElement(ModelParamControls, { readOnly: true, children: createElement('button', { onClick: commit }, 'model') })))
  const button = container.querySelector('button')!
  expect(button.closest('fieldset')?.disabled).toBe(true)
  act(() => button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
  expect(commit).not.toHaveBeenCalled()
  act(() => root.render(createElement(ModelParamControls, { readOnly: false, children: createElement('button', { onClick: commit }, 'model') })))
  act(() => container.querySelector('button')!.click())
  expect(commit).toHaveBeenCalledOnce()
})
