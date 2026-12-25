/** Use the archive's public types without adding the vendored Next application to the desktop typecheck. */
import type { ComponentType } from 'react'
import type { OpenVideoEditorOptions } from '../../../node_modules/@insight/video-editor/src/types'
export * from '../../../node_modules/@insight/video-editor/src/types'
export declare const VideoEditorModal: ComponentType<OpenVideoEditorOptions>
