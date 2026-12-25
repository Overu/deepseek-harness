declare module '@ve/core' {
  interface EditorManager {
    subscribe(listener: () => void): () => void
  }
  export interface EditorCoreInstance {
    project: EditorManager & { getActiveOrNull(): unknown; getIsLoading(): boolean }
    scenes: EditorManager & { getScenes(): unknown[] }
    timeline: EditorManager
    media: EditorManager & { getAssets(): unknown[] }
  }
  export const EditorCore: { getInstance(): EditorCoreInstance }
}
