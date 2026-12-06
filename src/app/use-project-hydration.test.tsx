import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createEmptyProject } from '@/lib/project'
import { useProjectHydration } from './use-project-hydration'
import type { useDomainEngine } from '@/hooks/use-domain-engine'

type DomainEngine = ReturnType<typeof useDomainEngine>

describe('useProjectHydration', () => {
  it('retains canonical reload intent across an echo, a newer patch, and a canvas round trip', async () => {
    const project = { ...createEmptyProject(), revision: 12 }
    const finishes: Array<(value: typeof project) => void> = []
    const reloadProject = vi.fn(() => new Promise<typeof project>(resolve => { finishes.push(resolve) }))
    const applyInventorySnapshot = vi.fn(async (value: typeof project) => value)
    const runtimeKey = 'local:1:2:canvas'
    const engine = { enabled: true, runtimeKey, session: 1,
      syncEvent: { runtimeKey, sequence: 1, kind: 'invalidation' },
    } as DomainEngine
    const options = {
      loadedProject: project, project, projectRef: { current: project },
      inventoryMetadataHistoryRef: { current: new Map() }, lastPersistedProjectRef: { current: project },
      hasHydratedProjectRef: { current: true }, queryClient: { setQueryData: vi.fn() } as never,
      setProject: vi.fn(), setHistory: vi.fn(), setSelectedItemId: vi.fn(), setSelectedConnectionId: vi.fn(),
      clearPendingConnection: vi.fn(), clearNetworkTrace: vi.fn(), setPersistenceWarning: vi.fn(),
      setSaveStatus: vi.fn(), applyInventorySnapshot, reloadProject, queryKey: ['project', 1, 2],
    }
    const { rerender } = renderHook(({ domainEngine }) => useProjectHydration({ ...options, domainEngine }),
      { initialProps: { domainEngine: engine } })
    const patch = { runtimeKey, sequence: 2, kind: 'patch', external: false,
      response: { result: { kind: 'patch', payload: { revision: 14,
        forward: { kind: 'patch-placements', payload: { upsert: [], remove_items: [] } },
      } } },
    } as unknown as NonNullable<DomainEngine['syncEvent']>
    rerender({ domainEngine: { ...engine, syncEvent: patch } })
    rerender({ domainEngine: { ...engine, syncEvent: { ...patch, sequence: 3, external: true } as typeof patch } })
    expect(reloadProject).toHaveBeenCalledTimes(2)
    await act(async () => { finishes[0]({ ...project, revision: 13 }) })
    expect(applyInventorySnapshot).not.toHaveBeenCalled()
    expect(options.setProject).not.toHaveBeenCalled()
    rerender({ domainEngine: { ...engine, runtimeKey: 'local:1:3:canvas', session: 2, syncEvent: null } })
    rerender({ domainEngine: { ...engine, session: 3 } })
    expect(reloadProject).toHaveBeenCalledTimes(3)
    await act(async () => { finishes[1]({ ...project, revision: 14 }); finishes[2]({ ...project, revision: 15 }) })
    expect(applyInventorySnapshot).toHaveBeenCalledExactlyOnceWith({ ...project, revision: 15 })
  })

  for (const interrupted of ['switch', 'unmount'] as const) {
    it(`does not apply an old canvas reload after ${interrupted}`, async () => {
      const project = { ...createEmptyProject(), revision: 12 }
      let finish!: (value: typeof project) => void
      const reloadProject = vi.fn(() => new Promise<typeof project>(resolve => { finish = resolve }))
      const applyInventorySnapshot = vi.fn(async (value: typeof project) => value)
      const engine = { enabled: true, runtimeKey: 'account:1:1:2:canvas', session: 1,
        syncEvent: { runtimeKey: 'account:1:1:2:canvas', sequence: 1, kind: 'invalidation' },
      } as DomainEngine
      const options = {
        loadedProject: project, project, projectRef: { current: project },
        inventoryMetadataHistoryRef: { current: new Map() }, lastPersistedProjectRef: { current: project },
        hasHydratedProjectRef: { current: true }, queryClient: { setQueryData: vi.fn() } as never,
        setProject: vi.fn(), setHistory: vi.fn(), setSelectedItemId: vi.fn(), setSelectedConnectionId: vi.fn(),
        clearPendingConnection: vi.fn(), clearNetworkTrace: vi.fn(), setPersistenceWarning: vi.fn(),
        setSaveStatus: vi.fn(), applyInventorySnapshot, reloadProject, queryKey: ['project', 1, 2],
      }
      const { rerender, unmount } = renderHook(({ domainEngine }) => useProjectHydration({ ...options, domainEngine }),
        { initialProps: { domainEngine: engine } })
      await waitFor(() => expect(reloadProject).toHaveBeenCalledOnce())
      if (interrupted === 'unmount') unmount()
      else rerender({ domainEngine: { ...engine, runtimeKey: 'account:1:1:3:canvas', session: 2, syncEvent: null } })
      await act(async () => { finish({ ...project, revision: 13 }) })
      expect(applyInventorySnapshot).not.toHaveBeenCalled()
    })
  }

  it('does not replay a handled synchronization event when the engine is re-enabled', async () => {
    const project = { ...createEmptyProject(), revision: 12 }
    const projectRef = { current: project }
    const engine = {
      enabled: true,
      runtimeKey: 'installation-local:1:2:canvas',
      syncEvent: {
        runtimeKey: 'installation-local:1:2:canvas',
        sequence: 4,
        kind: 'invalidation' as const,
      },
    } as DomainEngine
    const reloadProject = vi.fn(async () => project)
    const applyInventorySnapshot = vi.fn(async () => project)

    const { rerender } = renderHook(
      ({ domainEngine }) => useProjectHydration({
        loadedProject: project,
        project,
        projectRef,
        inventoryMetadataHistoryRef: { current: new Map() },
        lastPersistedProjectRef: { current: project },
        hasHydratedProjectRef: { current: true },
        domainEngine,
        queryClient: { setQueryData: vi.fn() } as never,
        setProject: vi.fn(),
        setHistory: vi.fn(),
        setSelectedItemId: vi.fn(),
        setSelectedConnectionId: vi.fn(),
        clearPendingConnection: vi.fn(),
        clearNetworkTrace: vi.fn(),
        setPersistenceWarning: vi.fn(),
        setSaveStatus: vi.fn(),
        applyInventorySnapshot,
        reloadProject,
        queryKey: ['project'],
      }),
      { initialProps: { domainEngine: engine } },
    )

    await waitFor(() => expect(applyInventorySnapshot).toHaveBeenCalledOnce())

    act(() => rerender({ domainEngine: { ...engine, enabled: false } as DomainEngine }))
    act(() => rerender({ domainEngine: { ...engine, enabled: true } as DomainEngine }))

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reloadProject).toHaveBeenCalledOnce()
    expect(applyInventorySnapshot).toHaveBeenCalledOnce()
  })
})
