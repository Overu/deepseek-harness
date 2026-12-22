/** Adapt only Chat's Markdown file resolver to the selected archive. */
import { createContext, useContext, useMemo } from 'react'
import { MarkdownDelegateProvider as DesktopProvider } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'

export * from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Each session owns its workspace path index, including subagents with overlapping filenames. */
export const ArchiveImages = createContext(undefined)

function pathKey(cwd, path) {
  const resolved = resolveWorkspacePath(cwd, path)
  return /^[A-Za-z]:[/\\]/u.test(resolved) ? resolved.replaceAll('\\', '/').toLowerCase() : resolved
}

/**
 * Match successful read_image results to recorded paths. A later read supersedes an earlier one.
 * @param log - One session's events and working directory.
 * @param images - Verified raster entries from the ZIP.
 * @param urls - Object URLs owned by this archive and released on disposal.
 * @returns A lookup for decoded Markdown destinations.
 */
export function archiveImageResolver({ header, events }, images, urls) {
  const reads = new Set()
  const paths = new Map()
  for (const event of events) {
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        if (block.type === 'tool-call' && block.name === 'read_image') reads.add(block.id)
      }
    }
    if (event.type !== 'tool/result') continue
    const { message, meta } = event.data
    if (!reads.delete(message.toolCallId) || message.isError || typeof meta?.path !== 'string') continue
    const key = pathKey(header.cwd, meta.path)
    const ref = message.content.find(block => block.type === 'image')?.attachment
    const image = images.get(ref?.attachmentId)
    if (image && image.type === ref.mediaType) paths.set(key, image)
    else paths.delete(key)
  }
  return (path) => {
    const image = paths.get(pathKey(header.cwd, path))
    if (!image) return undefined
    if (!urls.has(image)) urls.set(image, URL.createObjectURL(image))
    return urls.get(image)
  }
}

/**
 * Keep the native Markdown renderer, gallery and lightbox for archive-backed images.
 * @param props - Desktop Chat's Markdown callbacks and children.
 * @returns The native provider with an archive-first image lookup.
 */
export function MarkdownDelegateProvider({ fileImages, ...props }) {
  const lookup = useContext(ArchiveImages)
  const images = useMemo(() => fileImages && lookup ? {
    ...fileImages,
    resolve: path => lookup(path) ?? fileImages.resolve(path),
  } : fileImages, [fileImages, lookup])
  return <DesktopProvider {...props} fileImages={images} />
}
