import { createCanvasServiceRuntime as createRuntime } from './canvas-service'
import { createCanvasApi, createChannel } from './collaboration/transport'

/** The desktop service owns the authenticated transport independently of visible iframes. */
export const createCanvasServiceRuntime = () => createRuntime({ createCanvasApi, createChannel })
