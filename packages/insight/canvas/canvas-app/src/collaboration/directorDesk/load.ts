import type { DirectorDeskModule } from './types'

/** Load the original director editor and its styles only when requested. */
export async function loadDirectorDesk(): Promise<DirectorDeskModule> {
  await import('@insight/director-desk/styles.css')
  return import('@insight/director-desk')
}
