import type { ReactNode } from 'react'
import { ChevronsDown } from 'lucide-react'

interface UploadChoicesProps {
  type: string
  selected: boolean
  documentEntry?: boolean
  children: (choices: { local: ReactNode; library: ReactNode; localClass: string; libraryClass: string }) => ReactNode
}

/** Empty text and media nodes share the same baseline layout and hover states. */
export function UploadChoices({ type, selected, documentEntry, children }: UploadChoicesProps) {
  // 根据 type 确定显示的文本
  const getTips = () => {
    switch (type) {
      case 'audio':
        return {
          localEntry: '本地上传音频',
          localTip: '不能超过20M',
          assetEntry: '从资产库上传音频',
        }
      case 'video':
        return {
          localEntry: '本地上传视频',
          localTip: '不能超过200M',
          assetEntry: '从资产库上传视频',
        }
      case 'panoramaTool':
        return {
          localEntry: '本地上传全景图',
          localTip: '不能超过20M',
          assetEntry: '从资产库上传全景图',
        }
      case 'image':
        return {
          localEntry: '本地上传图片',
          localTip: '不能超过20M',
          assetEntry: '从资产库上传图片',
        }
      default:
        if (documentEntry) return { localEntry: '本地上传文档', localTip: '不能超过10M', assetEntry: '点击此处输入文本' }
        return {
          icon: 'icon-text',
          localEntry: '点击此处输入文本',
        }
    }
  }

  const tips = getTips()
  const typeText = (() => {
    if (type == 'image') return '图片'
    if (type == 'video') return '视频'
    if (type == 'audio') return '音频'
    if (type == 'text') return '文本'
    if (type == 'panoramaTool') return '全景图'
  })()

  const localClass = `peer group w-60 h-16 mb-4 pl-4 rounded-[10px] bg-white/10 flex items-center justify-between gap-3 cursor-pointer duration-200 ring-white ${selected ? 'opacity-20' : ''} hover:bg-white/20 hover:ring-2 hover:opacity-100`
  const libraryClass = `peer w-60 h-16 rounded-[10px] pl-4 bg-white/10 flex items-center justify-between gap-3 cursor-pointer duration-200 ring-white ${selected ? 'opacity-20' : ''} hover:bg-white/20 hover:ring-2 hover:opacity-100`
  const local = <>
    <div className={`iconfont text-3xl ${tips.icon ? tips.icon : 'icon-upload1'}`} />
    <div className='flex-1 border-l border-white/65 flex flex-col items-center justify-center'>
      <div className='text-base text-white'>{tips.localEntry}</div>
      <div className='hidden text-sm text-white/65 group-hover:block'>{tips.localTip}</div>
    </div>
  </>
  const library = <>
    <div className={`iconfont text-3xl ${documentEntry ? 'icon-text' : 'icon-folder-upload'}`} />
    <div className='flex-1 text-base text-white border-l border-white/65 text-center'>{tips.assetEntry}</div>
  </>
  return (
    <div className={'w-full h-full p-6 flex flex-col justify-between rounded-2xl gap-10'}>
      <div className='z-[1] flex-1 mb-8 w-full flex flex-col items-center justify-center'>
        {children({ local, library, localClass, libraryClass })}
        <div className='absolute bottom-6 left-0 right-0 peer-hover:opacity-20 flex items-center justify-center gap-2 duration-200'>
          <div className='text-white'>由此输入你的指令AI生成{typeText}</div>
          <ChevronsDown size={18} color='#fff' />
        </div>
      </div>
    </div>
  )
}
