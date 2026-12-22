import { clientBundle } from '../../client/tsdown.client.ts'

/** Build the standalone session sharing Host and Client entries. */
export default clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })
