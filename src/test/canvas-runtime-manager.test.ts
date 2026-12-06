import { describe, expect, it, vi } from 'vitest'
import { encodeEngineResponse } from '../../shared/engine/protocol.mjs'
import { CanvasRuntimeManager } from '@/engine/canvas-runtime-manager'
import type { DomainEngineClient } from '@/engine/client'
import type { CanvasRuntimeScope } from '@/engine/runtime-scope'
import type { DomainEngineState } from '@/engine/types'

function scope(workspaceId: number, accountScope = 'account:1'): CanvasRuntimeScope {
  return { accountScope, projectId: 1, workspaceId, workspaceType: 'canvas' }
}

function stubClient(revision: number) {
  let state: DomainEngineState = { phase: 'idle', revision: null }
  const listeners = new Set<(next: DomainEngineState) => void>()
  const emit = (next: DomainEngineState) => {
    state = next
    for (const listener of listeners) listener(next)
  }
  return {
    status: () => state,
    subscribe: vi.fn((listener: (next: DomainEngineState) => void) => {
      listeners.add(listener)
      listener(state)
      return () => { listeners.delete(listener) }
    }),
    start: vi.fn(async () => {
      emit({ phase: 'loading', revision: null })
      emit({ phase: 'ready', revision })
    }),
    rebuild: vi.fn(async () => {
      emit({ phase: 'rebuilding', revision })
      emit({ phase: 'ready', revision })
    }),
    applyCommittedResponse: vi.fn(async () => ({ kind: 'acknowledged' as const })),
    dispose: vi.fn(() => emit({ phase: 'disposed', revision: null })),
  } as unknown as DomainEngineClient
}

function fixture({
  onRuntimeDisposed,
  onSyncEvent,
}: {
  onRuntimeDisposed?: ConstructorParameters<typeof CanvasRuntimeManager>[0]['onRuntimeDisposed']
  onSyncEvent?: ConstructorParameters<typeof CanvasRuntimeManager>[0]['onSyncEvent']
} = {}) {
  const clients = new Map<number, ReturnType<typeof stubClient>>()
  const sources = new Map<string, { addEventListener: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>()
  const manager = new CanvasRuntimeManager({
    capacity: 3,
    clientFactory: (runtimeScope) => {
      const client = stubClient(runtimeScope.workspaceId)
      clients.set(runtimeScope.workspaceId, client)
      return client
    },
    eventSourceFactory: (url) => {
      const source = { addEventListener: vi.fn(), close: vi.fn() }
      sources.set(url, source)
      return source as unknown as EventSource
    },
    onRuntimeDisposed,
    onSyncEvent,
  })
  return { clients, manager, sources }
}

describe('CanvasRuntimeManager', () => {
  it('ignores an asynchronous patch result after its runtime is evicted and recreated', async () => {
    const onSyncEvent = vi.fn()
    const { clients, sources, manager } = fixture({ onSyncEvent })
    manager.activate(scope(2))
    await vi.waitFor(() => expect(sources.size).toBe(1))
    let finish!: (value: never) => void
    const client = clients.get(2)!
    vi.mocked(client.applyCommittedResponse).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const source = sources.get('/api/engine/events?projectId=1&workspaceId=2')!
    const patch = source.addEventListener.mock.calls.find(([kind]) => kind === 'project-patch')![1]
    const bytes = encodeEngineResponse({ protocol_version: 1, request_id: 91, base_revision: 2,
      result: { kind: 'patch', payload: { revision: 3,
        forward: { kind: 'patch-placements', payload: { upsert: [], remove_items: [] } },
        inverse: { kind: 'patch-placements', payload: { upsert: [], remove_items: [] } },
      } },
    })
    patch({ data: JSON.stringify({ payload: Buffer.from(bytes).toString('base64') }) })
    manager.remove(scope(2))
    manager.activate(scope(2))
    finish({ kind: 'rebuilt' } as never)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(source.close).toHaveBeenCalledOnce()
    expect(onSyncEvent).not.toHaveBeenCalled()
    expect(manager.snapshot().syncEvent).toBeNull()
    expect(manager.snapshot().client === client).toBe(false)
    manager.dispose()
  })

  for (const parked of [false, true]) {
    it(`reloads the canonical projection after a missed patch rebuild (parked: ${parked})`, async () => {
      const onSyncEvent = vi.fn()
      const { clients, sources, manager } = fixture({ onSyncEvent })
      manager.activate(scope(2))
      await vi.waitFor(() => expect(sources.size).toBe(1))
      if (parked) manager.activate(scope(3))
      vi.mocked(clients.get(2)!.applyCommittedResponse).mockResolvedValue({ kind: 'rebuilt' } as never)
      const patch = sources.get('/api/engine/events?projectId=1&workspaceId=2')!.addEventListener.mock.calls
        .find(([kind]) => kind === 'project-patch')![1]
      const bytes = encodeEngineResponse({ protocol_version: 1, request_id: 91, base_revision: 10,
        result: { kind: 'patch', payload: { revision: 11,
          forward: { kind: 'patch-placements', payload: { upsert: [], remove_items: [] } },
          inverse: { kind: 'patch-placements', payload: { upsert: [], remove_items: [] } },
        } },
      })
      patch({ data: JSON.stringify({ payload: Buffer.from(bytes).toString('base64') }) })
      await vi.waitFor(() => expect(onSyncEvent).toHaveBeenCalledWith(scope(2), expect.objectContaining({ kind: 'invalidation' })))
      if (parked) {
        expect(manager.snapshot().runtimeKey).toBe('account%3A1:1:3:canvas')
        expect(clients.get(3)!.rebuild).not.toHaveBeenCalled()
        const previousSequence = onSyncEvent.mock.calls.at(-1)![1].sequence
        manager.activate(scope(2))
        expect(manager.snapshot().syncEvent).toMatchObject({ kind: 'invalidation', runtimeKey: 'account%3A1:1:2:canvas' })
        expect(manager.snapshot().syncEvent!.sequence).toBeGreaterThan(previousSequence)
        expect(clients.get(2)!.rebuild).not.toHaveBeenCalled()
        const count = onSyncEvent.mock.calls.length
        manager.activate(scope(3))
        manager.activate(scope(2))
        expect(onSyncEvent).toHaveBeenCalledTimes(count)
      }
      manager.dispose()
    })
  }

  it('marks a parked canvas dirty without rebuilding the active canvas and refreshes it once on return', async () => {
    const { clients, sources, manager } = fixture()
    manager.activate(scope(2))
    manager.activate(scope(3))
    await vi.waitFor(() => expect(sources.size).toBe(2))
    const source = sources.get('/api/engine/events?projectId=1&workspaceId=2')!
    const invalidation = source.addEventListener.mock.calls.find(([kind]) => kind === 'project-invalidated')![1]
    invalidation({ data: JSON.stringify({ revision: 25 }) })
    expect(clients.get(2)!.rebuild).not.toHaveBeenCalled()
    expect(clients.get(3)!.rebuild).not.toHaveBeenCalled()
    expect(manager.snapshot().runtimeKey).toBe('account%3A1:1:3:canvas')
    expect(manager.runtime('account%3A1:1:2:canvas')!.dirty).toBe(true)
    manager.activate(scope(2))
    await vi.waitFor(() => expect(clients.get(2)!.rebuild).toHaveBeenCalledOnce())
    manager.activate(scope(3))
    manager.activate(scope(2))
    expect(clients.get(2)!.rebuild).toHaveBeenCalledOnce()
    manager.dispose()
  })

  it('does not let a delayed start for A replace B or restart an already ready runtime', async () => {
    let finishA!: () => void
    const clients = new Map<number, DomainEngineClient>()
    const manager = new CanvasRuntimeManager({
      clientFactory: scope => {
        const client = stubClient(scope.workspaceId)
        if (scope.workspaceId === 2) {
          const original = client.start.bind(client)
          client.start = vi.fn(() => new Promise<void>(resolve => {
            finishA = () => { void original().then(resolve) }
          }))
        }
        clients.set(scope.workspaceId, client)
        return client
      },
      eventSourceFactory: () => ({ addEventListener() {}, close() {} }) as unknown as EventSource,
    })
    manager.activate(scope(2))
    manager.activate(scope(3))
    await vi.waitFor(() => expect(manager.snapshot().state.phase).toBe('ready'))
    finishA()
    await vi.waitFor(() => expect(manager.runtime('account%3A1:1:2:canvas')!.state.phase).toBe('ready'))
    expect(manager.snapshot().client).toBe(clients.get(3))
    manager.activate(scope(2))
    expect(clients.get(2)!.start).toHaveBeenCalledOnce()
    manager.dispose()
  })

  it('keeps a ready Canvas runtime warm while Systems is active', async () => {
    const { clients, manager } = fixture()
    manager.activate(scope(2))
    await vi.waitFor(() => expect(manager.snapshot().state.phase).toBe('ready'))

    manager.activate(null)
    expect(manager.snapshot()).toMatchObject({ enabled: false, runtimeKey: null })
    manager.activate(scope(2))

    expect(clients.get(2)?.start).toHaveBeenCalledOnce()
    expect(clients.get(2)?.dispose).not.toHaveBeenCalled()
    expect(manager.snapshot()).toMatchObject({ enabled: true, state: { phase: 'ready', revision: 2 } })
    manager.dispose()
  })

  it('keeps three runtimes and disposes the least recently used fourth entry', async () => {
    const { clients, manager } = fixture()
    for (const workspaceId of [2, 3, 4]) manager.activate(scope(workspaceId))
    await vi.waitFor(() => expect(manager.snapshot().state.phase).toBe('ready'))
    manager.activate(scope(2))
    manager.activate(scope(5))

    expect(manager.runtimeCount()).toBe(3)
    expect(manager.runtimeKeys()).toEqual([
      'account%3A1:1:2:canvas',
      'account%3A1:1:4:canvas',
      'account%3A1:1:5:canvas',
    ])
    expect(clients.get(3)?.dispose).toHaveBeenCalledOnce()
    expect(clients.get(2)?.dispose).not.toHaveBeenCalled()
    manager.dispose()
  })

  it('reports the immutable runtime key and numeric scope when an entry is disposed', async () => {
    const onRuntimeDisposed = vi.fn()
    const { manager } = fixture({ onRuntimeDisposed })
    for (const workspaceId of [2, 3, 4]) manager.activate(scope(workspaceId))
    await vi.waitFor(() => expect(manager.runtimeCount()).toBe(3))

    manager.activate(scope(2))
    manager.activate(scope(5))

    expect(onRuntimeDisposed).toHaveBeenCalledWith({
      runtimeKey: 'account%3A1:1:3:canvas',
      scope: scope(3),
    })
    expect(Object.isFrozen(onRuntimeDisposed.mock.calls[0]?.[0])).toBe(true)
    manager.dispose()
  })

  it('opens one immutable scoped event stream per retained Canvas', async () => {
    const { manager, sources } = fixture()
    manager.activate(scope(2))
    manager.activate(scope(9))
    await vi.waitFor(() => expect(sources.size).toBe(2))

    expect([...sources.keys()]).toEqual([
      '/api/engine/events?projectId=1&workspaceId=2',
      '/api/engine/events?projectId=1&workspaceId=9',
    ])
    manager.dispose()
    for (const source of sources.values()) expect(source.close).toHaveBeenCalledOnce()
  })

  it('returns immutable runtime snapshots for retained Canvas keys', async () => {
    const { clients, manager } = fixture()
    manager.activate(scope(2))
    manager.activate(scope(9))
    await vi.waitFor(() => expect(manager.snapshot().state.phase).toBe('ready'))

    const first = manager.runtime('account%3A1:1:2:canvas')
    const second = manager.runtime('account%3A1:1:9:canvas')

    expect(first).toMatchObject({
      runtimeKey: 'account%3A1:1:2:canvas',
      scope: scope(2),
      client: clients.get(2),
      active: false,
      state: { phase: 'ready', revision: 2 },
    })
    expect(second).toMatchObject({
      runtimeKey: 'account%3A1:1:9:canvas',
      scope: scope(9),
      client: clients.get(9),
      active: true,
      state: { phase: 'ready', revision: 9 },
    })
    expect(manager.runtime('account%3A1:1:77:canvas')).toBeNull()
    manager.dispose()
  })

  it('changes the activation session whenever a retained Canvas becomes active again', async () => {
    const { manager } = fixture()
    manager.activate(scope(2))
    await vi.waitFor(() => expect(manager.snapshot().state.phase).toBe('ready'))
    const firstActivation = manager.runtime('account%3A1:1:2:canvas')?.activationSession

    manager.activate(scope(3))
    manager.activate(scope(2))

    expect(manager.runtime('account%3A1:1:2:canvas')?.activationSession).toBeGreaterThan(firstActivation ?? 0)
    manager.dispose()
  })

  it('clears every runtime when the account boundary changes', async () => {
    const { clients, manager } = fixture()
    manager.activate(scope(2, 'account:1'))
    manager.activate(scope(3, 'account:1'))
    await vi.waitFor(() => expect(manager.runtimeCount()).toBe(2))

    manager.clear()
    manager.activate(scope(2, 'account:2'))

    expect(clients.get(3)?.dispose).toHaveBeenCalledOnce()
    expect(manager.runtimeKeys()).toEqual(['account%3A2:1:2:canvas'])
    manager.dispose()
  })

  it('does not evict a busy inactive runtime until its operation settles', async () => {
    const { clients, manager } = fixture()
    manager.activate(scope(2))
    manager.activate(scope(3))
    manager.activate(scope(4))
    await vi.waitFor(() => expect(manager.runtimeCount()).toBe(3))

    manager.setBusy('account%3A1:1:2:canvas', true)
    manager.activate(scope(5))

    expect(manager.runtimeCount()).toBe(3)
    expect(manager.runtimeKeys()).toContain('account%3A1:1:2:canvas')
    expect(clients.get(2)?.dispose).not.toHaveBeenCalled()

    manager.setBusy('account%3A1:1:2:canvas', false)
    expect(manager.runtimeCount()).toBe(3)
    manager.dispose()
  })
})
