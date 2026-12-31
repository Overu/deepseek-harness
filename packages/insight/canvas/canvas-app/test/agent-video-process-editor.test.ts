// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { JsonObject } from '../src/collaboration/protocol'

vi.mock('@/components/ui/textarea', () => ({
  Textarea: (props: Record<string, unknown>) => createElement('textarea', props),
}))
vi.mock('@/components/canvasFlow/components/promptControl/Selection', () => ({
  default: ({
    label,
    options,
    onChange,
  }: {
    label: string
    options: Array<{ value: string | number }>
    onChange(value: string | number): void
  }) =>
    createElement('button', { type: 'button', 'data-label': label, onClick: () => onChange(options.at(-1)!.value) }, label),
}))
vi.mock('@/components/canvasFlow/components/promptControl/CombinedParamSelection', () => ({
  default: () => createElement('div', null, '组合参数'),
}))
import { VideoProcessEditor } from '../src/collaboration/videoProcess/VideoProcessEditor'

let root: ReturnType<typeof createRoot>
let container: HTMLDivElement
afterEach(async () => { if (root) await act(async () => root.unmount()); container?.remove(); vi.unstubAllGlobals() })

it('commits duration immediately through the existing selector', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const change = vi.fn()
  const params: JsonObject = { algorithmTaskType: 'async_video_extension_create', modelId: 'happywan',
    prompt: '', duration: 5, resolution: '720P' }
  await act(async () => root.render(createElement(VideoProcessEditor, { params, onChange: change })))
  await act(async () => container.querySelector<HTMLButtonElement>('[data-label=时长]')!.click())
  expect(change).toHaveBeenCalledExactlyOnceWith({ ...params, duration: 45 })
})

vi.mock('@/components/canvasFlow/components/promptControl/InputParams', () => ({ default: () => null }))
