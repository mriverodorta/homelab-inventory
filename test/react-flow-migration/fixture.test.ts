import { describe, expect, it } from 'vitest'
import { createCanvasFixture, createInteractionFixture } from './fixture'

describe('React Flow migration fixtures', () => {
  it.each([
    ['small', 20, 30], ['medium', 100, 150], ['large', 300, 450],
  ] as const)('creates deterministic %s topology', (scale, nodes, cables) => {
    const fixture = createCanvasFixture(scale, 2)
    expect(fixture).toEqual(createCanvasFixture(scale, 2))
    expect(fixture.placements).toHaveLength(nodes)
    expect(fixture.connections).toHaveLength(cables)
    expect(new Set(fixture.connections.map(c => c.id)).size).toBe(cables)
    const endpoints = new Set<string>()
    for (const connection of fixture.connections) {
      for (const endpoint of [connection.from, connection.to]) {
        expect(fixture.items[endpoint.itemId]?.ports?.some(port => port.id === endpoint.portId)).toBe(true)
        const key = `${endpoint.itemId}/${endpoint.portId}`
        expect(endpoints.has(key)).toBe(false)
        endpoints.add(key)
      }
    }
    expect(fixture.metadata.workspaceId).toBe(2)
  })

  it('rejects invalid scales and workspace identifiers', () => {
    expect(() => createCanvasFixture('unknown' as never, 2)).toThrow()
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => createCanvasFixture('small', id)).toThrow()
    }
  })

  it('keeps interaction assignments and fixed components separate from benchmark counts', () => {
    const fixture = createInteractionFixture(2)
    expect(fixture.assignments).toHaveLength(1)
    expect(fixture.items['server:1'].fixedComponents).toHaveLength(1)
    expect(fixture.placements).toHaveLength(4)
    expect(fixture.connections.map(c => c.type).sort()).toEqual(['display', 'network', 'power'])
    const used = new Set<string>()
    for (const connection of fixture.connections) {
      for (const endpoint of [connection.from, connection.to]) {
        const port = fixture.items[endpoint.itemId].ports?.find(p => p.id === endpoint.portId)
        expect(port).toBeDefined()
        if (endpoint.endpointId) expect(port?.endpoints?.some(e => e.id === endpoint.endpointId)).toBe(true)
        const key = `${endpoint.itemId}/${endpoint.portId}/${endpoint.endpointId ?? 0}`
        expect(used.has(key)).toBe(false)
        used.add(key)
      }
    }
    expect(createCanvasFixture('small', 2).placements).toHaveLength(20)
  })
})
