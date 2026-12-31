import { expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import { filterProtectedEdgeChanges, filterProtectedNodeChanges, getNonDeletableNodeIds, isNodeEditProtected } from '../src/canvas-node-protection'

const node = (id: string, parentId?: string): Node => ({ id, parentId, position: { x: 0, y: 0 }, data: {} })

it('protects explicitly noneditable nodes while allowing older nodes without the field', () => {
  expect(isNodeEditProtected({ editable: false })).toBe(true)
  expect(isNodeEditProtected({ editable: true })).toBe(false)
  expect(isNodeEditProtected({})).toBe(false)
  expect(isNodeEditProtected(undefined)).toBe(false)
})

it('protects edge endpoints and their entire ancestor chain from deletion', () => {
  const nodes = [node('root'), node('middle', 'root'), node('child', 'middle'), node('other'), node('allowed')]
  const edges: Edge[] = [{ id: 'e', source: 'child', target: 'other', deletable: false }]
  expect(getNonDeletableNodeIds(nodes, edges)).toEqual(new Set(['child', 'other', 'middle', 'root']))
  expect(getNonDeletableNodeIds([{ ...node('protected'), deletable: false }, node('allowed')], []))
    .toEqual(new Set(['protected']))
})

it('terminates for an invalid parent cycle without weakening protected nodes', () => {
  const nodes = [{ ...node('a', 'b'), deletable: false }, node('b', 'a')]
  expect(getNonDeletableNodeIds(nodes, [])).toEqual(new Set(['a', 'b']))
})

it('filters node gestures before local and persisted state can diverge', () => {
  const nodes = [{ ...node('protected'), editable: false, deletable: false }, node('ordinary')]
  const changes = [
    { type: 'select' as const, id: 'protected', selected: true },
    { type: 'position' as const, id: 'protected', position: { x: 10, y: 10 }, dragging: false },
    { type: 'dimensions' as const, id: 'protected', dimensions: { width: 50, height: 50 }, resizing: false },
    { type: 'dimensions' as const, id: 'protected', dimensions: { width: 50, height: 50 } },
    { type: 'remove' as const, id: 'protected' },
    { type: 'position' as const, id: 'ordinary', position: { x: 20, y: 20 }, dragging: false },
  ]
  expect(filterProtectedNodeChanges(changes, nodes, [])).toEqual([changes[0], changes[3], changes[5]])
})

it('filters only protected edge deletion and replacement, keeping selection available', () => {
  const edges: Edge[] = [{ id: 'protected', source: 'a', target: 'b', deletable: false },
    { id: 'ordinary', source: 'a', target: 'b' }]
  const changes = [
    { type: 'select' as const, id: 'protected', selected: true },
    { type: 'remove' as const, id: 'protected' },
    { type: 'replace' as const, id: 'protected', item: { ...edges[0], source: 'c' } },
    { type: 'remove' as const, id: 'ordinary' },
  ]
  expect(filterProtectedEdgeChanges(changes, edges)).toEqual([changes[0], changes[3]])
})
