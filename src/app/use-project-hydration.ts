import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { applyEngineResponsePatch } from '@/engine/project-patches'
import type { useDomainEngine } from '@/hooks/use-domain-engine'
import { createEmptyHistory, type HistoryState } from '@/lib/history'
import type {
  InventoryMetadataHistoryState,
  ProjectHistorySnapshot,
} from '@/app/project-history-snapshot'
import type { ProjectState } from '@/types/inventory'

type DomainEngine = ReturnType<typeof useDomainEngine>

type ProjectHydrationOptions = {
  loadedProject: ProjectState | undefined
  project: ProjectState | null
  projectRef: MutableRefObject<ProjectState | null>
  inventoryMetadataHistoryRef: MutableRefObject<InventoryMetadataHistoryState>
  lastPersistedProjectRef: MutableRefObject<ProjectState | null>
  hasHydratedProjectRef: MutableRefObject<boolean>
  domainEngine: DomainEngine
  queryClient: QueryClient
  setProject: Dispatch<SetStateAction<ProjectState | null>>
  setHistory: Dispatch<SetStateAction<HistoryState<ProjectHistorySnapshot>>>
  setSelectedItemId: Dispatch<SetStateAction<string | null>>
  setSelectedConnectionId: Dispatch<SetStateAction<string | number | null>>
  clearPendingConnection(): void
  clearNetworkTrace(): void
  setPersistenceWarning(message: string | null): void
  setSaveStatus(status: 'saved' | 'saving' | 'error'): void
  applyInventorySnapshot(project: ProjectState): Promise<ProjectState>
  reloadProject(): Promise<ProjectState>
  queryKey: readonly unknown[]
}

export function useProjectHydration({
  loadedProject,
  project,
  projectRef,
  inventoryMetadataHistoryRef,
  lastPersistedProjectRef,
  hasHydratedProjectRef,
  domainEngine,
  queryClient,
  setProject,
  setHistory,
  setSelectedItemId,
  setSelectedConnectionId,
  clearPendingConnection,
  clearNetworkTrace,
  setPersistenceWarning,
  setSaveStatus,
  applyInventorySnapshot,
  reloadProject,
  queryKey,
}: ProjectHydrationOptions) {
  const handledSyncSequenceRef = useRef(0)
  const handledContextRef = useRef('')
  const pendingReloadRef = useRef<{ runtimeKey: string | null } | null>(null)
  const activeEngineRef = useRef(domainEngine)
  activeEngineRef.current = domainEngine
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const callbacksRef = useRef({
    clearPendingConnection,
    clearNetworkTrace,
    applyInventorySnapshot,
    reloadProject,
  })
  callbacksRef.current = {
    clearPendingConnection,
    clearNetworkTrace,
    applyInventorySnapshot,
    reloadProject,
  }

  useEffect(() => {
    if (!loadedProject || hasHydratedProjectRef.current) return

    hasHydratedProjectRef.current = true
    projectRef.current = loadedProject
    lastPersistedProjectRef.current = loadedProject
    setProject(loadedProject)
    inventoryMetadataHistoryRef.current = new Map()
    setHistory(createEmptyHistory())
    setSelectedItemId((current) => (current && loadedProject.items[current] ? current : null))
    setSelectedConnectionId((current) => (
      current && loadedProject.connections.some((connection) => connection.id === current)
        ? current
        : null
    ))
    callbacksRef.current.clearPendingConnection()
    callbacksRef.current.clearNetworkTrace()
    setPersistenceWarning(null)
    setSaveStatus('saved')
  }, [
    hasHydratedProjectRef,
    inventoryMetadataHistoryRef,
    lastPersistedProjectRef,
    loadedProject,
    projectRef,
    setHistory,
    setPersistenceWarning,
    setProject,
    setSaveStatus,
    setSelectedConnectionId,
    setSelectedItemId,
  ])

  useEffect(() => {
    projectRef.current = project
  }, [project, projectRef])

  useEffect(() => {
    const event = domainEngine.syncEvent
    if (!domainEngine.enabled || !event || !hasHydratedProjectRef.current) return
    if (event.runtimeKey !== domainEngine.runtimeKey) return
    if (event.kind === 'patch' && !event.external) return
    const context = `${domainEngine.runtimeKey}:${domainEngine.session}`
    if (handledContextRef.current !== context) {
      handledContextRef.current = context
      handledSyncSequenceRef.current = 0
    }
    if (event.sequence <= handledSyncSequenceRef.current) return
    handledSyncSequenceRef.current = event.sequence

    if (event.kind === 'patch' && pendingReloadRef.current?.runtimeKey !== domainEngine.runtimeKey) {
      if (!projectRef.current || event.response.result.kind !== 'patch') return
      if ((projectRef.current.revision ?? 0) >= event.response.result.payload.revision) return
      const nextProject = applyEngineResponsePatch(projectRef.current, event.response)
      projectRef.current = nextProject
      lastPersistedProjectRef.current = nextProject
      setProject(nextProject)
      inventoryMetadataHistoryRef.current = new Map()
      setHistory(createEmptyHistory())
      setPersistenceWarning(null)
      setSaveStatus('saved')
      return
    }

    const runtimeKey = domainEngine.runtimeKey
    const session = domainEngine.session
    const pendingReload = { runtimeKey }
    pendingReloadRef.current = pendingReload
    const isCurrent = () => mountedRef.current
      && activeEngineRef.current.enabled
      && activeEngineRef.current.runtimeKey === runtimeKey
      && activeEngineRef.current.session === session
      && handledSyncSequenceRef.current === event.sequence
    void callbacksRef.current.reloadProject()
      .then(async (canonicalProject) => {
        if (!isCurrent()) return
        const activeProject = projectRef.current
        const canonicalRevision = canonicalProject.revision
        const activeRevision = activeProject?.revision
        if (
          typeof canonicalRevision === 'number'
          && typeof activeRevision === 'number'
          && canonicalRevision < activeRevision
        ) return
        queryClient.setQueryData(queryKey, canonicalProject)
        await callbacksRef.current.applyInventorySnapshot(canonicalProject)
      })
      .catch((error) => {
        if (!isCurrent()) return
        setPersistenceWarning(
          error instanceof Error ? error.message : 'Canonical project reload failed.',
        )
      })
      .finally(() => {
        if (pendingReloadRef.current === pendingReload) pendingReloadRef.current = null
      })
  }, [
    domainEngine.enabled,
    domainEngine.runtimeKey,
    domainEngine.session,
    domainEngine.syncEvent,
    hasHydratedProjectRef,
    inventoryMetadataHistoryRef,
    lastPersistedProjectRef,
    projectRef,
    queryClient,
    queryKey,
    setHistory,
    setPersistenceWarning,
    setProject,
    setSaveStatus,
  ])
}
