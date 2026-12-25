// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { CollaborativeLocalUpload } from '../legacy/src/components/canvasFlow/components/uploadControl/LocalUpload'

it('uses the native drop area for one collaborative upload and blocks a second while busy', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onFile = vi.fn()
  const render = (uploading: boolean) => root.render(createElement(CollaborativeLocalUpload, { accept: 'image', maxSize: 20, uploading, onFile }))
  const file = new File(['content'], 'image.png', { type: 'image/png' })
  try {
    await act(async () => render(false))
    expect(host.textContent).toContain('点击或拖拽文件到此区域上传')
    const area = host.querySelector('input')!.nextElementSibling!
    const drop = () => { const event = new Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } }); area.dispatchEvent(event) }
    await act(async () => drop())
    expect(onFile).toHaveBeenCalledExactlyOnceWith(file)
    await act(async () => render(true))
    await act(async () => drop())
    expect(onFile).toHaveBeenCalledOnce()
    expect(host.textContent).toContain('正在上传素材')
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})
