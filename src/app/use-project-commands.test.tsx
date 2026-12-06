import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyProject } from '@/lib/project'
import { ProjectPersistenceCoordinator } from '@/lib/project-persistence-coordinator'
import { loadWorkspace } from '@/lib/workbook-api'
import { loadProject } from '@/lib/db'
import { updateProjectPlacements } from '@/engine/placements'
import { useProjectCommands } from './use-project-commands'

vi.mock('@/lib/workbook-api', () => ({ loadWorkspace: vi.fn(), updateProject: vi.fn() }))
vi.mock('@/lib/db', () => ({ loadProject: vi.fn() }))
vi.mock('@/engine/placements', () => ({ updateProjectPlacements: vi.fn(), replaceProjectPlacements: vi.fn() }))

describe('scoped command recovery', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each(['stay', 'switch', 'unmount'] as const)('recovers a rejected placement safely after %s', async (action) => {
    const project = { ...createEmptyProject(), revision: 8,
      metadata: { ...createEmptyProject().metadata, projectId: 2, workspaceId: 4 },
      placements: [{ serverId: 'server:1', x: 24, y: 24 }],
    }
    let finish!: (value: typeof project) => void
    vi.mocked(loadWorkspace).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    vi.mocked(updateProjectPlacements).mockRejectedValue(new Error('Synthetic placement failure.'))
    const projectRef = { current: project }
    const setProject = vi.fn()
    const setValidationMessage = vi.fn()
    const setSaveStatus = vi.fn()
    const engine = { enabled: true, runtimeKey: 'local:2:4:canvas', session: 1,
      client: { synchronizeCanonicalRevision: vi.fn(async () => 8) },
    } as unknown as Parameters<typeof useProjectCommands>[0]['domainEngine']
    const { result, rerender, unmount } = renderHook(({ domainEngine }) => useProjectCommands({
      domainEngine, queryClient: { setQueryData: vi.fn() } as never, projectRef,
      inventoryMetadataHistoryRef: { current: new Map() }, workbookHistoryRef: { current: null },
      lastPersistedProjectRef: { current: project },
      persistenceCoordinator: new ProjectPersistenceCoordinator(vi.fn()),
      settleLegacyProjectPersistence: async () => {}, resetPendingSaves: vi.fn(), scheduleProjectSave: vi.fn(),
      setProject, setHistory: vi.fn(), setSelectedConnectionId: vi.fn(), clearNetworkTrace: vi.fn(),
      setSaveStatus, setPersistenceWarning: vi.fn(), setValidationMessage,
    }), { initialProps: { domainEngine: engine } })
    await act(async () => {
      expect(await result.current.commitPlacementUpdates([{ serverId: 'server:1', x: 48, y: 24 }])).toBe(false)
    })
    await waitFor(() => expect(loadWorkspace).toHaveBeenCalledWith(2, 4))
    expect(loadProject).not.toHaveBeenCalled()
    if (action === 'switch') {
      projectRef.current = { ...project, metadata: { ...project.metadata, workspaceId: 5 } }
      rerender({ domainEngine: { ...engine, runtimeKey: 'local:2:5:canvas', session: 2 } })
    } else if (action === 'unmount') unmount()
    setProject.mockClear()
    setValidationMessage.mockClear()
    await act(async () => { finish(project) })
    if (action === 'stay') {
      expect(setProject).toHaveBeenLastCalledWith(project)
      expect(setValidationMessage).toHaveBeenLastCalledWith('Synthetic placement failure.')
      expect(setSaveStatus).toHaveBeenLastCalledWith('error')
    } else {
      expect(setProject).not.toHaveBeenCalled()
      expect(setValidationMessage).not.toHaveBeenCalled()
    }
  })
})
