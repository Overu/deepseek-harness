/** A local editor draft belongs to one account, canvas, node and exact input version. */
export interface PictureDraftScope {
  canvasId: string
  actorUserId: string
  environment: string
  inputKey: string
}

export function pictureDraftKey(scope: PictureDraftScope, nodeId: string, kind: 'inpaint' | 'extension', source: string) {
  return `dsh:canvas-picture-draft:v1:${JSON.stringify([scope.environment, scope.actorUserId, scope.canvasId, nodeId, kind, scope.inputKey, source])}`
}

/** Local storage failures are surfaced so users know the draft cannot be recovered. */
export function pictureDraft(storage: Storage, key: string) {
  return {
    read(): string | undefined { return storage.getItem(key) ?? undefined },
    write(value: string) { storage.setItem(key, value) },
    clear() { storage.removeItem(key) },
  }
}
