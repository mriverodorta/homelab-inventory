import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { EngineResponse } from '../../shared/engine/protocol.mjs'
import {
  acknowledgeOptimisticAssignments,
  applyAssignmentTransition,
  updateProjectAssignments,
} from '@/engine/assignments'
import { checkProjectGroupMove, checkProjectPlacement } from '@/engine/geometry'
import { replaceProjectPlacements, updateProjectPlacements } from '@/engine/placements'
import { applyEngineResponsePatch } from '@/engine/project-patches'
import type { useDomainEngine } from '@/hooks/use-domain-engine'
import { loadProject } from '@/lib/db'
import { updateCompatibilityPolicy } from '@/lib/compatibility-audit-api'
import { compatibilityPolicyOnlyChanged } from '@/lib/compatibility-policy'
import {
  loadWorkspace,
  updateProject as updateWorkbookProject,
  type ProjectWorkbook,
} from '@/lib/workbook-api'
import { createEmptyHistory, pushHistory, type HistoryState } from '@/lib/history'
import {
  backfillProjectHistoryMetadata,
  createProjectHistorySnapshot,
  setInventoryMetadataHistoryItem,
  type InventoryMetadataHistoryState,
  type ProjectHistorySnapshot,
} from '@/app/project-history-snapshot'
import type { ProjectPersistenceCoordinator } from '@/lib/project-persistence-coordinator'
import { upsertPlacements } from '@/lib/project'
import { cacheProjectState } from '@/lib/project-query-key'
import type { ProjectState } from '@/types/inventory'
import type { InventoryItemMetadataInput, InventoryMetadataItemRef } from '@/types/inventory-metadata'
import type { MutationEffects } from '@/types/domain-mutation'

const SAVE_DEBOUNCE_MS = 500

type DomainEngine = ReturnType<typeof useDomainEngine>
type SaveStatus = 'saved' | 'saving' | 'error'
type ValidationSeverity = 'error' | 'unknown'

type ProjectCommandsOptions = {
  domainEngine: DomainEngine
  queryClient: QueryClient
  projectRef: MutableRefObject<ProjectState | null>
  inventoryMetadataHistoryRef: MutableRefObject<InventoryMetadataHistoryState>
  workbookHistoryRef: MutableRefObject<ProjectWorkbook | null>
  lastPersistedProjectRef: MutableRefObject<ProjectState | null>
  persistenceCoordinator: ProjectPersistenceCoordinator
  settleLegacyProjectPersistence(): Promise<void>
  resetPendingSaves(): void
  scheduleProjectSave(project: ProjectState): void
  setProject: Dispatch<SetStateAction<ProjectState | null>>
  setHistory: Dispatch<SetStateAction<HistoryState<ProjectHistorySnapshot>>>
  setSelectedConnectionId: Dispatch<SetStateAction<string | number | null>>
  clearNetworkTrace(): void
  setSaveStatus(status: SaveStatus): void
  setPersistenceWarning(message: string | null): void
  setValidationMessage(message: string | null, severity?: ValidationSeverity): void
}

export function useProjectCommands({
  domainEngine,
  queryClient,
  projectRef,
  inventoryMetadataHistoryRef,
  workbookHistoryRef,
  lastPersistedProjectRef,
  persistenceCoordinator,
  settleLegacyProjectPersistence,
  resetPendingSaves,
  scheduleProjectSave,
  setProject,
  setHistory,
  setSelectedConnectionId,
  clearNetworkTrace,
  setSaveStatus,
  setPersistenceWarning,
  setValidationMessage,
}: ProjectCommandsOptions) {
  const projectNameTimerRef = useRef<number | null>(null)
  const activeEngineRef = useRef(domainEngine)
  activeEngineRef.current = domainEngine
  const mountedRef = useRef(false)
  const isCurrentRuntime = () => mountedRef.current
    && activeEngineRef.current.runtimeKey === domainEngine.runtimeKey
    && activeEngineRef.current.session === domainEngine.session

  async function reloadCurrentProject() {
    const current = projectRef.current
    const projectId = current?.metadata.projectId
    const workspaceId = current?.metadata.workspaceId
    return projectId && workspaceId
      ? loadWorkspace(projectId, workspaceId)
      : loadProject()
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (projectNameTimerRef.current !== null) {
        window.clearTimeout(projectNameTimerRef.current)
      }
    }
  }, [])

  function updateProject(nextProject: ProjectState, options: { recordHistory?: boolean } = {}) {
    const shouldRecordHistory = options.recordHistory ?? true
    const currentProject = projectRef.current

    if (shouldRecordHistory && currentProject) {
      setHistory((currentHistory) => pushHistory(
        currentHistory,
        createProjectHistorySnapshot(
          currentProject,
          inventoryMetadataHistoryRef.current,
          workbookHistoryRef.current,
        ),
      ))
    }

    projectRef.current = nextProject
    setProject(nextProject)

    if (currentProject && compatibilityPolicyOnlyChanged(currentProject, nextProject)) {
      const projectId = currentProject.metadata.projectId ?? 1
      const requestedPolicy = nextProject.compatibilityPolicy
      setSaveStatus('saving')
      setPersistenceWarning(null)
      void persistenceCoordinator
        .run(settleLegacyProjectPersistence, () => (
          updateCompatibilityPolicy(projectId, requestedPolicy)
        ))
        .then((result) => {
          const active = projectRef.current
          if (!active) return
          const persistedBase = lastPersistedProjectRef.current ?? currentProject
          lastPersistedProjectRef.current = {
            ...persistedBase,
            compatibilityPolicy: result.policy,
          }
          if (JSON.stringify(active.compatibilityPolicy) === JSON.stringify(requestedPolicy)) {
            const persisted = { ...active, compatibilityPolicy: result.policy }
            projectRef.current = persisted
            cacheProjectState(queryClient, persisted)
            setProject(persisted)
            setSaveStatus('saved')
          }
        })
        .catch((error) => {
          const active = projectRef.current
          if (active && JSON.stringify(active.compatibilityPolicy) === JSON.stringify(requestedPolicy)) {
            const rollback = lastPersistedProjectRef.current ?? currentProject
            projectRef.current = rollback
            setProject(rollback)
          }
          setSaveStatus('error')
          setPersistenceWarning(error instanceof Error ? error.message : 'Compatibility policy could not be saved.')
        })
      return
    }

    if (nextProject !== currentProject) scheduleProjectSave(nextProject)
  }

  async function validateCanvasPlacement(
    candidateProject: ProjectState,
    placement: ProjectState['placements'][number],
  ) {
    try {
      return await checkProjectPlacement(domainEngine.client, candidateProject, placement)
    } catch (error) {
      setValidationMessage(
        error instanceof Error ? error.message : 'Canvas placement validation failed.',
      )
      return null
    }
  }

  async function validateCanvasGroupMove(
    candidateProject: ProjectState,
    placements: ProjectState['placements'],
  ) {
    try {
      return await checkProjectGroupMove(domainEngine.client, candidateProject, placements)
    } catch (error) {
      setValidationMessage(
        error instanceof Error ? error.message : 'Canvas placement validation failed.',
      )
      return null
    }
  }

  function updateProjectName(name: string) {
    const currentProject = projectRef.current
    if (!currentProject) return

    const optimisticProject = {
      ...currentProject,
      metadata: { ...currentProject.metadata, name },
    }
    projectRef.current = optimisticProject
    setProject(optimisticProject)
    setSaveStatus('saving')
    setPersistenceWarning(null)

    if (projectNameTimerRef.current !== null) {
      window.clearTimeout(projectNameTimerRef.current)
    }
    projectNameTimerRef.current = window.setTimeout(() => {
      projectNameTimerRef.current = null
      const projectId = currentProject.metadata.projectId ?? 1
      void persistenceCoordinator
        .run(settleLegacyProjectPersistence, () => updateWorkbookProject(projectId, { name }))
        .then((workbook) => {
          queryClient.setQueryData<ProjectWorkbook[]>(['project-workbooks'], (existing = []) => (
            existing.map((candidate) => candidate.project.id === workbook.project.id ? workbook : candidate)
          ))
          workbookHistoryRef.current = workbook
          const active = projectRef.current
          if (!active || active.metadata.name !== name) return
          const persisted = {
            ...active,
            metadata: { ...active.metadata, name: workbook.project.name },
          }
          projectRef.current = persisted
          lastPersistedProjectRef.current = persisted
          setProject(persisted)
          setSaveStatus('saved')
        })
        .catch((error) => {
          const persistedProject = lastPersistedProjectRef.current
          if (persistedProject) {
            projectRef.current = persistedProject
            setProject(persistedProject)
          }
          setSaveStatus('error')
          setPersistenceWarning(
            error instanceof Error ? error.message : 'Project name could not be saved.',
          )
        })
    }, SAVE_DEBOUNCE_MS)
  }

  async function applyInventoryCommandSnapshot(
    nextProject: ProjectState,
    options: {
      historySnapshot?: ProjectState
      metadataChange?: {
        ref: InventoryMetadataItemRef
        before: InventoryItemMetadataInput
        after: InventoryItemMetadataInput
      }
      effects?: MutationEffects
      preserveHistory?: boolean
    } = {},
  ) {
    let synchronizedProject = nextProject
    const expectedRevision = nextProject.revision

    if (
      options.effects?.topology !== false
      && domainEngine.enabled
      && typeof expectedRevision === 'number'
      && Number.isSafeInteger(expectedRevision)
    ) {
      const synchronizedRevision = await domainEngine.client.synchronizeCanonicalRevision(
        expectedRevision,
        'Synchronizing inventory changes.',
      )

      if (synchronizedRevision !== expectedRevision) {
        synchronizedProject = await reloadCurrentProject()
        const latestRevision = synchronizedProject.revision
        if (typeof latestRevision === 'number' && latestRevision !== synchronizedRevision) {
          await domainEngine.client.synchronizeCanonicalRevision(
            latestRevision,
            'Synchronizing concurrent inventory changes.',
          )
        }
      }
    }

    if (!isCurrentRuntime()) return synchronizedProject
    resetPendingSaves()
    projectRef.current = synchronizedProject
    lastPersistedProjectRef.current = synchronizedProject
    cacheProjectState(queryClient, synchronizedProject)
    setProject(synchronizedProject)
    if (options.historySnapshot) {
      const historySnapshot = options.historySnapshot
      const metadataChange = options.metadataChange
      setHistory((currentHistory) => {
        const beforeState = metadataChange
          ? setInventoryMetadataHistoryItem(
              inventoryMetadataHistoryRef.current,
              metadataChange.ref,
              metadataChange.before,
            )
          : inventoryMetadataHistoryRef.current
        const backfilledHistory = metadataChange
          ? backfillProjectHistoryMetadata(
              currentHistory,
              metadataChange.ref,
              metadataChange.before,
            )
          : currentHistory
        return pushHistory(
          backfilledHistory,
          createProjectHistorySnapshot(historySnapshot, beforeState, workbookHistoryRef.current),
        )
      })
      if (metadataChange) {
        inventoryMetadataHistoryRef.current = setInventoryMetadataHistoryItem(
          inventoryMetadataHistoryRef.current,
          metadataChange.ref,
          metadataChange.after,
        )
      }
    } else if (!options.preserveHistory) {
      inventoryMetadataHistoryRef.current = new Map()
      setHistory(createEmptyHistory())
    }
    if (options.effects?.topology !== false) {
      setSelectedConnectionId(null)
      clearNetworkTrace()
    }
    setValidationMessage(null)
    setPersistenceWarning(null)
    setSaveStatus('saved')
    return synchronizedProject
  }

  function recordInventoryMetadataChange(metadataChange: {
    ref: InventoryMetadataItemRef
    before: InventoryItemMetadataInput
    after: InventoryItemMetadataInput
  }) {
    const currentProject = projectRef.current
    if (!currentProject) return
    setHistory((currentHistory) => {
      const beforeState = setInventoryMetadataHistoryItem(
        inventoryMetadataHistoryRef.current,
        metadataChange.ref,
        metadataChange.before,
      )
      return pushHistory(
        backfillProjectHistoryMetadata(
          currentHistory,
          metadataChange.ref,
          metadataChange.before,
        ),
        createProjectHistorySnapshot(currentProject, beforeState, workbookHistoryRef.current),
      )
    })
    inventoryMetadataHistoryRef.current = setInventoryMetadataHistoryItem(
      inventoryMetadataHistoryRef.current,
      metadataChange.ref,
      metadataChange.after,
    )
    setSaveStatus('saved')
    setPersistenceWarning(null)
  }

  function showCompatibilityUnknownMessage(
    action: 'Assigned' | 'Moved',
    itemName: string,
    unknownFindings: { message: string }[],
  ) {
    const unknownMessage = unknownFindings[0]?.message
    setValidationMessage(
      unknownMessage
        ? `${action} ${itemName}. Compatibility could not be fully verified: ${unknownMessage}`
        : null,
      'unknown',
    )
  }

  async function commitEngineMutation(
    createMutation: (canonicalProject: ProjectState) => Promise<EngineResponse>,
    options: {
      recordHistory?: boolean
      optimisticProject?: (canonicalProject: ProjectState) => ProjectState
      acknowledgeOptimistic?: (
        canonicalProject: ProjectState,
        optimisticProject: ProjectState,
        response: EngineResponse,
      ) => ProjectState
    } = {},
  ): Promise<EngineResponse> {
    if (!domainEngine.enabled) {
      throw new Error('The WebAssembly workspace engine is not available.')
    }

    return persistenceCoordinator.run(settleLegacyProjectPersistence, async () => {
      const canonicalProject = projectRef.current
      if (!canonicalProject) throw new Error('The canonical project is unavailable.')
      const historySnapshot = options.recordHistory ? canonicalProject : null
      const optimisticProject = options.optimisticProject?.(canonicalProject)
      if (optimisticProject) {
        projectRef.current = optimisticProject
        setProject(optimisticProject)
      }

      setSaveStatus('saving')
      setPersistenceWarning(null)
      const response = await createMutation(canonicalProject)
      const activeProject = projectRef.current
      if (!activeProject || response.result.kind !== 'patch') {
        throw new Error(
          response.result.kind === 'error'
            ? response.result.payload.message
            : 'The workspace change was not committed.',
        )
      }

      const committedProject = optimisticProject && options.acknowledgeOptimistic
        ? options.acknowledgeOptimistic(canonicalProject, optimisticProject, response)
        : applyEngineResponsePatch(activeProject, response)
      projectRef.current = committedProject
      lastPersistedProjectRef.current = committedProject
      cacheProjectState(queryClient, committedProject)
      setProject(committedProject)
      if (historySnapshot) {
        setHistory((currentHistory) => pushHistory(
          currentHistory,
          createProjectHistorySnapshot(
            historySnapshot,
            inventoryMetadataHistoryRef.current,
            workbookHistoryRef.current,
          ),
        ))
      }
      setSaveStatus('saved')
      setPersistenceWarning(null)
      return response
    })
  }

  async function commitAssignmentUpdate(
    previousProject: ProjectState,
    nextProject: ProjectState,
    fallbackMessage = 'The component assignment could not be saved.',
    options: { recordHistory?: boolean } = {},
  ): Promise<boolean> {
    if (!domainEngine.enabled) {
      setValidationMessage('The WebAssembly workspace engine is not available.')
      return false
    }

    try {
      await commitEngineMutation(
        (canonicalProject) => {
          const transitionedProject = applyAssignmentTransition(
            canonicalProject,
            previousProject,
            nextProject,
          )
          return updateProjectAssignments(
            domainEngine.client,
            canonicalProject,
            transitionedProject,
          ).then((response) => {
            if (!response) throw new Error('Component assignments did not change.')
            return response
          })
        },
        {
          recordHistory: options.recordHistory ?? true,
          optimisticProject: (canonicalProject) => applyAssignmentTransition(
            canonicalProject,
            previousProject,
            nextProject,
          ),
          acknowledgeOptimistic: acknowledgeOptimisticAssignments,
        },
      )
      setValidationMessage(null)
      return true
    } catch (error) {
      recoverConnectionMutation(error, fallbackMessage)
      return false
    }
  }

  function recoverConnectionMutation(error: unknown, fallbackMessage: string) {
    if (!isCurrentRuntime()) return
    const message = error instanceof Error ? error.message : fallbackMessage
    setSaveStatus('error')
    setValidationMessage(message)
    void reloadCurrentProject().then(async (canonicalProject) => {
      if (!isCurrentRuntime()) return
      cacheProjectState(queryClient, canonicalProject)
      await applyInventoryCommandSnapshot(canonicalProject)
      if (!isCurrentRuntime()) return
      setSaveStatus('error')
      setValidationMessage(message)
    }).catch((reloadError) => {
      if (!isCurrentRuntime()) return
      setPersistenceWarning(
        reloadError instanceof Error
          ? reloadError.message
          : 'The canonical project could not be reloaded.',
      )
    })
  }

  async function commitPlacementUpdates(
    placements: ProjectState['placements'],
    fallbackMessage = 'Canvas positions could not be saved.',
  ): Promise<boolean> {
    const currentProject = projectRef.current
    if (!currentProject || !domainEngine.enabled) {
      setValidationMessage('The WebAssembly workspace engine is not available.')
      return false
    }

    const currentPlacements = new Map(
      currentProject.placements.map((placement) => [placement.serverId, placement]),
    )
    const changedPlacements = placements.filter((placement) => {
      const current = currentPlacements.get(placement.serverId)
      return !current || current.x !== placement.x || current.y !== placement.y
    })
    if (changedPlacements.length === 0) return true

    try {
      await commitEngineMutation(
        (canonicalProject) => updateProjectPlacements(
          domainEngine.client,
          canonicalProject,
          changedPlacements,
        ).then((response) => {
          if (!response) throw new Error('Canvas positions did not change.')
          return response
        }),
        {
          recordHistory: true,
          optimisticProject: (canonicalProject) => upsertPlacements(
            canonicalProject,
            changedPlacements,
          ),
        },
      )
      setValidationMessage(null)
      return true
    } catch (error) {
      recoverConnectionMutation(error, fallbackMessage)
      return false
    }
  }

  async function restorePlacementHistory(targetProject: ProjectState): Promise<ProjectState> {
    const currentProject = projectRef.current
    if (!currentProject || !domainEngine.enabled) {
      throw new Error('The WebAssembly workspace engine is not available.')
    }

    const response = await commitEngineMutation(
      (canonicalProject) => replaceProjectPlacements(
        domainEngine.client,
        canonicalProject,
        targetProject,
      ).then((result) => {
        if (!result) throw new Error('Canvas positions did not change.')
        return result
      }),
      {
        recordHistory: false,
        optimisticProject: (canonicalProject) => ({
          ...canonicalProject,
          placements: targetProject.placements,
        }),
      },
    )
    if (response.result.kind !== 'patch' || !projectRef.current) {
      throw new Error('Canvas history was not restored.')
    }
    return projectRef.current
  }

  return {
    updateProject,
    validateCanvasPlacement,
    validateCanvasGroupMove,
    updateProjectName,
    applyInventoryCommandSnapshot,
    recordInventoryMetadataChange,
    showCompatibilityUnknownMessage,
    commitEngineMutation,
    commitAssignmentUpdate,
    recoverConnectionMutation,
    commitPlacementUpdates,
    restorePlacementHistory,
  }
}
