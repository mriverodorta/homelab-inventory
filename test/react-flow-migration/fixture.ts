import type { InventoryConnection, InventoryItem, ProjectState } from '../../src/types/inventory'

export type FixtureScale = 'small' | 'medium' | 'large'
export const FIXTURE_TIME = '2026-12-06T00:00:00.000Z'
export const FIXTURE_SIZES = Object.freeze({ small: 20, medium: 100, large: 300 })

export function createInteractionFixture(workspaceId: number): ProjectState {
  const base = createCanvasFixture('small', workspaceId)
  const items: InventoryItem[] = [
    {
      id: 1, key: 'server:1', type: 'server', name: 'Synthetic Host',
      compatibility: { host: { memory: { slots: 2, generations: ['DDR4'] } } },
      fixedComponents: [{ id: 1, componentType: 'cpu', disposition: 'soldered', label: 'Fixed processor', item: { type: 'cpu', name: 'Synthetic fixed CPU' } }],
      ports: [
        { id: 1, kind: 'server-port', type: 'rj45', slotNumber: 1, speedBps: 1_000_000_000, supportedSpeedsBps: [1_000_000_000], origin: 'fixed' },
        { id: 2, kind: 'power-port', type: 'ac-input', slotNumber: 2, origin: 'fixed' },
        { id: 3, kind: 'video', type: 'hdmi', slotNumber: 3, origin: 'fixed' },
      ],
    },
    { id: 1, key: 'ram:1', type: 'ram', name: 'Synthetic DDR4', specs: { capacityGb: 16, generation: 'DDR4' } },
    {
      id: 1, key: 'patchPanel:1', type: 'patchPanel', name: 'Synthetic Patch Panel',
      ports: [{ id: 1, kind: 'keystone', type: 'rj45', slotNumber: 1, origin: 'fixed', endpoints: [{ id: 1, side: 'front' }, { id: 2, side: 'back' }] }],
    },
    { id: 1, key: 'powerStrip:1', type: 'powerStrip', name: 'Synthetic Power Strip', specs: { outlets: 1 }, ports: [{ id: 2, key: 'outlet-1', kind: 'power-port', type: 'ac-outlet', slotNumber: 1, origin: 'fixed' }] },
    { id: 1, key: 'monitor:1', type: 'monitor', name: 'Synthetic Display', ports: [
      { id: 1, kind: 'video', type: 'hdmi', slotNumber: 1, origin: 'fixed' },
      { id: 2, key: 'ac-input', kind: 'power-port', type: 'ac-input', slotNumber: 1, origin: 'fixed' },
    ] },
  ]
  return {
    ...base, items: Object.fromEntries(items.map(item => [item.key!, item])),
    assignments: [{ id: 1, type: 'ram', serverId: 'server:1', itemId: 'ram:1', assignedAt: FIXTURE_TIME, allocation: { resourceType: 'memory', positions: [0] } }],
    placements: items.filter(item => item.type !== 'ram').map((item, index) => ({ serverId: item.key!, x: 48 + (index % 2) * 480, y: 48 + Math.floor(index / 2) * 360 })),
    connections: [
      { id: 1, type: 'network', createdAt: FIXTURE_TIME, from: { itemId: 'server:1', portId: 1 }, to: { itemId: 'patchPanel:1', portId: 1, endpointId: 2 } },
      { id: 2, type: 'power', createdAt: FIXTURE_TIME, from: { itemId: 'powerStrip:1', portId: 2 }, to: { itemId: 'monitor:1', portId: 2 } },
      { id: 3, type: 'display', createdAt: FIXTURE_TIME, from: { itemId: 'server:1', portId: 3 }, to: { itemId: 'monitor:1', portId: 1 } },
    ],
    nextAssignmentId: 2, nextConnectionId: 4,
  }
}

export function createCanvasFixture(scale: FixtureScale, workspaceId: number): ProjectState {
  if (!Object.hasOwn(FIXTURE_SIZES, scale)) throw new Error('Unknown migration fixture scale.')
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) throw new Error('Invalid fixture workspace ID.')
  const count = FIXTURE_SIZES[scale]
  const items: InventoryItem[] = Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    key: `switch:${index + 1}`,
    type: 'switch',
    name: `Synthetic Switch ${index + 1}`,
    specs: { management: 'Managed', fanless: true },
    ports: Array.from({ length: 8 }, (_, port) => ({
      id: port + 1, kind: 'switch-port', type: 'rj45', slotNumber: port + 1,
      speedBps: 1_000_000_000, supportedSpeedsBps: [1_000_000_000], origin: 'fixed',
    })),
  }))
  const connections: InventoryConnection[] = []
  const connect = (source: number, sourcePort: number, target: number, targetPort: number) => {
    connections.push({
      id: connections.length + 1, type: 'network', createdAt: FIXTURE_TIME,
      from: { itemId: `switch:${source + 1}`, portId: sourcePort },
      to: { itemId: `switch:${target + 1}`, portId: targetPort },
    })
  }
  for (let index = 0; index < count; index++) connect(index, 1, (index + 1) % count, 2)
  for (let index = 0; index < count / 2; index++) connect(index * 2, 3, index * 2 + 1, 3)
  return {
    id: 'default', revision: 1,
    items: Object.fromEntries(items.map(item => [item.key!, item])),
    assignments: [],
    metadata: { version: 1, name: 'Synthetic migration lab', updatedAt: FIXTURE_TIME, projectId: 1, workspaceId },
    placements: items.map((item, index) => ({
      serverId: item.key!, x: 48 + (index % 10) * 480, y: 48 + Math.floor(index / 10) * 360,
    })),
    connections,
    nextAssignmentId: 1,
    nextConnectionId: connections.length + 1,
  }
}
