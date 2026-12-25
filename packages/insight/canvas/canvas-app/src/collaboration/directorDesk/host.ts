import type { DirectorDeskHost, DirectorDocument } from '@insight/director-desk'
import type { DirectorDeskModule, DirectorDeskProject } from './types'
import { url as defaultActorUrl } from './source.json'
import variantAssets from './variants.json'


const defaultStandingControls = { lArmStraddle: 24, rArmStraddle: 24, lElbowBend: 12, rElbowBend: 12, lKneeBend: 6, rKneeBend: 6 }

function createActor(name: string, modelUrl: string, variant?: string, initialScale = 1, armStraddle = 24) {
  const id = variant ? `insight-grab3d-director-mannequin-${variant}-v1` : 'insight-grab3d-director-mannequin-v1'
  return {
    id,
    name,
    file: `3d-builder/library/characters/${id}.glb`,
    modelUrl,
    description: 'Grab3D Wooden Mannequin · CC0 1.0',
    rig: 'mixamorig' as const,
    initialScale,
    initialPoseControls: { ...defaultStandingControls, lArmStraddle: armStraddle, rArmStraddle: armStraddle },
  }
}

type VariantAsset = { url?: string; sha256?: string }
const variantAssetConfig = variantAssets as Record<string, VariantAsset>
// 变体模型统一走 OSS（variants.json 配置）。
function resolveVariantUrl(variant: string) {
  return variantAssetConfig[variant]?.url?.trim() ?? ''
}

const defaultActor = createActor('默认角色', defaultActorUrl)
const actors = [
  createActor('男性', resolveVariantUrl('masculine'), 'masculine'),
  createActor('女性', resolveVariantUrl('feminine'), 'feminine'),
  createActor('高大', defaultActorUrl, 'tall', 1.12),
  createActor('儿童', resolveVariantUrl('child'), 'child'),
  createActor('健壮', resolveVariantUrl('broad'), 'broad', 1, 36),
  createActor('纤细', resolveVariantUrl('slim'), 'slim'),
]
const actorUrls = new Map(actors.map(actor => [actor.file, actor.modelUrl]))
actorUrls.set(defaultActor.file, defaultActor.modelUrl)
actorUrls.set('3d-builder/library/characters/insight-grab3d-director-mannequin-knee-sample-v1.glb', defaultActorUrl)
actorUrls.set('3d-builder/library/characters/insight-grab3d-director-mannequin-short-v1.glb', defaultActorUrl)

const legacyDefaultActorKey = '3d-builder/library/characters/insight-director-actor-v1.glb'
const topviewDefaultActorKey = '3d-builder/library/characters/a3d_char_30ec53c93eae4173946b38639691ebe0-d4ce3fb1.glb'

function isLegacyActorKey(key: unknown) {
  return key === topviewDefaultActorKey || key === legacyDefaultActorKey
}

export function getDirectorDeskDocumentId(canvasId: string, nodeId: string) {
  return JSON.stringify([canvasId, nodeId])
}

async function createDraft(module: DirectorDeskModule, id: string): Promise<DirectorDocument> {
  const { makeEmptyDraft } = module
  const draft = makeEmptyDraft('3D 导演台', 24, 120, {
    fov: 45,
    position: { x: 0, y: 1.8, z: 5 },
    rotation: { x: -Math.atan2(0.6, 5), y: 0, z: 0 },
    lookAt: { x: 0, y: 1.2, z: 0 },
  })
  draft.pippitAssetId = id
  draft.content.aspectRatio = '16:9'
  draft.content.nodes.push({
    id: 'character_1',
    type: 'character',
    name: defaultActor.name,
    visible: true,
    locked: false,
    transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    metadata: { assetId: defaultActor.id, modelUrl: defaultActor.file, rig: defaultActor.rig },
    character: {
      placeholder: false,
      gender: 'unknown',
      motionId: null,
      appearance: { color: '#aabfe1' },
      label: { showLabel: true, scale: 1, yOffset: 0 },
      animation: {
        mode: 'pose',
        posePresetId: 'stand',
        controlValues: { ...defaultStandingControls },
      },
    },
  })
  return draft
}

export function createDirectorDeskHost(
  module: DirectorDeskModule,
  initialProject: DirectorDeskProject | undefined,
  persist: (project: DirectorDeskProject) => Promise<void>,
) {
  let project = initialProject && structuredClone(initialProject)
  const host: DirectorDeskHost = {
    getNavigationHintDismissed: () => true,
    async loadDocument(id) {
      project ??= { document: await createDraft(module, id), curves: null }
      const document = structuredClone(project.document)
      document.pippitAssetId = id
      for (const node of document.content.nodes) {
        if (node.type !== 'character' || !isLegacyActorKey(node.metadata?.modelUrl)) continue
        const animation = node.character?.animation
        if (animation?.mode !== 'pose' || animation.posePresetId !== 'stand' || Object.keys(animation.controlValues ?? {}).length > 0) continue
        animation.controlValues = { ...defaultStandingControls }
      }
      return document
    },
    async loadFCurves() {
      return structuredClone(project?.curves ?? null)
    },
    async saveDocumentState(id, document, curves) {
      const next = { document: { ...document, pippitAssetId: id }, curves: curves ?? null }
      await persist(next)
      project = next
    },
    resolveAssetUrl(key) {
      const url = isLegacyActorKey(key) ? defaultActor.modelUrl : actorUrls.get(key)
      if (url) return url
      throw new Error('当前导演台无法访问该素材')
    },
    async searchAssets({ kind, keyword, pageNo, pageSize }) {
      const available = kind === 'character' ? actors : []
      const query = keyword?.trim().toLowerCase()
      const matches = query ? available.filter(asset => asset.name.toLowerCase().includes(query)) : available
      const start = (pageNo - 1) * pageSize
      return { items: matches.slice(start, start + pageSize), total: matches.length, pageNo, pageSize }
    },
    async listAssetFacets() {
      return { categories: [], tags: [] }
    },
  }
  return { host, getProject: () => project }
}
