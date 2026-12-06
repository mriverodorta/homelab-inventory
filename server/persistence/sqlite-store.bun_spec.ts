import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  NAS_FINGERPRINT_VERSION,
  NETWORK_FINGERPRINT_VERSION,
  M2_AE_FINGERPRINT_VERSION,
  digestCatalogTemplate,
  type FingerprintVersion,
} from '../../packages/catalog-protocol/src/index.ts'
import { planHostAllocations } from '../../shared/compatibility/index.mjs'
import { CORE_MIGRATIONS } from './core/migrations/manifest.ts'
import { schema29ProductionShapeFixture } from './fixtures/schema-29-production-shape.ts'
import { buildCanonicalIdentityPlan } from './legacy/identity-plan.ts'
import { importLegacyCore } from './migration/core-importer.ts'
import { openManagedDatabase } from './sqlite/database.ts'
import { applyCommittedMigrations } from './sqlite/migrator.ts'
import { SqliteHomelabInventoryStore } from './sqlite-store.ts'
import nasV10Fixture from '../../packages/catalog-protocol/test/fixtures/server-specs-inventory-nas-v10.json'
import laptopV13Vectors from '../../packages/catalog-protocol/src/laptop-v13-vectors.json'
import { projectLocalLaptopForCatalog } from '../registry/laptop-local-projection.mjs'
import networkV11Fixture from '../../packages/catalog-protocol/test/fixtures/network/server-specs-inventory-network-v11.json'
import { projectLocalItemForCatalog } from '../registry/local-catalog-mapping.mjs'
import { AuthService } from '../auth/auth-service.mjs'
import { assertAuthenticationStoreShape, createAuthenticationStore } from '../auth/model.mjs'
import { SessionService } from '../auth/session-service.mjs'
import { createSharingSourceProvider } from '../sharing/source-provider.mjs'
import {
  ROUTING_CACHE_FORMAT_VERSION,
  ROUTING_PLANNER_VERSION,
} from '../../shared/engine/routing-cache-contract.mjs'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixtureStore(configure?: (snapshot: ReturnType<typeof schema29ProductionShapeFixture>) => void) {
  const root = await mkdtemp(join(tmpdir(), 'homelab-inventory-sqlite-store-'))
  roots.push(root)
  const handle = await openManagedDatabase({ filePath: join(root, 'core.sqlite'), schemaName: 'core' })
  await applyCommittedMigrations(handle, await Promise.all(CORE_MIGRATIONS.map(async (migration) => ({
    id: migration.id,
    sha256: migration.sha256,
    sql: await readFile(resolve(import.meta.dir, 'core/migrations/generated', migration.file), 'utf8'),
  }))))
  const snapshot = schema29ProductionShapeFixture()
  configure?.(snapshot)
  importLegacyCore({ database: handle.database, snapshot, identityPlan: buildCanonicalIdentityPlan(snapshot) })
  return new SqliteHomelabInventoryStore({
    core: handle,
    appVersion: '0.12.0',
    now: () => Date.parse('2026-08-12T01:00:00.000Z'),
  })
}

async function emptyFixtureStore() {
  return fixtureStore((snapshot) => {
    for (const table of Object.keys(snapshot.inventory) as (keyof typeof snapshot.inventory)[]) {
      snapshot.inventory[table] = [] as never
    }
    snapshot.project.placements = []
    snapshot.project.assignments = []
    snapshot.project.connections = []
    snapshot.project.compatibilityPolicy = { disabledHosts: [], ignoredWarningIds: [] }
    snapshot.registry.links = []
    snapshot.routingCache.entries = []
    snapshot.agents.devices = {}
    snapshot.notificationState.incidents = []
    snapshot.notificationState.deliveryJobs = []
    snapshot.meta.onboarding = {
      status: 'available',
      walkthroughStep: 0,
      sampleBatchId: 0,
      sampleInventoryRefs: [],
      sampleAssignmentIds: [],
      sampleConnectionIds: [],
    }
  })
}

function seedCurrentRoutingCache(store: SqliteHomelabInventoryStore) {
  store.setRoutingCache({
    version: ROUTING_CACHE_FORMAT_VERSION,
    plannerVersion: ROUTING_PLANNER_VERSION,
    geometryFingerprint: '2222222222222222',
    failures: [],
    entries: [{
      connectionId: 1,
      result: {
        route: {
          connection_id: 1,
          points: [
            { x: 600, y: 200 },
            { x: 600, y: 300 },
            { x: 660, y: 300 },
          ],
          manual_anchor_point_indexes: [1],
        },
        source_side: 'bottom',
        target_side: 'top',
        used_fallback: false,
        warning: null,
      },
    }],
    updatedAt: '2026-08-11T12:00:00.000Z',
  })
}

async function catalogTemplate(
  item: Record<string, unknown>,
  revision = 1,
  templateKey = 'cpu-example-cpu-200',
  fingerprintVersion?: FingerprintVersion,
) {
  const projection = await digestCatalogTemplate(item, { fingerprintVersion })
  return {
    templateKey,
    revision,
    fingerprintVersion: projection.fingerprintVersion,
    identityHash: projection.identityHash,
    contentHash: projection.contentHash,
    item: projection.item,
  }
}

describe('SQLite Homelab Inventory store facade', () => {
  test('rebinds retained scoped repositories after restore and clears all scoped subscriptions on close', async () => {
    const store = await fixtureStore()
    try {
      const canvas = store.createWorkspace(store.projectId, { type: 'canvas', name: 'Synthetic restore canvas', iconKey: 'network', colorKey: 'blue' })
        .workspaces.find(workspace => workspace.name === 'Synthetic restore canvas')!
      const scoped = store.forWorkspace(store.projectId, canvas.id)
      const events: unknown[] = []
      const unsubscribe = scoped.subscribeToProjectCommits(event => events.push(event))
      const oldDatabase = store.core.database
      const snapshot = await store.snapshotStores()
      await store.replaceStoresAtomically(snapshot)
      expect(store.core.database === oldDatabase).toBe(false)
      expect(scoped.context.sqlite === store.core.database).toBe(true)
      expect(store.forWorkspace(store.projectId, canvas.id) === scoped).toBe(true)
      expect(scoped.projects.getWorkbook(store.projectId).workspaces.some(workspace => workspace.id === canvas.id)).toBe(true)
      store.setWorkspace(store.projectId, canvas.id, scoped.getProject())
      expect(events).toHaveLength(1)
      store.close()
      expect(unsubscribe()).toBe(false)
      expect(store.core.closed).toBe(true)
    } finally { store.close() }
  })

  test('shares scoped commit subscriptions across requests without crossing canvas or database boundaries', async () => {
    const store = await fixtureStore()
    const isolated = await fixtureStore()
    try {
      const canvas = store.createWorkspace(store.projectId, { type: 'canvas', name: 'Synthetic second canvas', iconKey: 'network', colorKey: 'blue' })
        .workspaces.find(workspace => workspace.name === 'Synthetic second canvas')!
      const reader = store.forWorkspace(store.projectId, canvas.id)
      const writer = store.forWorkspace(store.projectId, canvas.id)
      expect(writer === reader).toBe(true)
      expect(reader.forWorkspace(store.projectId, store.workspaceId) === store).toBe(true)
      const own: unknown[] = [], other: unknown[] = [], separate: unknown[] = []
      const unsubscribe = reader.subscribeToProjectCommits(event => own.push(event))
      store.subscribeToProjectCommits(event => other.push(event))
      isolated.subscribeToProjectCommits(event => separate.push(event))
      const current = reader.getProject()
      store.setWorkspace(store.projectId, canvas.id, current)
      expect(own).toHaveLength(1)
      expect(own[0]).toMatchObject({ type: 'canonical-invalidated', baseRevision: current.revision, revision: current.revision! + 1 })
      await expect(writer.applyEnginePatch({
        baseRevision: current.revision!, patchSet: { revision: current.revision! + 1, forward: { kind: 'set-project-name', payload: { name: 'Stale' } } },
        responseBytes: new Uint8Array([1]),
      })).rejects.toThrow('stale')
      expect(own).toHaveLength(1)
      const revision = writer.getEngineRevision()
      await writer.applyEnginePatch({
        baseRevision: revision, patchSet: { revision: revision + 1, forward: { kind: 'patch-placements', payload: { upsert: [], remove_items: [] } } },
        responseBytes: new Uint8Array([1, 2]),
      })
      expect(own).toHaveLength(2)
      expect(own[1]).toMatchObject({ type: 'project-commit', baseRevision: revision, revision: revision + 1 })
      expect(other).toEqual([])
      expect(separate).toEqual([])
      unsubscribe()
      store.setWorkspace(store.projectId, canvas.id, reader.getProject())
      expect(own).toHaveLength(2)
      store.archiveWorkspace(store.projectId, canvas.id)
      expect(() => store.forWorkspace(store.projectId, canvas.id)).toThrow('was not found')
    } finally { store.close(); isolated.close() }
  })

  test('persists Custom PC motherboard resources and isolates different boards per canvas', async () => {
    const store = await emptyFixtureStore()
    try {
      store.createInventoryItems({ type: 'pcBuild', name: 'Synthetic custom PC' })
      for (const slots of [2, 4]) store.createInventoryItems({
        type: 'motherboard', name: `Synthetic board ${slots}`, specs: { formFactor: 'ATX' },
        compatibility: { host: {
          cpu: { socketCount: 1, sockets: ['AM5'], generations: ['Zen 4'] },
          memory: { slots, generations: ['DDR5'] },
          storageSlots: [{ id: 1, key: 'm2', label: 'M.2', count: 1, interfaces: ['NVMe'], formFactors: ['2280'] }],
          expansionSlots: [{ id: 1, key: 'pcie', label: 'PCIe', count: 1, interfaceFamily: 'pcie', mechanicalLanes: 16 }],
        } },
      })
      for (const [type, specs] of [
        ['cpu', { socket: 'AM5', generation: 'Zen 4' }],
        ['cpuCooler', { socket: 'AM5' }],
        ['ram', { capacityGb: 16, generation: 'DDR5' }],
        ['storage', { interface: 'NVMe', formFactor: '2280' }],
        ['gpu', {}], ['case', { supportedMotherboardFormFactors: ['ATX'] }], ['powerSupply', {}],
      ] as const) store.createInventoryItems({ type, name: `Synthetic ${type}`, specs })
      store.setProject({ ...store.getProject(), compatibilityPolicy: { disabledHosts: [{ hostType: 'pcBuild', hostId: 1 }], ignoredWarningIds: [] } })

      const assign = async (type: string, id = 1) => {
        const project = store.getProject()
        const candidate = { id: project.nextAssignmentId!, serverId: 'pcBuild:1', itemId: `${type}:${id}`, type, assignedAt: '2026-10-16T00:00:00.000Z' }
        const plan = planHostAllocations({ ...project, assignments: [...project.assignments, candidate] }, 'pcBuild:1')
        const allocation = plan.assignments.find((entry) => entry.id === candidate.id)!.allocation!
        expect(allocation, JSON.stringify({ type, results: plan.results, board: project.items['motherboard:1'] })).toBeDefined()
        const revision = store.getEngineRevision()
        await store.applyEnginePatch({ baseRevision: revision, patchSet: {
          revision: revision + 1, forward: { kind: 'patch-assignments', payload: {
            upsert: [{ id: candidate.id, host: { item_type: 'pcBuild', id: 1 }, item: { item_type: type, id }, component_type: type,
              assigned_at: candidate.assignedAt, allocation: { resource_type: allocation.resourceType, group_id: allocation.groupId ?? null, positions: allocation.positions } }],
            remove_assignment_ids: [],
          } },
        }, responseBytes: new Uint8Array([1]) })
      }
      for (const type of ['motherboard', 'cpu', 'cpuCooler', 'ram', 'storage', 'gpu', 'case', 'powerSupply']) await assign(type)
      const before = store.getProject()
      expect(before.assignments).toHaveLength(8)
      expect(before.assignments.every((assignment) => assignment.allocation?.positions[0] === 0)).toBe(true)
      const board = before.assignments.find((entry) => entry.type === 'motherboard')!
      await expect(store.applyEnginePatch({ baseRevision: before.revision!, patchSet: {
        revision: before.revision! + 1, forward: { kind: 'patch-assignments', payload: { upsert: [], remove_assignment_ids: [board.id] } },
      }, responseBytes: new Uint8Array([1]) })).rejects.toThrow()
      expect(store.getProject().assignments).toEqual(before.assignments)

      const ram = store.getEngineSnapshot().topology.assignments.find((entry) => entry.component_type === 'ram')!
      let revision = store.getEngineRevision()
      await store.applyEnginePatch({ baseRevision: revision, patchSet: {
        revision: ++revision, forward: { kind: 'patch-assignments', payload: { upsert: [], remove_assignment_ids: [ram.id] } },
      }, responseBytes: new Uint8Array([2]) })
      await store.applyEnginePatch({ baseRevision: revision, patchSet: {
        revision: ++revision, forward: { kind: 'patch-assignments', payload: { upsert: [ram], remove_assignment_ids: [] } },
      }, responseBytes: new Uint8Array([3]) })
      expect(store.getProject().assignments).toEqual(before.assignments)

      const secondary = store.createWorkspace(1, { type: 'canvas', name: 'Other board', iconKey: 'network', colorKey: 'green' }).workspaces.find((entry) => entry.name === 'Other board')!
      const empty = store.getWorkspace(1, secondary.id)
      const copied = before.assignments.map((assignment, index) => ({
        ...assignment, id: empty.nextAssignmentId! + index,
        itemId: assignment.type === 'motherboard' ? 'motherboard:2' : assignment.itemId,
      }))
      store.setWorkspace(1, secondary.id, { ...empty, assignments: copied.reverse() })
      expect(store.getWorkspace(1, secondary.id).assignments).toHaveLength(8)
      expect(store.getWorkspace(1, 2).assignments).toEqual(before.assignments)
      const secondBoard = store.getWorkspace(1, secondary.id).assignments.find((entry) => entry.type === 'motherboard')!
      const cpu = before.assignments.find((entry) => entry.type === 'cpu')!
      expect(() => store.core.database.query('UPDATE component_assignments SET resource_provider_assignment_id = ? WHERE id = ?')
        .run(secondBoard.id, cpu.id)).toThrow(/resource owner/iu)
      expect(() => store.core.database.query('UPDATE component_assignments SET resource_provider_assignment_id = NULL WHERE id = ?')
        .run(cpu.id)).toThrow(/resource owner/iu)

      const originalSlots = store.core.database.query('SELECT * FROM component_assignment_slots ORDER BY id').all()
      const motherboard = store.getProject().items['motherboard:1']
      store.updateInventoryItem({ type: 'motherboard', id: 1 }, { ...motherboard, name: 'Renamed board' })
      expect(store.core.database.query('SELECT * FROM component_assignment_slots ORDER BY id').all()).toEqual(originalSlots)
      expect(() => store.updateInventoryItem({ type: 'motherboard', id: 1 }, {
        ...motherboard, compatibility: { host: { ...motherboard.compatibility!.host, storageSlots: [] } },
      })).toThrow(/cannot be removed/iu)
      expect(store.core.database.query('PRAGMA foreign_key_check').all()).toEqual([])
      store.cache.invalidateTags(['project:1'])
      expect(store.getWorkspace(1, 2).assignments).toEqual(before.assignments)
      const bothCanvases = await store.snapshotStores()
      await store.replaceStoresAtomically(bothCanvases)
      expect(store.getWorkspace(1, 2).assignments).toEqual(before.assignments)
      expect(store.getWorkspace(1, secondary.id).assignments).toHaveLength(8)
      store.setWorkspace(1, secondary.id, { ...store.getWorkspace(1, secondary.id), assignments: [] })
      expect(store.getWorkspace(1, 2).assignments).toEqual(before.assignments)
      const snapshot = await store.snapshotStores()
      await store.replaceStoresAtomically(snapshot)
      expect(store.getWorkspace(1, 2).assignments).toEqual(before.assignments)
      expect(store.getPersistenceHealth()).toMatchObject({ ok: true })
    } finally { store.close() }
  })

  test('persists the Registry update reconciliation marker across store instances', async () => {
    const store = await emptyFixtureStore()
    try {
      expect(store.getCatalogUpdateReconciliationVersion()).toBe(0)
      store.markCatalogUpdateReconciliationComplete(1)
      expect(store.getCatalogUpdateReconciliationVersion()).toBe(1)
      expect(() => store.markCatalogUpdateReconciliationComplete(0)).toThrow(/version is invalid/iu)
    } finally {
      store.close()
    }
  })

  test('opens and saves project-scoped workspaces without changing the default store identity', async () => {
    const store = await emptyFixtureStore()
    try {
      const created = store.createProject({ name: 'Downsize plan' })
      const projectId = created.project.id
      const canvasId = created.defaultWorkspaceId

      expect(store.projectId).toBe(1)
      expect(store.workspaceId).toBe(2)
      expect(store.getProject().metadata).toMatchObject({ projectId: 1, workspaceId: 2 })
      expect(store.getWorkspace(1, 2).metadata).toMatchObject({ projectId: 1, workspaceId: 2 })
      expect(store.listProjects().map(({ id }) => id)).toEqual([1, projectId])
      expect(store.getWorkspace(projectId, canvasId)).toMatchObject({
        id: String(projectId),
        metadata: { projectId, workspaceId: canvasId },
        placements: [],
      })

      const scoped = store.getWorkspace(projectId, canvasId)
      const saved = store.setWorkspace(projectId, canvasId, {
        ...scoped,
        metadata: { ...scoped.metadata, name: 'Compact topology' },
      })
      expect(saved.metadata).toMatchObject({
        name: 'Compact topology',
        projectId,
        workspaceId: canvasId,
      })
      expect(store.getProject().metadata.name).not.toBe('Compact topology')
      expect(() => store.getWorkspace(1, canvasId)).toThrow(/not found/iu)
    } finally {
      store.close()
    }
  })

  test('keeps host assignments, connections, and cached routes isolated when another canvas returns the host to inventory', async () => {
    const store = await fixtureStore()
    try {
      const primary = store.getWorkspace(1, 2)
      const originalRoutes = store.core.database.query(`
        SELECT * FROM workspace_route_cache WHERE workspace_id = 2 ORDER BY id
      `).all()
      const secondary = store.createWorkspace(1, {
        type: 'canvas',
        name: 'Independent plan',
        iconKey: 'network',
        colorKey: 'green',
      }).workspaces.find((workspace) => workspace.name === 'Independent plan')!
      const empty = store.getWorkspace(1, secondary.id)

      expect(empty.assignments).toEqual([])
      expect(empty.connections).toEqual([])
      expect(empty.nextAssignmentId).toBeGreaterThan(Math.max(...primary.assignments.map((assignment) => assignment.id)))
      expect(empty.nextConnectionId).toBeGreaterThan(Math.max(...primary.connections.map((connection) => connection.id)))

      const hostAssignments = primary.assignments.filter((assignment) => assignment.serverId === 'server:7')
      const copied = store.setWorkspace(1, secondary.id, {
        ...empty,
        placements: [{ serverId: 'server:7', x: 144, y: 96 }],
        assignments: hostAssignments.map((assignment, index) => ({
          ...assignment,
          id: empty.nextAssignmentId! + index,
        })),
      })
      expect(copied.assignments).toHaveLength(hostAssignments.length)

      store.setWorkspace(1, secondary.id, {
        ...copied,
        placements: [],
        assignments: [],
        connections: [],
      })

      const preserved = store.getWorkspace(1, 2)
      expect(preserved.assignments).toEqual(primary.assignments)
      expect(preserved.connections).toEqual(primary.connections)
      expect(preserved.placements).toEqual(primary.placements)
      expect(store.core.database.query(`
        SELECT * FROM workspace_route_cache WHERE workspace_id = 2 ORDER BY id
      `).all()).toEqual(originalRoutes)
      expect(store.getWorkspace(1, secondary.id)).toMatchObject({
        placements: [],
        assignments: [],
        connections: [],
      })
    } finally {
      store.close()
    }
  })

  test('rejects assignment IDs already owned by another canvas without changing their owner', async () => {
    const store = await fixtureStore()
    try {
      const primary = store.getWorkspace(1, 2)
      const assignment = primary.assignments.find((candidate) => candidate.serverId === 'server:7')!
      const secondary = store.createWorkspace(1, {
        type: 'canvas',
        name: 'Collision test',
        iconKey: 'network',
        colorKey: 'green',
      }).workspaces.find((workspace) => workspace.name === 'Collision test')!
      const empty = store.getWorkspace(1, secondary.id)

      expect(() => store.setWorkspace(1, secondary.id, {
        ...empty,
        placements: [{ serverId: 'server:7', x: 144, y: 96 }],
        assignments: [assignment],
      })).toThrow(/different workspace/iu)
      expect(store.getWorkspace(1, 2).assignments).toEqual(primary.assignments)
      expect(store.getWorkspace(1, secondary.id).assignments).toEqual([])
    } finally {
      store.close()
    }
  })

  test('shares only connections belonging to each selected canvas', async () => {
    const store = await fixtureStore()
    try {
      const primary = store.getWorkspace(1, 2)
      const secondary = store.createWorkspace(1, {
        type: 'canvas',
        name: 'Share isolation',
        iconKey: 'network',
        colorKey: 'green',
      }).workspaces.find((workspace) => workspace.name === 'Share isolation')!
      const empty = store.getWorkspace(1, secondary.id)
      const network = primary.connections.find((connection) => connection.type === 'network')!
      store.setWorkspace(1, secondary.id, {
        ...empty,
        placements: primary.placements.filter((placement) => (
          ['switch:1', 'patchPanel:1'].includes(placement.serverId)
        )),
        connections: [{ ...structuredClone(network), id: empty.nextConnectionId! }],
      })
      const source = createSharingSourceProvider(store)
      const configuration = {
        share: { id: 1, projectId: 1, embedEnabled: false, resourceSnapshotIncluded: false },
        fieldDefinitionIds: [],
        tagIds: [],
      }

      const first = await source({
        ...configuration,
        views: [{ workspaceId: 2, viewType: 'canvas' }],
      })
      const second = await source({
        ...configuration,
        views: [{ workspaceId: secondary.id, viewType: 'canvas' }],
      })

      expect(first.views[0].connections.map((connection: any) => connection.id)).toEqual([1, 2])
      expect(second.views[0].connections.map((connection: any) => connection.id)).toEqual([empty.nextConnectionId])
      expect(store.getWorkspace(1, 2).connections).toEqual(primary.connections)
    } finally {
      store.close()
    }
  })

  test('duplicates a clean project-bound inventory record without copying instance relationships', async () => {
    const store = await fixtureStore()
    try {
      const target = store.createProject({ name: 'Downsize plan' })
      const duplicated = store.duplicateInventoryToProject(
        1,
        target.project.id,
        { type: 'server', id: 7 },
      )
      const duplicate = duplicated.project.items[`server:${duplicated.item.id}`] as any
      expect(duplicate).toMatchObject({
        type: 'server',
        scope: 'project',
        ownerProjectId: target.project.id,
      })
      expect(duplicate.serialNumber).toBeUndefined()

      const canonical = store.core.database.query(`
        SELECT a.item_id AS itemId, item.serial_number AS serialNumber
        FROM inventory_identity_aliases a
        JOIN inventory_items item ON item.id = a.item_id
        WHERE a.legacy_type_key = ? AND a.legacy_id = ?
      `).get('server', duplicated.item.id) as { itemId: number; serialNumber: string | null }
      expect(canonical.serialNumber).toBeNull()
      expect(store.core.database.query('SELECT project_id FROM project_inventory_memberships WHERE item_id = ?').all(canonical.itemId))
        .toEqual([{ project_id: target.project.id }])
      expect(store.listInventoryProjectIds({ type: 'server', id: duplicated.item.id })).toEqual([target.project.id])
      expect(store.core.database.query('SELECT count(*) AS count FROM agent_host_bindings WHERE host_item_id = ?').get(canonical.itemId))
        .toEqual({ count: 0 })
      expect(store.core.database.query('SELECT count(*) AS count FROM registry_links WHERE item_id = ?').get(canonical.itemId))
        .toEqual({ count: 0 })
      expect(store.core.database.query('SELECT count(*) AS count FROM component_assignments WHERE project_id = ? AND (host_item_id = ? OR component_item_id = ?)').get(target.project.id, canonical.itemId, canonical.itemId))
        .toEqual({ count: 0 })
      expect(store.core.database.query('SELECT count(*) AS count FROM workspace_placements WHERE project_id = ? AND item_id = ?').get(target.project.id, canonical.itemId))
        .toEqual({ count: 0 })
    } finally {
      store.close()
    }
  })

  test('copies private metadata while metadata edits preserve the engine revision', async () => {
    const store = await fixtureStore()
    try {
      const definition = store.inventoryMetadata.createDefinition({
        name: 'Lifecycle',
        fieldType: 'singleSelect',
        applicableItemTypes: ['server'],
        options: [{ label: 'Production', colorToken: 'green' }],
      })
      const tag = store.inventoryMetadata.createTag({ name: 'Critical', colorToken: 'red' })
      const beforeRevision = store.getEngineRevision()
      const beforeEngine = store.getEngineSnapshot()
      const beforeRoutes = store.core.database.query(`
        SELECT * FROM workspace_route_cache ORDER BY project_id, workspace_id, connection_id
      `).all()
      const commits: unknown[] = []
      const unsubscribe = store.subscribeToProjectCommits((event) => commits.push(event))
      const result = store.updateInventoryItemMetadata({ type: 'server', id: 7 }, {
        values: [{ definitionId: definition.id, value: definition.options[0].id }],
        tagIds: [tag.id],
      })

      expect(result.affectedMetadataRevisions).toEqual({ [result.itemId]: 2 })
      expect(result.metadata.revision).toBe(2)
      expect(store.getEngineRevision()).toBe(beforeRevision)
      expect(store.getEngineSnapshot()).toEqual(beforeEngine)
      expect(store.core.database.query(`
        SELECT * FROM workspace_route_cache ORDER BY project_id, workspace_id, connection_id
      `).all()).toEqual(beforeRoutes)
      expect(commits).toEqual([])
      unsubscribe()

      expect(() => store.updateInventoryItemMetadata({ type: 'server', id: 7 }, {
        expectedRevision: 1,
        values: [],
        tagIds: [],
      })).toThrow(/metadata changed/iu)
      expect(store.getInventoryItemMetadata({ type: 'server', id: 7 }).revision).toBe(2)

      store.duplicateInventoryItem({ type: 'server', id: 7 })
      const duplicate = store.getProject().items['server:8'] as any
      expect(duplicate).toBeDefined()
      expect(store.getInventoryItemMetadata({ type: 'server', id: 8 })).toMatchObject({
        values: [{ definitionId: definition.id, optionIds: [definition.options[0].id] }],
        tags: [{ id: tag.id, name: 'Critical' }],
      })

      const target = store.createProject({ name: 'Downsize plan' })
      const copied = store.duplicateInventoryToProject(1, target.project.id, { type: 'server', id: 7 })
      expect(store.getInventoryItemMetadata(copied.item)).toMatchObject({
        values: [{ definitionId: definition.id, optionIds: [definition.options[0].id] }],
        tags: [{ id: tag.id, name: 'Critical' }],
      })
    } finally {
      store.close()
    }
  })

  test('restores multiple metadata history snapshots without changing project topology', async () => {
    const store = await fixtureStore()
    try {
      const definition = store.inventoryMetadata.createDefinition({
        name: 'Owner', fieldType: 'shortText', applicableItemTypes: ['server', 'cpu'],
      })
      const tag = store.inventoryMetadata.createTag({ name: 'Review', colorToken: 'amber' })
      store.updateInventoryItemMetadata({ type: 'server', id: 7 }, {
        values: [{ definitionId: definition.id, value: 'Current server owner' }],
        tagIds: [tag.id],
      })
      const beforeRevision = store.getEngineRevision()

      const restored = store.restoreInventoryItemMetadataHistory([
        {
          ref: { type: 'server', id: 7 },
          metadata: { values: [{ definitionId: definition.id, value: 'Previous owner' }], tagIds: [] },
        },
      ])

      expect(restored.affectedMetadataRevisions).toEqual({ [restored.items[0].itemId]: 3 })
      expect(store.getEngineRevision()).toBe(beforeRevision)
      expect(store.getInventoryItemMetadata({ type: 'server', id: 7 })).toMatchObject({
        values: [{ definitionId: definition.id, value: 'Previous owner' }],
        tags: [],
      })
      expect(() => store.restoreInventoryItemMetadataHistory([
        { ref: { type: 'server', id: 7 }, metadata: { values: [], tagIds: [] } },
        { ref: { type: 'server', id: 7 }, metadata: { values: [], tagIds: [] } },
      ])).toThrow(/duplicate/iu)
    } finally {
      store.close()
    }
  })

  test('updates compatibility policy without changing topology or route cache', async () => {
    const store = await fixtureStore()
    const commits: unknown[] = []
    store.subscribeToProjectCommits((event) => commits.push(event))
    try {
      const beforeEngine = store.getEngineSnapshot()
      const beforeRoutes = store.core.database.query('SELECT * FROM workspace_route_cache ORDER BY id').all()
      const current = store.getProjectCompatibilityPolicy(1)
      const result = store.updateProjectCompatibilityPolicy(1, {
        expectedRevision: current.revision,
        policy: { disabledHosts: [{ hostType: 'server', hostId: 7 }], ignoredWarningIds: [] },
      })
      expect(result).toMatchObject({ revision: current.revision + 1 })
      expect(store.getProject().compatibilityPolicy).toEqual({
        disabledHosts: [{ hostType: 'server', hostId: 7 }],
        ignoredWarningIds: [],
      })
      expect(store.getEngineSnapshot()).toEqual(beforeEngine)
      expect(store.core.database.query('SELECT * FROM workspace_route_cache ORDER BY id').all()).toEqual(beforeRoutes)
      expect(commits).toEqual([])
    } finally {
      store.close()
    }
  })

  test('creates multiple inventory records with private metadata atomically', async () => {
    const store = await emptyFixtureStore()
    try {
      const definition = store.inventoryMetadata.createDefinition({
        name: 'Asset owner', fieldType: 'shortText', applicableItemTypes: ['server'],
      })
      const incompatible = store.inventoryMetadata.createDefinition({
        name: 'CPU batch', fieldType: 'shortText', applicableItemTypes: ['cpu'],
      })
      const tag = store.inventoryMetadata.createTag({ name: 'Production', colorToken: 'green' })
      const beforeRevision = store.getProject().revision

      store.createInventoryItems({ type: 'server', name: 'Metadata host' }, 2, {
        values: [{ definitionId: definition.id, value: 'Infrastructure' }],
        tagIds: [tag.id],
      })

      expect(store.getProject().revision).toBe(beforeRevision + 1)
      for (const id of [1, 2]) {
        expect(store.getInventoryItemMetadata({ type: 'server', id })).toMatchObject({
          values: [{ definitionId: definition.id, value: 'Infrastructure' }],
          tags: [{ id: tag.id, name: 'Production' }],
        })
      }

      expect(() => store.createInventoryItems({ type: 'server', name: 'Rejected host' }, 1, {
        values: [{ definitionId: incompatible.id, value: 'Batch A' }],
        tagIds: [],
      })).toThrow(/not applicable/iu)
      expect(Object.values(store.getProject().items).filter((item: any) => item.type === 'server')).toHaveLength(2)
    } finally {
      store.close()
    }
  })

  test('preserves private metadata through archive and restore and cascades it on permanent item deletion', async () => {
    const store = await emptyFixtureStore()
    try {
      store.createInventoryItems({ type: 'cpu', name: 'Metadata CPU' })
      const definition = store.inventoryMetadata.createDefinition({
        name: 'Asset owner', fieldType: 'shortText', applicableItemTypes: ['cpu'],
      })
      const tag = store.inventoryMetadata.createTag({ name: 'Lab', colorToken: 'blue' })
      store.updateInventoryItemMetadata({ type: 'cpu', id: 1 }, {
        values: [{ definitionId: definition.id, value: 'Infrastructure' }],
        tagIds: [tag.id],
      })

      store.archiveInventoryItems([{ type: 'cpu', id: 1 }])
      expect(store.getInventoryItemMetadata({ type: 'cpu', id: 1 })).toMatchObject({
        values: [{ definitionId: definition.id, value: 'Infrastructure' }],
        tags: [{ id: tag.id }],
      })
      store.restoreInventoryItems([{ type: 'cpu', id: 1 }])
      expect(store.getInventoryItemMetadata({ type: 'cpu', id: 1 }).values).toHaveLength(1)

      store.archiveInventoryItems([{ type: 'cpu', id: 1 }])
      store.deleteInventoryItems([{ type: 'cpu', id: 1 }])
      expect(store.core.database.query(
        'SELECT count(*) AS count FROM inventory_custom_field_values',
      ).get()).toEqual({ count: 0 })
      expect(store.core.database.query(
        'SELECT count(*) AS count FROM inventory_item_tags',
      ).get()).toEqual({ count: 0 })
    } finally {
      store.close()
    }
  })

  test('creates project-bound inventory by default through the scoped facade', async () => {
    const store = await emptyFixtureStore()
    try {
      const target = store.createProject({ name: 'New lab' })
      const project = store.createInventoryItemsForProject(target.project.id, {
        type: 'cpu',
        name: 'Planning CPU',
        serialNumber: 'local-only',
      })
      expect(project.items['cpu:1']).toMatchObject({
        name: 'Planning CPU',
        scope: 'project',
        ownerProjectId: target.project.id,
      })
      const row = store.core.database.query(`
        SELECT scope, owner_project_id AS ownerProjectId
        FROM inventory_items item
        JOIN inventory_identity_aliases alias ON alias.item_id = item.id
        WHERE alias.legacy_type_key = 'cpu' AND alias.legacy_id = 1
      `).get()
      expect(row).toEqual({ scope: 'project', ownerProjectId: target.project.id })
    } finally {
      store.close()
    }
  })

  test('projects relational state into the current engine contract', async () => {
    const store = await fixtureStore()
    try {
      const project = store.getProject()
      expect(project.revision).toBe(8)
      expect(project.assignments[2].allocation).toMatchObject({
        resourceType: 'storage',
        resourceKey: 'm2-storage',
        groupId: 1,
        positions: [0],
      })
      expect(store.getEngineSnapshot().topology.assignments[2].allocation).toEqual({
        resource_type: 'storage',
        group_id: 1,
        positions: [0],
      })
      expect(store.getDatabaseStatus()).toMatchObject({ schemaVersion: CORE_MIGRATIONS.length })
      expect(store.getPersistenceHealth()).toMatchObject({ ok: true, engine: 'sqlite' })
    } finally {
      store.close()
    }
  })

  test('applies targeted engine patches atomically and emits one commit', async () => {
    const store = await fixtureStore()
    const commits: unknown[] = []
    const unsubscribe = store.subscribeToProjectCommits((event) => commits.push(event))
    try {
      const routingCache = store.getRoutingCache()
      const project = await store.applyEnginePatch({
        baseRevision: 8,
        patchSet: {
          revision: 9,
          inverse: {
            kind: 'patch-placements',
            payload: {
              upsert: [{ item: { item_type: 'server', id: 7 }, x: 120, y: 240 }],
              remove_items: [],
            },
          },
          forward: {
            kind: 'patch-placements',
            payload: {
              upsert: [{ item: { item_type: 'server', id: 7 }, x: 144, y: 252 }],
              remove_items: [],
            },
          },
        },
        responseBytes: Uint8Array.from([1, 2, 3]),
      })

      expect(project.revision).toBe(9)
      expect(project.placements).toContainEqual({ serverId: 'server:7', x: 144, y: 252 })
      expect(store.getRoutingCache()).toEqual(routingCache)
      expect(commits).toEqual([{
        type: 'project-commit',
        baseRevision: 8,
        revision: 9,
        responseBytes: Uint8Array.from([1, 2, 3]),
      }])
      await expect(store.applyEnginePatch({
        baseRevision: 8,
        patchSet: { revision: 9, forward: { kind: 'set-project-name', payload: { name: 'Stale' } } },
        responseBytes: new Uint8Array(),
      })).rejects.toThrow(/stale/iu)
    } finally {
      unsubscribe()
      store.close()
    }
  })

  test('persists routing cache without advancing authoritative revisions', async () => {
    const store = await fixtureStore()
    try {
      const before = store.getEngineRevision()
      expect(store.getRoutingCache()).toMatchObject({ plannerVersion: 'fixture-planner', entries: [expect.any(Object)] })
      const next = store.setRoutingCache({
        version: ROUTING_CACHE_FORMAT_VERSION,
        plannerVersion: ROUTING_PLANNER_VERSION,
        geometryFingerprint: '2222222222222222',
        failures: [],
        entries: [{
          connectionId: 1,
          result: { route: { connection_id: 1, points: [], manual_anchor_point_indexes: [] } },
        }],
        updatedAt: null,
      })
      expect(next.plannerVersion).toBe(ROUTING_PLANNER_VERSION)
      expect(next.entries[0].connectionId).toBe(1)
      expect(store.getEngineRevision()).toBe(before)
    } finally {
      store.close()
    }
  })

  test('persists presentation and geometry properties without canonical engine invalidation', async () => {
    const store = await fixtureStore()
    const commits: unknown[] = []
    const unsubscribe = store.subscribeToProjectCommits((event) => commits.push(event))
    try {
      const beforeProject = store.getProject()
      const beforeEngine = store.getEngineSnapshot()
      const beforeCache = store.getRoutingCache()
      const beforeRelations = {
        assignments: structuredClone(beforeProject.assignments),
        placements: structuredClone(beforeProject.placements),
        connections: structuredClone(beforeProject.connections),
      }

      const presentation = store.updateInventoryItemProperties(
        { type: 'server', id: 7 },
        { displayName: 'Presentation only' },
      )
      expect(presentation.effects).toEqual({
        topology: false,
        geometry: null,
        compatibility: null,
        presentation: { projectIds: [1], itemRefs: [{ type: 'server', id: 7 }] },
      })
      expect(presentation.data.revision).toBe(beforeProject.revision)

      const geometry = store.updateInventoryItemProperties(
        { type: 'server', id: 7 },
        { displayName: 'Presentation only', canvasOrientation: 'vertical' },
      )
      expect(geometry.effects).toMatchObject({
        topology: false,
        geometry: { projectIds: [1], workspaceIds: [2], itemRefs: [{ type: 'server', id: 7 }] },
        compatibility: null,
      })
      expect(geometry.data.revision).toBe(beforeProject.revision)
      expect(store.getEngineSnapshot()).toEqual(beforeEngine)
      expect(store.getRoutingCache()).toEqual(beforeCache)
      expect({
        assignments: geometry.data.assignments,
        placements: geometry.data.placements,
        connections: geometry.data.connections,
      }).toEqual(beforeRelations)
      expect(commits).toEqual([])
    } finally {
      unsubscribe()
      store.close()
    }
  })

  test('advances topology only when an inventory definition changes engine inputs', async () => {
    const store = await emptyFixtureStore()
    try {
      let project = store.createInventoryItems({
        type: 'switch',
        name: 'Edge switch',
        manufacturer: 'Example',
        model: 'E1',
        ports: [],
      })
      const item = Object.values(project.items).find((candidate) => candidate.type === 'switch')!
      const baseRevision = project.revision

      const descriptive = store.updateInventoryItem({ type: 'switch', id: item.id }, {
        ...item,
        name: 'Renamed edge switch',
        manufacturer: 'Example Networks',
        model: 'E1 Plus',
        serialNumber: 'private-instance-value',
        notes: 'Local note',
      })
      expect(descriptive.effects).toMatchObject({
        topology: false,
        geometry: null,
        presentation: { itemRefs: [{ type: 'switch', id: item.id }] },
      })
      expect(descriptive.data.revision).toBe(baseRevision)

      const topology = store.updateInventoryItem({ type: 'switch', id: item.id }, {
        ...descriptive.data.items[`switch:${item.id}`],
        ports: [{ id: 1, kind: 'switch-port', type: 'rj45', slotNumber: 1, speed: '1G' }],
      })
      expect(topology.effects.topology).toBe(true)
      expect(topology.data.revision).toBe(baseRevision + 1)
      expect(topology.data.items[`switch:${item.id}`].ports).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  test('round-trips canonical 2.5 Gbps switch port speeds using the existing UI label', async () => {
    const store = await emptyFixtureStore()
    try {
      const created = store.createInventoryItems({
        type: 'switch',
        name: '2.5 Gbps edge switch',
        ports: Array.from({ length: 4 }, (_, index) => ({
          id: index + 1,
          kind: 'switch-port',
          type: 'rj45',
          slotNumber: index + 1,
          role: 'access',
        } as const)),
      })
      const item = Object.values(created.items).find((candidate) => candidate.type === 'switch')!

      const updated = store.updateInventoryItem({ type: 'switch', id: item.id }, {
        ...item,
        ports: item.ports!.map((port) => ({ ...port, speed: '2.5G' })),
      })

      expect(store.core.database.query(`
        SELECT details.speed_bps AS speedBps
        FROM item_port_details details
        JOIN inventory_ports port ON port.id = details.port_id
        WHERE port.item_id = ?
        ORDER BY details.slot_number
      `).all(item.id)).toEqual(Array.from({ length: 4 }, () => ({ speedBps: 2_500_000_000 })))
      expect(updated.data.items[`switch:${item.id}`].ports?.map((port) => port.speed))
        .toEqual(['2.5G', '2.5G', '2.5G', '2.5G'])
      expect(store.getProject().items[`switch:${item.id}`].ports?.map((port) => port.speed))
        .toEqual(['2.5G', '2.5G', '2.5G', '2.5G'])
    } finally {
      store.close()
    }
  })

  test('invalidates authoritative read models only for canonical mutations', async () => {
    const store = await fixtureStore()
    try {
      store.getProject()
      store.getProject()
      const beforeRouteCache = store.cache.diagnostics()
      store.setRoutingCache({
        version: 1,
        plannerVersion: 'planner-cache-test',
        geometryFingerprint: 'geometry-cache-test',
        obstacles: [],
        failures: [],
        entries: [],
      })
      store.getProject()
      expect(store.cache.diagnostics().hits).toBe(beforeRouteCache.hits + 1)

      const cpu = store.getProject().items['cpu:3']
      store.updateInventoryItem({ type: 'cpu', id: 3 }, { ...cpu, name: 'Cache-invalidating CPU' })
      expect(store.cache.diagnostics().entries).toBe(1)
      expect(store.getProject().items['cpu:3'].name).toBe('Cache-invalidating CPU')
    } finally {
      store.close()
    }
  })

  test('updates one connection route without rebuilding unrelated topology', async () => {
    const store = await fixtureStore()
    try {
      const before = store.getProject()
      const unchanged = structuredClone(before.connections[1])
      const project = await store.applyEnginePatch({
        baseRevision: 8,
        patchSet: {
          revision: 9,
          forward: {
            kind: 'set-connection-route',
            payload: {
              connection_id: 1,
              route: {
                source_side: 'right',
                target_side: 'left',
                bend_points: [{ x: 612, y: 288 }, { x: 648, y: 288 }],
                avoid_cable_overlap: true,
              },
            },
          },
        },
        responseBytes: Uint8Array.from([4]),
      })
      expect(project.connections[0].route).toEqual({
        sourceSide: 'right',
        targetSide: 'left',
        bendPoints: [{ x: 612, y: 288 }, { x: 648, y: 288 }],
        avoidCableOverlap: true,
      })
      expect(project.connections[1]).toEqual(unchanged)
    } finally {
      store.close()
    }
  })

  test('preserves every occupied slot for multi-position assignments', async () => {
    const store = await fixtureStore()
    try {
      const database = store.core.database
      database.query(`
        UPDATE host_resource_groups SET slot_count = 2
        WHERE host_item_id = 1 AND resource_type = 'storage'
      `).run()
      const group = database.query(`
        SELECT id FROM host_resource_groups
        WHERE host_item_id = 1 AND resource_type = 'storage'
      `).get() as { id: number }
      const secondSlotId = 10_000
      database.query(`
        INSERT INTO host_resource_slots (
          id, resource_group_id, host_item_id, position, label, single_capacity, created_at_ms
        ) VALUES (?, ?, 1, 2, 'M.2 storage 2', 1, ?)
      `).run(secondSlotId, group.id, Date.parse('2026-08-12T01:00:00.000Z'))
      database.query('INSERT INTO storage_slots (id) VALUES (?)').run(secondSlotId)

      const current = store.getEngineSnapshot().topology.assignments[2]
      await store.applyEnginePatch({
        baseRevision: 8,
        patchSet: {
          revision: 9,
          forward: {
            kind: 'patch-assignments',
            payload: {
              upsert: [{
                ...current,
                allocation: { resource_type: 'storage', group_id: 1, positions: [0, 1] },
              }],
              remove_assignment_ids: [],
            },
          },
        },
        responseBytes: Uint8Array.from([5]),
      })

      expect(store.getProject().assignments[2].allocation?.positions).toEqual([0, 1])
      expect(database.query(`
        SELECT count(*) AS count FROM component_assignment_slots WHERE assignment_id = 3
      `).get()).toEqual({ count: 2 })
    } finally {
      store.close()
    }
  })

  test('persists a compatible expansion slot when a GPU is removed and assigned again', async () => {
    const store = await fixtureStore((snapshot) => {
      snapshot.inventory.servers[0].compatibility.host.maxExpansionPowerWatts = 75
      snapshot.inventory.servers[0].compatibility.host.expansionSlots = [{
        id: 1,
        key: 'pcie-slot',
        label: 'PCIe slot',
        count: 1,
        interfaceFamily: 'pcie',
        pcieGeneration: 3,
        mechanicalLanes: 8,
        electricalLanes: 8,
        acceptedHeights: ['low-profile'],
        maxSlotWidth: 1,
        maxPowerWatts: 75,
      }]
      snapshot.inventory.gpus.push({
        id: 1,
        name: 'AMD Radeon RX 640',
        manufacturer: 'AMD',
        specs: { formFactor: 'Low Profile', slotWidth: 1, pcie: 'PCIe 3.0 x8' },
        compatibility: {
          requirements: {
            expansion: {
              interfaceFamily: 'pcie',
              pcieGeneration: 3,
              connectorLanes: 8,
              minimumElectricalLanes: 8,
              height: 'low-profile',
              slotWidth: 1,
              powerWatts: 50,
            },
          },
        },
      })
      snapshot.project.compatibilityPolicy = { disabledHosts: [], ignoredWarningIds: [] }
    })
    try {
      const assignedAt = '2026-08-14T12:00:00.000Z'
      const candidate = {
        id: 5,
        serverId: 'server:7',
        itemId: 'gpu:1',
        type: 'gpu' as const,
        assignedAt,
      }
      const plan = planHostAllocations({
        ...store.getProject(),
        assignments: [...store.getProject().assignments, candidate],
      }, candidate.serverId)
      const planned = plan.assignments.find((assignment) => assignment.id === candidate.id)!
      expect(plan.results.find((result) => result.assignmentId === candidate.id)).toMatchObject({
        status: 'compatible',
        findings: [],
      })
      expect(planned.allocation).toEqual({
        resourceType: 'expansion',
        groupId: 1,
        positions: [0],
      })

      const engineAssignment = {
        id: candidate.id,
        host: { item_type: 'server', id: 7 },
        item: { item_type: 'gpu', id: 1 },
        component_type: 'gpu',
        assigned_at: assignedAt,
        allocation: {
          resource_type: planned.allocation!.resourceType,
          group_id: planned.allocation!.groupId ?? null,
          positions: planned.allocation!.positions,
        },
      }
      let revision = store.getEngineRevision()
      await store.applyEnginePatch({
        baseRevision: revision,
        patchSet: {
          revision: ++revision,
          forward: {
            kind: 'patch-assignments',
            payload: { upsert: [engineAssignment], remove_assignment_ids: [] },
          },
        },
        responseBytes: Uint8Array.from([8]),
      })

      const persistedAllocation = () => store.core.database.query(`
        SELECT assignment.resource_slot_id AS resourceSlotId,
               slot.resource_slot_id AS assignedSlotId,
               slot.host_item_id AS hostItemId,
               resource.position
        FROM component_assignments assignment
        JOIN component_assignment_slots slot ON slot.assignment_id = assignment.id
        JOIN host_resource_slots resource ON resource.id = slot.resource_slot_id
        WHERE assignment.id = ?
      `).get(candidate.id) as {
        resourceSlotId: number
        assignedSlotId: number
        hostItemId: number
        position: number
      } | null
      expect(persistedAllocation()).toMatchObject({
        resourceSlotId: expect.any(Number),
        assignedSlotId: expect.any(Number),
        hostItemId: 1,
        position: 1,
      })
      expect(persistedAllocation()!.resourceSlotId).toBe(persistedAllocation()!.assignedSlotId)

      await store.applyEnginePatch({
        baseRevision: revision,
        patchSet: {
          revision: ++revision,
          forward: {
            kind: 'patch-assignments',
            payload: { upsert: [], remove_assignment_ids: [candidate.id] },
          },
        },
        responseBytes: Uint8Array.from([9]),
      })
      expect(persistedAllocation()).toBeNull()

      await store.applyEnginePatch({
        baseRevision: revision,
        patchSet: {
          revision: ++revision,
          forward: {
            kind: 'patch-assignments',
            payload: { upsert: [engineAssignment], remove_assignment_ids: [] },
          },
        },
        responseBytes: Uint8Array.from([10]),
      })
      expect(persistedAllocation()).toMatchObject({ hostItemId: 1, position: 1 })
      expect(store.getProject().assignments.find((assignment) => assignment.id === candidate.id)?.allocation)
        .toEqual({ resourceType: 'expansion', resourceKey: 'pcie-slot', groupId: 1, positions: [0] })
    } finally {
      store.close()
    }
  })

  test('removes assigned components without mistaking cascaded slot rows for missing assignments', async () => {
    const store = await fixtureStore()
    try {
      const database = store.core.database
      const assignmentId = 3
      const baseRevision = store.getEngineRevision()
      database.query(`
        UPDATE host_resource_groups SET slot_count = 2
        WHERE host_item_id = 1 AND resource_type = 'storage'
      `).run()
      const group = database.query(`
        SELECT id FROM host_resource_groups
        WHERE host_item_id = 1 AND resource_type = 'storage'
      `).get() as { id: number }
      const secondSlotId = 10_001
      database.query(`
        INSERT INTO host_resource_slots (
          id, resource_group_id, host_item_id, position, label, single_capacity, created_at_ms
        ) VALUES (?, ?, 1, 2, 'M.2 storage 2', 1, ?)
      `).run(secondSlotId, group.id, Date.parse('2026-08-12T01:00:00.000Z'))
      database.query('INSERT INTO storage_slots (id) VALUES (?)').run(secondSlotId)
      database.query(`
        INSERT INTO component_assignment_slots (
          project_id, workspace_id, assignment_id, host_item_id, resource_slot_id, position
        ) VALUES (1, 2, ?, 1, ?, 1)
      `).run(assignmentId, secondSlotId)
      expect(database.query(`
        SELECT count(*) AS count FROM component_assignment_slots WHERE assignment_id = ?
      `).get(assignmentId)).toEqual({ count: 2 })

      await store.applyEnginePatch({
        baseRevision,
        patchSet: {
          revision: baseRevision + 1,
          forward: {
            kind: 'patch-assignments',
            payload: { upsert: [], remove_assignment_ids: [assignmentId] },
          },
        },
        responseBytes: Uint8Array.from([6]),
      })

      expect(store.getProject().assignments.some((assignment) => assignment.id === assignmentId)).toBe(false)
      expect(database.query(`
        SELECT count(*) AS count FROM component_assignment_slots WHERE assignment_id = ?
      `).get(assignmentId)).toEqual({ count: 0 })
      expect(store.getEngineRevision()).toBe(baseRevision + 1)

      await expect(store.applyEnginePatch({
        baseRevision: baseRevision + 1,
        patchSet: {
          revision: baseRevision + 2,
          forward: {
            kind: 'patch-assignments',
            payload: { upsert: [], remove_assignment_ids: [assignmentId] },
          },
        },
        responseBytes: Uint8Array.from([7]),
      })).rejects.toThrow(`Assignment ${assignmentId} does not exist.`)
      expect(store.getEngineRevision()).toBe(baseRevision + 1)
    } finally {
      store.close()
    }
  })

  test('removes connections without mistaking cascaded topology rows for missing connections', async () => {
    const store = await fixtureStore()
    try {
      const database = store.core.database
      const connectionId = 1
      const baseRevision = store.getEngineRevision()
      const connection = store.getEngineSnapshot().topology.connections
        .find((candidate) => candidate.id === connectionId)
      expect(connection).toBeDefined()
      expect(database.query(`
        SELECT count(*) AS count FROM connection_endpoints WHERE connection_id = ?
      `).get(connectionId)).toEqual({ count: 2 })

      await store.applyEnginePatch({
        baseRevision,
        patchSet: {
          revision: baseRevision + 1,
          forward: { kind: 'remove-connection', payload: { connection: connection! } },
        },
        responseBytes: Uint8Array.from([8]),
      })

      expect(store.getProject().connections.some((candidate) => candidate.id === connectionId)).toBe(false)
      expect(database.query(`
        SELECT count(*) AS count FROM connection_endpoints WHERE connection_id = ?
      `).get(connectionId)).toEqual({ count: 0 })
      expect(store.getEngineRevision()).toBe(baseRevision + 1)

      await expect(store.applyEnginePatch({
        baseRevision: baseRevision + 1,
        patchSet: {
          revision: baseRevision + 2,
          forward: { kind: 'remove-connection', payload: { connection: connection! } },
        },
        responseBytes: Uint8Array.from([9]),
      })).rejects.toThrow(`Connection ${connectionId} does not exist.`)
      expect(store.getEngineRevision()).toBe(baseRevision + 1)
    } finally {
      store.close()
    }
  })

  test('replaces a submitted project atomically with one invalidation revision', async () => {
    const store = await fixtureStore()
    const commits: unknown[] = []
    store.subscribeToProjectCommits((event) => commits.push(event))
    try {
      const current = store.getProject()
      const next = store.setProject({
        ...current,
        metadata: { ...current.metadata, name: 'Replanned Lab' },
        placements: current.placements.map((placement) => (
          placement.serverId === 'server:7' ? { ...placement, x: 168 } : placement
        )),
        compatibilityPolicy: { disabledHosts: [], ignoredWarningIds: [] },
      })
      expect(next.revision).toBe(9)
      expect(next.metadata.name).toBe('Replanned Lab')
      expect(next.placements.find(({ serverId }) => serverId === 'server:7')?.x).toBe(168)
      expect(next.compatibilityPolicy).toEqual({ disabledHosts: [], ignoredWarningIds: [] })
      expect(commits).toEqual([{
        type: 'canonical-invalidated',
        baseRevision: 8,
        revision: 9,
      }])
    } finally {
      store.close()
    }
  })

  test('creates quantities and duplicates clean records with relational identities', async () => {
    const store = await fixtureStore()
    try {
      let project = store.createInventoryItems({ type: 'switch', name: 'Edge Switch' }, 2)
      const createdSwitches = Object.values(project.items).filter((item) => item.type === 'switch' && item.name.startsWith('Edge Switch'))
      expect(createdSwitches.map(({ name }) => name)).toEqual(['Edge Switch #1', 'Edge Switch #2'])

      project = store.createInventoryItems({
        type: 'powerAdapter',
        name: 'OEM 90W',
        specs: { wattageWatts: 90, connector: 'Slim tip' },
      }, 2)
      const adapters = Object.values(project.items).filter((item) => item.type === 'powerAdapter' && item.name === 'OEM 90W')
      expect(adapters).toHaveLength(2)
      expect(adapters.every((item) => item.ports?.[0]?.type === 'ac-input')).toBe(true)

      const source = createdSwitches[0]
      project = store.duplicateInventoryItem({ type: 'switch', id: source.id }, 1)
      expect(Object.values(project.items).some((item) => item.type === 'switch' && item.name === 'Edge Switch #3')).toBe(true)
      expect(store.core.database.query(`
        SELECT count(*) AS count
        FROM inventory_identity_aliases
        WHERE legacy_type_key IN ('switch', 'powerAdapter')
      `).get()).toMatchObject({ count: expect.any(Number) })
    } finally {
      store.close()
    }
  })

  test('archives, restores, deletes, and updates properties atomically', async () => {
    const store = await fixtureStore()
    try {
      let project = store.createInventoryItems({ type: 'cpu', name: 'Lifecycle CPU' })
      const cpu = Object.values(project.items).find((item) => item.type === 'cpu' && item.name === 'Lifecycle CPU')!
      project = store.updateInventoryItemProperties(
        { type: 'cpu', id: cpu.id },
        { source: 'agent', nested: { value: 1 } },
      ).data
      expect(project.items[`cpu:${cpu.id}`].properties).toEqual({ source: 'agent', nested: '{"value":1}' })

      project = store.archiveInventoryItems([{ type: 'cpu', id: cpu.id }])
      expect(project.items[`cpu:${cpu.id}`].archivedAt).toBeTruthy()
      project = store.restoreInventoryItems([{ type: 'cpu', id: cpu.id }])
      expect(project.items[`cpu:${cpu.id}`].archivedAt).toBeUndefined()
      expect(() => store.deleteInventoryItems([{ type: 'cpu', id: cpu.id }])).toThrow(/Archive/iu)
      store.archiveInventoryItems([{ type: 'cpu', id: cpu.id }])
      project = store.deleteInventoryItems([{ type: 'cpu', id: cpu.id }])
      expect(project.items[`cpu:${cpu.id}`]).toBeUndefined()
    } finally {
      store.close()
    }
  })

  test('blocks lifecycle changes while relational dependencies remain', async () => {
    const store = await fixtureStore()
    try {
      const report = store.getInventoryDependencies({ type: 'server', id: 7 })
      expect(report.blocked).toBe(true)
      expect(report.reasons.map(({ kind }) => kind)).toContain('canvas-placement')
      expect(() => store.archiveInventoryItems([{ type: 'server', id: 7 }])).toThrow(/dependencies/iu)
    } finally {
      store.close()
    }
  })

  test('updates connected equipment while preserving relational port identities', async () => {
    const store = await fixtureStore()
    try {
      const beforePort = store.core.database.query(`
        SELECT p.id
        FROM inventory_ports p
        JOIN port_identity_aliases a ON a.port_id = p.id
        WHERE a.legacy_item_type_key = 'switch'
          AND a.legacy_item_id = 1
          AND a.legacy_port_id = 1
      `).get() as { id: number }
      const beforeEndpoint = store.core.database.query(`
        SELECT port_id FROM connection_endpoints
        WHERE connection_id = 1 AND role = 'source'
      `).get()

      const project = store.updateInventoryItem({ type: 'switch', id: 1 }, {
        name: 'Renamed Example Switch',
        manufacturer: 'Example Networks',
        specs: { management: 'Managed', switchingCapacityGbps: 20, fanless: true },
        ports: [{
          id: 1,
          kind: 'switch-port',
          type: 'rj45',
          slotNumber: 1,
          speed: '1G',
          role: 'access',
          label: 'LAN 1',
          origin: 'fixed',
        }],
      }).data

      expect(project.items['switch:1']).toMatchObject({
        name: 'Renamed Example Switch',
        ports: [{ id: 1, label: 'LAN 1', speed: '1G' }],
      })
      expect(store.core.database.query(`
        SELECT p.id
        FROM inventory_ports p
        JOIN port_identity_aliases a ON a.port_id = p.id
        WHERE a.legacy_item_type_key = 'switch'
          AND a.legacy_item_id = 1
          AND a.legacy_port_id = 1
      `).get()).toEqual(beforePort)
      expect(store.core.database.query(`
        SELECT port_id FROM connection_endpoints
        WHERE connection_id = 1 AND role = 'source'
      `).get()).toEqual(beforeEndpoint)

      expect(() => store.updateInventoryItem({ type: 'switch', id: 1 }, {
        ...project.items['switch:1'],
        ports: [{ ...project.items['switch:1'].ports![0], speed: '10G' }],
      })).toThrow(/Connected port 1/iu)
    } finally {
      store.close()
    }
  })

  test('updates host compatibility without orphaning assigned resource slots', async () => {
    const store = await fixtureStore()
    try {
      const before = store.getProject()
      const storageAssignment = before.assignments.find((assignment) => assignment.id === 3)!
      const beforeSlot = store.core.database.query(
        'SELECT resource_slot_id FROM component_assignments WHERE id = 3',
      ).get()
      const server = before.items['server:7']
      const project = store.updateInventoryItem({ type: 'server', id: 7 }, {
        ...server,
        name: 'Updated Example Micro Host',
        compatibility: {
          ...server.compatibility,
          host: {
            ...server.compatibility?.host,
            memory: { ...server.compatibility?.host?.memory, maxSpeedMt: 3200 },
          },
        },
      }).data

      expect(project.items['server:7'].name).toBe('Updated Example Micro Host')
      expect(project.items['server:7'].compatibility?.host?.memory?.maxSpeedMt).toBe(3200)
      expect(project.assignments.find((assignment) => assignment.id === 3)).toEqual(storageAssignment)
      expect(store.core.database.query(
        'SELECT resource_slot_id FROM component_assignments WHERE id = 3',
      ).get()).toEqual(beforeSlot)
    } finally {
      store.close()
    }
  })

  test('changes NAS power configuration through the dedicated atomic command', async () => {
    const store = await fixtureStore()
    try {
      const created = store.createInventoryItems({
        type: 'nas',
        name: 'Internal NAS',
        specs: { driveBays: 4, powerConfiguration: 'internal-psu' },
      })
      const nas = Object.values(created.items).find((item) => item.type === 'nas')!
      expect(nas.ports?.some((port) => port.type === 'ac-input')).toBe(true)

      const result = store.changeNasPowerConfiguration(
        { type: 'nas', id: nas.id },
        'external-adapter',
      ) as any
      expect(result.status).toBe('applied')
      expect(result.project.items[`nas:${nas.id}`]).toMatchObject({
        specs: { driveBays: 4, powerConfiguration: 'external-adapter' },
      })
      expect(result.project.items[`nas:${nas.id}`].ports ?? []).toEqual([])
    } finally {
      store.close()
    }
  })

  test('blocks a fixed-adapter topology update while a replaceable adapter is assigned', async () => {
    const store = await emptyFixtureStore()
    try {
      let project = store.createInventoryItems({
        type: 'nas',
        name: 'Replaceable adapter NAS',
        specs: { powerConfiguration: 'external-adapter' },
        compatibility: { host: { power: {
          configuration: 'external-adapter',
          adapterDisposition: 'replaceable',
          connector: 'barrel',
          adapterRequired: true,
        } } },
      })
      const nas = Object.values(project.items).find((item) => item.type === 'nas')!
      project = store.createInventoryItems({
        type: 'powerAdapter',
        name: 'NAS adapter',
        specs: { wattageWatts: 65, connector: 'barrel' },
      })
      const adapter = Object.values(project.items).find((item) => item.type === 'powerAdapter')!
      project = store.setProject({
        ...project,
        assignments: [{
          id: 1,
          serverId: `nas:${nas.id}`,
          itemId: `powerAdapter:${adapter.id}`,
          type: 'powerAdapter',
          assignedAt: '2026-08-14T00:00:00.000Z',
        }],
      })
      const current = project.items[`nas:${nas.id}`]

      expect(() => store.updateInventoryItem({ type: 'nas', id: nas.id }, {
        ...current,
        compatibility: { host: { ...current.compatibility?.host, power: {
          ...current.compatibility?.host?.power,
          configuration: 'external-adapter',
          adapterDisposition: 'fixed',
        } } },
      })).toThrow(/orphan.*assigned NAS power adapter/iu)
      expect(store.getProject().assignments).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  test('atomically resolves a fixed-adapter Registry update without deleting its power cable', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-14T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 1, generatedAt: '2026-08-14T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-14T00:00:00.000Z', digest: 'a'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const revision1 = await catalogTemplate({
        type: 'nas', name: 'Example NAS', manufacturer: 'Example', family: 'Example NAS', model: 'NAS-1',
        specs: { powerConfiguration: 'external-adapter', variantKey: 'standard', topologyCompleteness: 'complete' },
        compatibility: { host: {
          power: { configuration: 'external-adapter', adapterDisposition: 'replaceable', connector: 'barrel' },
          storageSlots: [{ id: 1, key: 'drive-bays', count: 6, interfaces: ['SATA'], formFactors: ['2.5-inch'] }],
        } },
        ports: [],
      }, 1, 'nas-example-nas-1', NAS_FINGERPRINT_VERSION)
      let project = store.createCatalogInventoryItems(revision1)
      const nas = Object.values(project.items).find((item) => item.type === 'nas')!
      project = store.createInventoryItems({ type: 'powerAdapter', name: 'OEM adapter', specs: { wattageWatts: 65, connector: 'barrel' } })
      const adapter = Object.values(project.items).find((item) => item.type === 'powerAdapter')!
      project = store.createInventoryItems({
        type: 'storage', name: 'NAS SSD', manufacturer: 'Example', model: 'SSD-1',
        specs: { capacityGb: 1000, interface: 'SATA', formFactor: '2.5-inch' },
      })
      const storage = Object.values(project.items).find((item) => item.type === 'storage')!
      project = store.createInventoryItems({ type: 'powerStrip', name: 'Power strip', specs: { outlets: 2 } })
      const strip = Object.values(project.items).find((item) => item.type === 'powerStrip')!
      project = store.setProject({
        ...project,
        assignments: [
          {
            id: 1, serverId: `nas:${nas.id}`, itemId: `powerAdapter:${adapter.id}`,
            type: 'powerAdapter', assignedAt: '2026-08-14T00:00:00.000Z',
          },
          {
            id: 2, serverId: `nas:${nas.id}`, itemId: `storage:${storage.id}`,
            type: 'storage', assignedAt: '2026-08-14T00:00:00.000Z',
            allocation: { resourceType: 'storage', resourceKey: 'drive-bays', groupId: 1, positions: [0] },
          },
        ],
        connections: [{
          id: 1, type: 'power', createdAt: '2026-08-14T00:00:00.000Z',
          from: { itemId: `powerStrip:${strip.id}`, portId: 2 },
          to: { itemId: `nas:${nas.id}`, hostedItemId: `powerAdapter:${adapter.id}`, portId: 1 },
        }],
      })
      const secondary = store.createWorkspace(1, {
        type: 'canvas',
        name: 'Secondary NAS topology',
        iconKey: 'network',
        colorKey: 'green',
      }).workspaces.find((workspace) => workspace.name === 'Secondary NAS topology')!
      const secondaryProject = store.getWorkspace(1, secondary.id)
      const secondaryAssignmentIds = project.assignments.map((assignment, index) => (
        secondaryProject.nextAssignmentId! + index
      ))
      const secondaryConnectionId = secondaryProject.nextConnectionId!
      store.setWorkspace(1, secondary.id, {
        ...secondaryProject,
        assignments: project.assignments.map((assignment, index) => ({
          ...structuredClone(assignment),
          id: secondaryAssignmentIds[index],
        })),
        connections: project.connections.map((connection) => ({
          ...structuredClone(connection),
          id: secondaryConnectionId,
        })),
      })
      const link = (store.getRegistryState() as any).links[0]
      const revision2 = await catalogTemplate({
        ...revision1.item,
        compatibility: { host: {
          power: { configuration: 'external-adapter', adapterDisposition: 'fixed', connector: 'barrel' },
          storageSlots: [{ id: 1, key: 'sata-bays', count: 6, interfaces: ['SATA'], formFactors: ['2.5-inch'] }],
        } },
      }, 2, revision1.templateKey, NAS_FINGERPRINT_VERSION)
      store.registryTransaction((draft: any) => {
        draft.snapshot.revision = 2
        Object.assign(draft.links[0], { state: 'update-available', availableRevision: 2, availableContentHash: revision2.contentHash })
      })
      const batch = store.evaluateCatalogUpdates([{ linkId: link.id, templateKey: link.templateKey }], [revision2])
      store.commitCatalogUpdateRun({
        sourceId: 1, catalogRevision: 2, evaluations: batch.evaluations, templates: [revision2], automatic: false,
        expectedProjectRevisions: batch.projectRevisions,
      })
      const beforeResolve = store.getProject()

      expect(() => store.resolveAndApplyRegistryUpdateGroup({
        linkId: link.id,
        template: revision2,
        expectedProjectRevisions: { 1: beforeResolve.revision - 1 },
      })).toThrow(/project changed/iu)
      expect(store.getProject()).toEqual(beforeResolve)

      const result = store.resolveAndApplyRegistryUpdateGroup({
        linkId: link.id,
        template: revision2,
        expectedProjectRevisions: { 1: beforeResolve.revision },
      }) as any

      const resolved = store.getProject()
      expect(result.affectedRelationships).toEqual({
        connectionIds: [1, secondaryConnectionId],
        assignmentIds: [1, 2, ...secondaryAssignmentIds],
      })
      expect(resolved.assignments).toEqual([expect.objectContaining({
        id: 2,
        itemId: `storage:${storage.id}`,
        allocation: expect.objectContaining({
          resourceType: 'storage',
          resourceKey: 'sata-bays',
          groupId: 1,
          positions: [0],
        }),
      })])
      expect(resolved.connections).toEqual([expect.objectContaining({
        id: 1,
        from: { itemId: `powerStrip:${strip.id}`, portId: 2 },
        to: { itemId: `nas:${nas.id}`, portId: 1 },
      })])
      expect(resolved.items[`powerAdapter:${adapter.id}`]).toBeDefined()
      const resolvedSecondary = store.getWorkspace(1, secondary.id)
      expect(resolvedSecondary.assignments).toEqual([expect.objectContaining({
        id: secondaryAssignmentIds[1],
        itemId: `storage:${storage.id}`,
        allocation: expect.objectContaining({ resourceKey: 'sata-bays', groupId: 1 }),
      })])
      expect(resolvedSecondary.connections).toEqual([expect.objectContaining({
        id: secondaryConnectionId,
        to: { itemId: `nas:${nas.id}`, portId: 1 },
      })])
      expect((store.getRegistryState() as any).links[0]).toMatchObject({ state: 'linked', importedRevision: 2 })
      expect(() => store.resolveAndApplyRegistryUpdateGroup({
        linkId: link.id,
        template: revision2,
        expectedProjectRevisions: { 1: beforeResolve.revision },
      })).toThrow(/refresh/iu)
    } finally {
      store.close()
    }
  })

  test('atomically adopts canonical WLAN topology without changing private or workspace state', async () => {
    const store = await fixtureStore((snapshot) => {
      const server = snapshot.inventory.servers[0]
      server.serialNumber = 'private-serial'
      server.notes = 'private note'
      server.managementAddress = '10.0.0.7'
      server.compatibility.host.expansionSlots = [{
        id: 7,
        key: 'm2-ae-slot',
        count: 1,
        label: 'M.2 2230 A/E WLAN slot',
        interfaceFamily: 'm2-ae',
        moduleSize: '2230',
      }]
      snapshot.inventory.networkCards.push({
        id: 9,
        type: 'network',
        name: 'WLAN module',
        manufacturer: 'Intel',
        model: 'AX200',
        specs: {
          networkTechnology: 'wifi',
          formFactor: 'm2-2230',
          hostInterface: { family: 'm2-ae', keying: 'A+E', moduleSize: '2230' },
        },
        ports: [],
      })
      snapshot.project.assignments.push({
        id: 5,
        hostType: 'server',
        hostId: 7,
        itemType: 'network',
        itemId: 9,
        type: 'network',
        assignedAt: '2026-08-11T12:00:00.000Z',
        allocation: { resourceType: 'expansion', groupId: 7, resourceKey: 'm2-ae-slot', positions: [0] },
      })
    })
    try {
      const current = store.getProject().items['server:7'] as any
      const proposed = projectLocalItemForCatalog(current, 'server')
      proposed.compatibility.host.expansionSlots = []
      proposed.compatibility.host.optionalModuleSlots = [{
        id: 7,
        key: 'wlan-m2',
        count: 1,
        label: 'M.2 WLAN slot',
        acceptedModuleKinds: ['wireless-card'],
      }]
      const template = {
        ...await catalogTemplate(proposed, 2, 'desktop-example-canonical-wlan', 9),
        runtimeCanonicalVersion: 9,
      }
      store.registryTransaction((draft: any) => {
        draft.sources = [{
          id: 1,
          kind: 'official-connected',
          displayName: 'Official Catalog',
          enabled: true,
          createdAt: '2026-08-11T12:00:00.000Z',
        }]
        draft.snapshot = {
          sourceId: 1,
          revision: 2,
          generatedAt: '2026-08-11T12:00:00.000Z',
          expiresAt: null,
          activatedAt: '2026-08-11T12:00:00.000Z',
          digest: 'b'.repeat(64),
          templateCount: 1,
          keyId: 'test-key',
        }
        draft.links.push({
          id: 2,
          itemType: 'server',
          itemId: 7,
          sourceId: draft.snapshot.sourceId,
          templateKey: template.templateKey,
          importedRevision: 1,
          importedContentHash: 'a'.repeat(64),
          importedFingerprintVersion: 4,
          state: 'update-available',
          linkedAt: '2026-08-11T12:00:00.000Z',
          availableRevision: 2,
          availableContentHash: template.contentHash,
        })
      })
      const evaluation = store.evaluateCatalogUpdates([{ linkId: 2, templateKey: template.templateKey }], [template])
      evaluation.evaluations[0].classification = 'review-required'
      evaluation.evaluations[0].reasons = ['identity-change']
      store.commitCatalogUpdateRun({
        sourceId: 1,
        catalogRevision: 2,
        evaluations: evaluation.evaluations,
        templates: [template],
        automatic: false,
        expectedProjectRevisions: evaluation.projectRevisions,
      })
      const beforeProject = store.getProject()
      const beforeRouteCache = store.getRoutingCache()
      const beforeLink = (store.getRegistryState() as any).links.find((link: any) => link.id === 2)
      const group = store.getRegistryUpdateGroups().find((entry: any) => entry.status === 'review')!

      const result = store.resolveAndApplyRegistryUpdateGroupById({
        groupId: group.id,
        concurrencyToken: group.concurrencyToken,
        linkId: 2,
        template,
        expectedProjectRevisions: { 1: beforeProject.revision },
      }) as any

      const afterProject = store.getProject()
      const afterItem = afterProject.items['server:7'] as any
      expect(result.affectedRelationships).toEqual({ connectionIds: [], assignmentIds: [5] })
      expect(afterProject.assignments.find((assignment) => assignment.id === 5)).toMatchObject({
        itemId: 'network:9',
        allocation: { resourceType: 'optionalModule', groupId: 7, resourceKey: 'wlan-m2', positions: [0] },
      })
      expect(afterItem).toMatchObject({
        serialNumber: 'private-serial',
        notes: 'private note',
        managementAddress: '10.0.0.7',
      })
      expect(afterItem.compatibility.host.expansionSlots?.filter((slot) => slot.key === 'm2-ae-slot') ?? []).toEqual([])
      expect(afterItem.compatibility.host.optionalModuleSlots.filter((slot) => slot.key === 'wlan-m2')).toHaveLength(1)
      expect(afterProject.placements).toEqual(beforeProject.placements)
      expect(afterProject.connections).toEqual(beforeProject.connections)
      expect(store.getRoutingCache()).toEqual(beforeRouteCache)
      expect((store.getRegistryState() as any).links.find((link: any) => link.id === 2)).toMatchObject({
        id: beforeLink.id,
        sourceId: beforeLink.sourceId,
        templateKey: beforeLink.templateKey,
        state: 'linked',
        importedRevision: 2,
      })
      expect(result.decisions).toEqual([expect.objectContaining({
        previousGroupId: group.id,
        status: 'applied',
      })])
      expect(store.getCatalogUpdates().some((update: any) => update.linkId === 2)).toBe(false)
      const appliedGroup = store.getRegistryUpdateGroups().find((entry: any) => entry.status === 'applied')!
      expect(() => store.resolveAndApplyRegistryUpdateGroupById({
        groupId: appliedGroup.id,
        concurrencyToken: appliedGroup.concurrencyToken,
        linkId: 2,
        template,
      })).toThrow(/not available for this group/iu)
    } finally {
      store.close()
    }
  })

  test('rejects review-group topology resolution when no relationship migration exists', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{
          id: 1,
          kind: 'official-connected',
          displayName: 'Official Catalog',
          enabled: true,
          createdAt: '2026-08-18T00:00:00.000Z',
        }]
        draft.snapshot = {
          sourceId: 1,
          revision: 1,
          generatedAt: '2026-08-18T00:00:00.000Z',
          expiresAt: null,
          activatedAt: '2026-08-18T00:00:00.000Z',
          digest: 'b'.repeat(64),
          templateCount: 1,
          keyId: 'test-key',
        }
      })
      const revision1 = await catalogTemplate({
        type: 'cpu',
        name: 'Example CPU 400',
        manufacturer: 'Example Silicon',
        model: 'CPU-400',
        specs: { cores: 4 },
      }, 1, 'cpu-example-cpu-400')
      const revision2 = await catalogTemplate({
        ...revision1.item,
        specs: { cores: 6 },
      }, 2, revision1.templateKey)
      store.createCatalogInventoryItems(revision1)
      const link = (store.getRegistryState() as any).links[0]
      store.registryTransaction((draft: any) => {
        draft.snapshot.revision = 2
        Object.assign(draft.links[0], {
          state: 'update-available',
          availableRevision: 2,
          availableContentHash: revision2.contentHash,
        })
      })
      const evaluation = store.evaluateCatalogUpdates([{ linkId: link.id, templateKey: link.templateKey }], [revision2])
      evaluation.evaluations[0].classification = 'review-required'
      evaluation.evaluations[0].reasons = ['identity-change']
      store.commitCatalogUpdateRun({
        sourceId: 1,
        catalogRevision: 2,
        evaluations: evaluation.evaluations,
        templates: [revision2],
        automatic: false,
        expectedProjectRevisions: evaluation.projectRevisions,
      })
      const group = store.getRegistryUpdateGroups().find((entry: any) => entry.status === 'review')!
      const beforeProject = store.getProject()

      expect(() => store.resolveAndApplyRegistryUpdateGroupById({
        groupId: group.id,
        concurrencyToken: group.concurrencyToken,
        linkId: link.id,
        template: revision2,
        expectedProjectRevisions: { 1: beforeProject.revision },
      })).toThrow(/no deterministic topology resolution/iu)
      expect(store.getProject()).toEqual(beforeProject)
      expect((store.getRegistryState() as any).links[0]).toMatchObject({
        state: 'update-available',
        importedRevision: 1,
        availableRevision: 2,
      })
    } finally {
      store.close()
    }
  })

  test('round-trips registry state and enforces optimistic settings updates', async () => {
    const store = await fixtureStore()
    try {
      const before = store.getRegistryState()
      expect(before).toMatchObject({
        settings: { mode: 'connected', showRegistryLinkIndicators: true },
        sources: [{ id: 1, displayName: 'Official Registry' }],
        links: [{ id: 1, itemType: 'cpu', itemId: 3, templateKey: 'cpu-example-cpu-100' }],
      })
      const updated = store.updateRegistrySettings(
        { mode: 'offline', defaultInventorySource: 'manual', automaticContributions: true },
        before.settings.updatedAt,
      )
      expect(updated.settings).toMatchObject({
        mode: 'offline',
        defaultInventorySource: 'manual',
        automaticContributions: false,
      })
      expect(() => store.updateRegistrySettings({}, before.settings.updatedAt)).toThrow(/another session/iu)
      expect(updated.links).toEqual(before.links)
    } finally {
      store.close()
    }
  })

  test('persists release and update metadata in SQLite', async () => {
    const store = await fixtureStore()
    try {
      expect(store.getUpdateMetadata()).toEqual({ skippedUpdateVersion: null, lastUpdateCheck: null })
      await store.skipUpdateVersion('0.13.0')
      await store.saveUpdateCheck({ currentVersion: '0.12.0', availableVersion: '0.13.0' })
      await store.markAppOpened()

      expect(store.getUpdateMetadata()).toEqual({
        skippedUpdateVersion: '0.13.0',
        lastUpdateCheck: { currentVersion: '0.12.0', availableVersion: '0.13.0' },
      })
      expect(store.isUpdateVersionSkipped('0.13.0')).toBe(true)
      expect(store.core.database.query(
        "SELECT value_json FROM application_metadata WHERE key = 'legacy.application-meta'",
      ).get()).toMatchObject({ value_json: expect.stringContaining('"appLastOpenedWith":"0.12.0"') })

      await store.clearSkippedUpdateVersion()
      expect(store.isUpdateVersionSkipped('0.13.0')).toBe(false)
    } finally {
      store.close()
    }
  })

  test('persists onboarding preferences without changing project topology', async () => {
    const store = await fixtureStore()
    try {
      const before = store.getProject()
      expect(store.getOnboardingStatus()).toMatchObject({ enabled: true, status: 'dismissed' })
      expect(store.restartOnboardingChecklist()).toMatchObject({ status: 'checklist_active' })
      expect(store.dismissOnboarding()).toMatchObject({ status: 'dismissed' })
      expect(store.getProject()).toEqual(before)
    } finally {
      store.close()
    }
  })

  test('loads and removes the onboarding example as one relational graph', async () => {
    const store = await emptyFixtureStore()
    try {
      expect(store.getOnboardingStatus()).toMatchObject({ status: 'available', eligibleForExample: true })
      const loaded = await store.loadOnboardingExample()
      expect(loaded.status).toMatchObject({ status: 'sample_active', walkthroughStep: 0 })
      expect(Object.keys(loaded.project.items).length).toBeGreaterThan(0)
      expect(loaded.project.assignments.length).toBeGreaterThan(0)
      expect(loaded.project.connections.length).toBeGreaterThan(0)
      expect(store.getOnboardingRemovalImpact()).toMatchObject({
        inventoryRecords: Object.keys(loaded.project.items).length,
        assignments: loaded.project.assignments.length,
        connections: loaded.project.connections.length,
        additionalRelationships: 0,
      })

      const removed = await store.finishOnboardingExample('remove')
      expect(removed.status).toMatchObject({ status: 'checklist_active', eligibleForExample: true })
      expect(removed.project.items).toEqual({})
      expect(removed.project.assignments).toEqual([])
      expect(removed.project.connections).toEqual([])
      expect(removed.project.placements).toEqual([])
    } finally {
      store.close()
    }
  })

  test('creates, sanitizes, exports, deletes, and imports private templates', async () => {
    const store = await fixtureStore()
    try {
      const created = await store.createPrivateTemplate({
        name: 'Reusable server',
        item: {
          type: 'server',
          name: 'Example server',
          manufacturer: 'Example',
          properties: { lanIp: '192.168.1.10' },
        },
      }) as any
      expect(created.privateTemplates[0]).toMatchObject({ id: 1, name: 'Reusable server' })
      expect(JSON.stringify(created)).not.toContain('192.168.1.10')

      const pack = await store.exportPrivateTemplates([1])
      expect(pack.checksum).toMatch(/^[a-f0-9]{64}$/)
      store.deletePrivateTemplate(1)
      expect((store.getRegistryState() as any).privateTemplates).toEqual([])
      expect(await store.previewPrivateTemplateImport(pack)).toMatchObject({ valid: true, errors: [] })
      expect(await store.importPrivateTemplates(pack)).toMatchObject({ imported: 1, skipped: 0 })
      expect((store.getRegistryState() as any).privateTemplates[0]).toMatchObject({ id: 1, name: 'Reusable server' })
    } finally {
      store.close()
    }
  })

  test('serializes concurrent private-template creation with unique numeric IDs', async () => {
    const store = await fixtureStore()
    try {
      await Promise.all(Array.from({ length: 8 }, (_, index) => store.createPrivateTemplate({
        name: `Template ${index + 1}`,
        item: { type: 'cpu', name: `CPU ${index + 1}`, manufacturer: 'Example', model: `C-${index + 1}` },
      })))
      expect((store.getRegistryState() as any).privateTemplates.map((template: any) => template.id)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8,
      ])
    } finally {
      store.close()
    }
  })

  test('imports catalog items with links and applies reviewed updates', async () => {
    const store = await fixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1,
          revision: 1,
          generatedAt: '2026-08-12T00:00:00.000Z',
          expiresAt: null,
          activatedAt: '2026-08-12T00:00:00.000Z',
          digest: 'b'.repeat(64),
          templateCount: 1,
          keyId: 'test-key',
        }
      })
      const revision1 = await catalogTemplate({
        type: 'cpu', name: 'Example CPU 200', manufacturer: 'Example Silicon', model: 'CPU-200',
        specs: { cores: 8, threads: 16, socket: 'LGA1200' },
      })
      const project = store.createCatalogInventoryItems(revision1)
      const created = Object.values(project.items).find((item) => item.type === 'cpu' && item.model === 'CPU-200')!
      expect(created).toMatchObject({ scope: 'project', ownerProjectId: 1 })
      const link = (store.getRegistryState() as any).links.find((candidate: any) => candidate.itemId === created.id)
      expect(link).toMatchObject({ itemType: 'cpu', state: 'linked', importedRevision: 1 })
      const definition = store.inventoryMetadata.createDefinition({
        name: 'Local owner', fieldType: 'shortText', applicableItemTypes: ['cpu'],
      })
      const tag = store.inventoryMetadata.createTag({ name: 'Private', colorToken: 'purple' })
      store.updateInventoryItemMetadata({ type: 'cpu', id: created.id }, {
        values: [{ definitionId: definition.id, value: 'Local only' }],
        tagIds: [tag.id],
      })

      const revision2 = await catalogTemplate({
        ...revision1.item,
        specs: { ...revision1.item.specs, boostClockGhz: 4.7 },
      }, 2)
      store.registryTransaction((draft: any) => {
        const target = draft.links.find((candidate: any) => candidate.id === link.id)
        target.state = 'update-available'
        target.availableRevision = revision2.revision
        target.availableContentHash = revision2.contentHash
      })
      expect(store.getCatalogUpdatePreview(link.id, revision2)).toMatchObject({
        linkId: link.id,
        availableRevision: 2,
        dependencyConflicts: [],
      })
      const updated = store.applyCatalogUpdate(link.id, revision2)
      expect(updated.items[`cpu:${created.id}`].specs?.boostClockGhz).toBe(4.7)
      expect(store.getInventoryItemMetadata({ type: 'cpu', id: created.id })).toMatchObject({
        values: [{ definitionId: definition.id, value: 'Local only' }],
        tags: [{ id: tag.id, name: 'Private' }],
      })
      expect((store.getRegistryState() as any).links.find((candidate: any) => candidate.id === link.id)).toMatchObject({
        state: 'linked', importedRevision: 2,
      })
    } finally {
      store.close()
    }
  })

  test('round-trips v10 fixed NAS topology without creating component inventory or assignments', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1, revision: 1, generatedAt: '2026-08-14T00:00:00.000Z',
          expiresAt: null, activatedAt: '2026-08-14T00:00:00.000Z',
          digest: 'c'.repeat(64), templateCount: 1, keyId: 'test-key',
        }
      })
      const template = await catalogTemplate({
        type: 'nas',
        name: 'Example Fixed NAS',
        manufacturer: 'Example',
        model: 'NAS-10',
        specs: {
          formFactor: 'Desktop',
          powerConfiguration: 'external-adapter',
          topologyCompleteness: 'complete',
        },
        fixedComponents: [{
          id: 1,
          componentType: 'cpu',
          disposition: 'soldered',
          label: 'Soldered processor',
          item: { type: 'cpu', name: 'Embedded CPU', model: 'E-1' },
        }],
        compatibility: { host: {
          memory: { slots: 0, generations: ['DDR4'], formFactors: ['Onboard'], moduleTypes: ['Onboard'], oemMaxCapacityMib: 2_048 },
          storageSlots: [], expansionSlots: [], optionalModuleSlots: [],
          power: { configuration: 'external-adapter', adapterDisposition: 'fixed', connector: 'barrel', supportedPowerMw: [36_000] },
        } },
      }, 1, 'nas-example-nas-10', NAS_FINGERPRINT_VERSION)

      const project = store.createCatalogInventoryItems(template)
      const nas = Object.values(project.items).find((item) => item.type === 'nas') as any
      expect(nas).toMatchObject({
        fixedComponents: [{ id: 1, componentType: 'cpu', disposition: 'soldered' }],
        compatibility: { host: { power: { adapterDisposition: 'fixed' } } },
      })
      expect(nas.ports).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'ac-input', type: 'ac-input' }),
      ]))
      expect(project.assignments).toEqual([])
      expect(store.core.database.query('SELECT count(*) AS count FROM host_fixed_components').get()).toEqual({ count: 1 })
      expect(store.core.database.query("SELECT count(*) AS count FROM inventory_identity_aliases WHERE legacy_type_key = 'cpu'").get()).toEqual({ count: 0 })

      const before = await store.snapshotStores()
      await store.replaceStoresAtomically(before)
      const restoredNas = Object.values(store.getProject().items).find((item) => item.type === 'nas') as any
      expect(restoredNas.fixedComponents).toEqual(nas.fixedComponents)
      expect(restoredNas.compatibility.host.power).toEqual(nas.compatibility.host.power)
    } finally {
      store.close()
    }
  })

  test('imports the frozen NAS v10 fixture into canonical relational columns', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1, revision: 1, generatedAt: '2026-08-14T00:00:00.000Z',
          expiresAt: null, activatedAt: '2026-08-14T00:00:00.000Z',
          digest: 'd'.repeat(64), templateCount: 1, keyId: 'test-key',
        }
      })
      const template = await catalogTemplate(
        nasV10Fixture.item,
        1,
        'nas-synology-ds620slim',
        NAS_FINGERPRINT_VERSION,
      )
      expect(template).toMatchObject({
        identityHash: nasV10Fixture.identityHash,
        contentHash: nasV10Fixture.contentHash,
      })

      const project = store.createCatalogInventoryItems(template)
      const nas = Object.values(project.items).find((item) => item.type === 'nas') as any
      const canonicalId = store.core.database.query(`
        SELECT item_id FROM inventory_identity_aliases
        WHERE legacy_type_key = 'nas' AND legacy_id = ?
      `).get(nas.id) as { item_id: number }

      expect(store.core.database.query(`
        SELECT platform_family, release_date_text, width_mm, height_mm, depth_mm, mass_grams
        FROM nas_systems WHERE id = ?
      `).get(canonicalId.item_id)).toEqual({
        platform_family: 'DSM',
        release_date_text: '2019-07-18',
        width_mm: 151,
        height_mm: 121,
        depth_mm: 175,
        mass_grams: 1_400,
      })
      expect(store.core.database.query(`
        SELECT slot_count, oem_max_capacity_mib, oem_max_module_capacity_mib,
               verified_max_capacity_mib, verified_max_module_capacity_mib
        FROM host_memory_profiles mp
        JOIN host_compatibility_profiles hp ON hp.id = mp.host_profile_id
        WHERE hp.host_item_id = ?
      `).get(canonicalId.item_id)).toEqual({
        slot_count: 2,
        oem_max_capacity_mib: 6_144,
        oem_max_module_capacity_mib: 4_096,
        verified_max_capacity_mib: 16_384,
        verified_max_module_capacity_mib: 8_192,
      })
      expect(store.core.database.query(`
        SELECT configuration, adapter_disposition, connector
        FROM host_power_profiles pp
        JOIN host_compatibility_profiles hp ON hp.id = pp.host_profile_id
        WHERE hp.host_item_id = ?
      `).get(canonicalId.item_id)).toEqual({
        configuration: 'external-adapter',
        adapter_disposition: 'fixed',
        connector: '4-pin DIN',
      })
      expect(store.core.database.query(`
        SELECT power_mw FROM host_power_supported_wattages
        WHERE power_profile_id = (
          SELECT pp.id FROM host_power_profiles pp
          JOIN host_compatibility_profiles hp ON hp.id = pp.host_profile_id
          WHERE hp.host_item_id = ?
        )
      `).all(canonicalId.item_id)).toEqual([{ power_mw: 65_000 }])
      expect(store.core.database.query(`
        SELECT slot_count FROM host_resource_groups
        WHERE host_item_id = ? AND resource_type = 'storage'
      `).get(canonicalId.item_id)).toEqual({ slot_count: 6 })
      expect(nas.fixedComponents).toEqual(nasV10Fixture.item.fixedComponents)
      expect(project.assignments).toEqual([])

      const backup = await store.snapshotStores()
      await store.replaceStoresAtomically(backup)
      const restored = Object.values(store.getProject().items).find((item) => item.type === 'nas') as any
      expect(restored.fixedComponents).toEqual(nas.fixedComponents)
      expect(restored.compatibility.host.storageSlots).toEqual(nas.compatibility.host.storageSlots)
    } finally {
      store.close()
    }
  })

  test('round-trips every frozen laptop v13 definition without changing existing topology', async () => {
    const store = await fixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = { sourceId: 1, revision: 1, generatedAt: '2026-01-01T00:00:00.000Z', expiresAt: null,
          activatedAt: '2026-01-01T00:00:00.000Z', digest: 'd'.repeat(64), templateCount: 10, keyId: 'synthetic-test-key' }
      })
      const before = store.getProject()
      const checks = []
      const emptyEvidence = { ...structuredClone(laptopV13Vectors.cases[0].item), ports: [], fixedComponents: [] }
      const declaredPower = structuredClone(laptopV13Vectors.cases.find(vector => vector.name === 'power-fixed')!.item) as any
      declaredPower.ports = [{ id: 5, key: 'ac-input', kind: 'power-port', type: 'ac-input', origin: 'fixed', slotNumber: 1 }]
      const constraintIds = structuredClone(laptopV13Vectors.cases.find(vector => vector.name === 'semantic-relationships')!.item) as any
      constraintIds.compatibility.host.constraintGroups[0].id = 37
      const cases = [...laptopV13Vectors.cases, { item: emptyEvidence }, { item: declaredPower }, { item: constraintIds }]
      for (const [index, vector] of cases.entries()) {
        const template = await catalogTemplate(vector.item, 1, `synthetic-laptop-${index}`, 13)
        const project = store.createCatalogInventoryItems(template)
        const laptop = Object.values(project.items).filter((item) => item.hardwareClass === 'laptop').at(-1)!
        expect(laptop.type).toBe('server')
        expect(laptop.fixedComponents ?? []).toEqual(vector.item.fixedComponents ?? [])
        const canonical = projectLocalLaptopForCatalog(laptop)
        expect(canonical).not.toHaveProperty('localCatalogEvidence')
        expect((await digestCatalogTemplate(canonical, { fingerprintVersion: 13 })).identityHash).toBe(template.identityHash)
        const expected = structuredClone(vector.item.compatibility) as any
        for (const collection of ['storageSlots', 'optionalModuleSlots', 'controllerSlots', 'bootDeviceSlots', 'constraintGroups']) {
          for (const resource of expected.host[collection] ?? []) resource.label ??= resource.key
        }
        expect(canonical.compatibility).toEqual(expected)
        const resources = () => store.core.database.query(`SELECT r.id, g.resource_type, g.semantic_key, s.id AS slot_id, s.position
          FROM inventory_resources r JOIN host_resource_groups g ON g.resource_identity_id = r.id
          LEFT JOIN host_resource_slots s ON s.resource_group_id = g.id
          JOIN inventory_identity_aliases a ON a.item_id = r.item_id
          WHERE a.legacy_type_key = 'server' AND a.legacy_id = ? ORDER BY r.id, s.id`).all(laptop.id)
        const resourceIds = resources()
        store.updateInventoryItem({ type: 'server', id: laptop.id }, { ...laptop, name: `${laptop.name} local` })
        expect(resources()).toEqual(resourceIds)
        const nextItem = structuredClone(vector.item) as any
        nextItem.compatibility.host.memory.maxSpeedMt = 5600
        const nextTemplate = await catalogTemplate(nextItem, 2, template.templateKey, 13)
        const link = (store.getRegistryState() as any).links.find((entry: any) => entry.itemType === 'server' && entry.itemId === laptop.id)
        store.registryTransaction((draft: any) => {
          const target = draft.links.find((entry: any) => entry.id === link.id)
          target.state = 'update-available'
          target.availableRevision = 2
          target.availableContentHash = nextTemplate.contentHash
        })
        const updated = store.applyCatalogUpdate(link.id, nextTemplate)
        expect(resources()).toEqual(resourceIds)
        const updatedLaptop = updated.items[`server:${laptop.id}`]
        expect(updatedLaptop.name).toBe(`${laptop.name} local`)
        expect(updatedLaptop.compatibility?.host?.memory?.maxSpeedMt).toBe(5600)
        expect((store.getRegistryState() as any).links.find((entry: any) => entry.id === link.id).importedRevision).toBe(2)
        checks.push({ id: laptop.id, compatibility: projectLocalLaptopForCatalog(updatedLaptop).compatibility, fixedComponents: laptop.fixedComponents, identityHash: template.identityHash })
      }
      const after = store.getProject()
      expect(after.assignments).toEqual(before.assignments)
      expect(after.connections).toEqual(before.connections)
      expect(after.placements).toEqual(before.placements)
      const backup = await store.snapshotStores()
      await store.replaceStoresAtomically(backup)
      for (const check of checks) {
        const laptop = Object.values(store.getProject().items).find((item) => item.type === 'server' && item.id === check.id)!
        expect(projectLocalLaptopForCatalog(laptop).compatibility).toEqual(check.compatibility)
        expect(laptop.fixedComponents).toEqual(check.fixedComponents)
        expect((await digestCatalogTemplate(projectLocalLaptopForCatalog(laptop), { fingerprintVersion: 13 })).identityHash).toBe(check.identityHash)
      }
    } finally {
      store.close()
    }
  })

  test('round-trips the frozen network v11 wired and radio fixtures through relational tables', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1, revision: 1, generatedAt: '2026-08-16T00:00:00.000Z',
          expiresAt: null, activatedAt: '2026-08-16T00:00:00.000Z',
          digest: 'e'.repeat(64), templateCount: 2, keyId: 'test-key',
        }
      })
      for (const fixture of networkV11Fixture.templates) {
        const template = await catalogTemplate(
          fixture.item,
          1,
          fixture.templateKey,
          NETWORK_FINGERPRINT_VERSION,
        )
        expect(template).toMatchObject({
          identityHash: fixture.identityHash,
          contentHash: fixture.contentHash,
        })
        store.createCatalogInventoryItems(template)
      }

      const adapters = Object.values(store.getProject().items)
        .filter((item) => item.type === 'network') as any[]
      const wired = adapters.find((item) => item.model === 'X710-DA2')
      const radio = adapters.find((item) => item.model === 'AX210.NGWG')
      expect(wired).toMatchObject(networkV11Fixture.templates[0].item)
      expect(radio).toMatchObject(networkV11Fixture.templates[1].item)
      expect(wired.ports).toHaveLength(2)
      expect(radio.ports).toBeUndefined()
      expect(store.core.database.query('SELECT count(*) AS count FROM network_adapter_ports').get()).toEqual({ count: 2 })
      expect(store.core.database.query('SELECT count(*) AS count FROM network_adapter_frequency_bands').get()).toEqual({ count: 3 })
      expect(store.core.database.query(`
        SELECT count(*) AS count FROM inventory_items WHERE extensions_json <> '{}'
      `).get()).toEqual({ count: 0 })

      const snapshot = await store.snapshotStores()
      await store.replaceStoresAtomically(snapshot)
      const restored = Object.values(store.getProject().items)
        .filter((item) => item.type === 'network') as any[]
      expect(restored.find((item) => item.model === 'X710-DA2')).toMatchObject(networkV11Fixture.templates[0].item)
      expect(restored.find((item) => item.model === 'AX210.NGWG')).toMatchObject(networkV11Fixture.templates[1].item)
    } finally {
      store.close()
    }
  })

  test('round-trips an unknown PCIe electrical minimum without inferring connector width', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1, revision: 21, generatedAt: '2026-08-16T00:00:00.000Z',
          expiresAt: null, activatedAt: '2026-08-16T00:00:00.000Z',
          digest: '2'.repeat(64), templateCount: 1, keyId: 'test-key',
        }
      })
      const item = structuredClone(networkV11Fixture.templates[0].item) as any
      delete item.specs.hostInterface.minimumElectricalLanes
      delete item.compatibility.requirements.expansion.minimumElectricalLanes
      const template = await catalogTemplate(
        item,
        3,
        'network-intel-x710-da2',
        NETWORK_FINGERPRINT_VERSION,
      )

      store.createCatalogInventoryItems(template)
      const snapshot = await store.snapshotStores()
      await store.replaceStoresAtomically(snapshot)

      const restored = Object.values(store.getProject().items)
        .find((entry) => entry.type === 'network') as any
      expect(restored.specs.hostInterface).toEqual(expect.objectContaining({
        family: 'pcie', connectorLanes: 8,
      }))
      expect(restored.specs.hostInterface).not.toHaveProperty('minimumElectricalLanes')
      expect(restored.compatibility.requirements.expansion)
        .not.toHaveProperty('minimumElectricalLanes')
      expect(store.core.database.query(`
        SELECT minimum_electrical_lanes AS minimumElectricalLanes
        FROM network_adapter_host_interfaces
      `).get()).toEqual({ minimumElectricalLanes: null })
    } finally {
      store.close()
    }
  })

  test('round-trips v12 socket keys, tri-state bus evidence, and component bus requirements relationally', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1, revision: 24, generatedAt: '2026-08-18T00:00:00.000Z',
          expiresAt: null, activatedAt: '2026-08-18T00:00:00.000Z',
          digest: 'c'.repeat(64), templateCount: 3, keyId: 'test-key',
        }
      })
      const hostBase = {
        type: 'desktop', name: 'Example Micro', manufacturer: 'Example', model: 'Micro 1',
        specs: { topologyCompleteness: 'complete', motherboardPartNumber: 'BOARD-1' },
        compatibility: { host: { optionalModuleSlots: [{
          id: 1, key: 'm2-ae-slot', keyAliases: ['wlan-m2'], count: 1,
          label: 'M.2 Key E slot', interfaceFamily: 'm2-ae', socketKeys: ['E'],
          moduleSizes: ['2230'], intendedModuleKinds: ['wireless-card'],
        }] } },
      }
      const unknownHost = await catalogTemplate(
        hostBase,
        1,
        'desktop-example-micro-unknown',
        M2_AE_FINGERPRINT_VERSION,
      )
      const emptyHostSource = structuredClone(hostBase) as any
      emptyHostSource.model = 'Micro 2'
      emptyHostSource.specs.motherboardPartNumber = 'BOARD-2'
      emptyHostSource.compatibility.host.optionalModuleSlots[0].availableBuses = []
      const emptyHost = await catalogTemplate(
        emptyHostSource,
        1,
        'desktop-example-micro-empty',
        M2_AE_FINGERPRINT_VERSION,
      )
      const adapter = await catalogTemplate({
        type: 'network', name: 'Example A+E Ethernet', manufacturer: 'Example', model: 'AE-1G',
        specs: {
          networkTechnology: 'ethernet', formFactor: 'm2-2230', operatingModes: ['ethernet'],
          hostInterface: {
            family: 'm2-ae', key: 'A+E', moduleSize: '2230',
            requiredBuses: [{ family: 'pcie', minimumLanes: 1, minimumPcieGeneration: 2 }],
          },
        },
        ports: [{
          id: 1, key: 'port-1', kind: 'network', type: 'rj45', slotNumber: 1,
          speedBps: 1_000_000_000, supportedSpeedsBps: [1_000_000_000],
          networkTechnology: 'ethernet', operatingModes: ['ethernet'], origin: 'module',
        }],
      }, 1, 'network-example-ae-1g', M2_AE_FINGERPRINT_VERSION)

      for (const template of [unknownHost, emptyHost, adapter]) store.createCatalogInventoryItems(template)
      const snapshot = await store.snapshotStores()
      await store.replaceStoresAtomically(snapshot)
      const items = Object.values(store.getProject().items) as any[]
      const unknown = items.find((item) => item.model === 'Micro 1')
      const empty = items.find((item) => item.model === 'Micro 2')
      const restoredAdapter = items.find((item) => item.model === 'AE-1G')

      expect(unknown.compatibility.host.optionalModuleSlots[0]).not.toHaveProperty('availableBuses')
      expect(empty.compatibility.host.optionalModuleSlots[0].availableBuses).toEqual([])
      expect(unknown.compatibility.host.optionalModuleSlots[0]).toMatchObject({
        key: 'm2-ae-slot', keyAliases: ['wlan-m2'], socketKeys: ['E'],
      })
      expect(restoredAdapter.specs.hostInterface.requiredBuses).toEqual([
        { family: 'pcie', minimumLanes: 1, minimumPcieGeneration: 2 },
      ])
      expect(store.core.database.query(`
        SELECT bus_evidence_state AS state, count(*) AS count
        FROM optional_module_resource_groups GROUP BY bus_evidence_state ORDER BY state
      `).all()).toEqual([{ state: 'recorded', count: 1 }, { state: 'unknown', count: 1 }])
      expect(store.core.database.query('SELECT count(*) AS count FROM network_adapter_required_buses').get())
        .toEqual({ count: 1 })
    } finally {
      store.close()
    }
  })

  test('preserves unknown signed network v11 fields in typed relational extension rows', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1, revision: 1, generatedAt: '2026-08-16T00:00:00.000Z',
          expiresAt: null, activatedAt: '2026-08-16T00:00:00.000Z',
          digest: 'f'.repeat(64), templateCount: 1, keyId: 'test-key',
        }
      })
      const item = structuredClone(networkV11Fixture.templates[0].item) as any
      item.futureVendor = { certification: 'v-next' }
      item.specs.hostInterface.futureLink = { lanes: [1, 2], profiles: [] }
      item.ports[0].futureOptics = { profile: 'extended' }
      const template = await catalogTemplate(
        item,
        1,
        'network-intel-x710-da2-future',
        NETWORK_FINGERPRINT_VERSION,
      )
      const project = store.createCatalogInventoryItems(template)
      const adapter = Object.values(project.items).find((entry) => entry.type === 'network') as any

      expect(adapter.futureVendor).toEqual({ certification: 'v-next' })
      expect(adapter.specs.hostInterface.futureLink).toEqual({ lanes: [1, 2], profiles: [] })
      expect(adapter.ports[0].futureOptics).toEqual({ profile: 'extended' })
      const extensionContainerCount = store.core.database.query(`
        SELECT count(*) AS count FROM network_adapter_extension_values
        WHERE value_type IN ('object', 'array')
      `).get() as { count: number }
      expect(extensionContainerCount.count).toBeGreaterThan(0)
      expect(store.core.database.query(`
        SELECT count(*) AS count
        FROM inventory_items item
        JOIN network_adapters adapter ON adapter.id = item.id
        WHERE item.extensions_json <> '{}'
      `).get()).toEqual({ count: 0 })
    } finally {
      store.close()
    }
  })

  test('applies safe non-topology catalog updates without advancing the project revision', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 1, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const revision1 = await catalogTemplate({
        type: 'cpu', name: 'Example CPU 200', manufacturer: 'Example Silicon', model: 'CPU-200',
        specs: { cores: 8, threads: 16 },
      })
      const revision2 = await catalogTemplate({
        ...revision1.item,
        compatibility: { requirements: { cpu: { socket: 'LGA1200', generation: '10th Gen', tdpWatts: 35 } } },
      }, 2)
      store.createCatalogInventoryItems(revision1, 2)
      const beforeRevision = store.getProject().revision
      store.registryTransaction((draft: any) => {
        draft.snapshot.revision = 2
        for (const link of draft.links) {
          link.state = 'update-available'
          link.availableRevision = 2
          link.availableContentHash = revision2.contentHash
        }
      })
      const evaluations = (store.getRegistryState() as any).links.map((link: any) => ({
        ...store.evaluateCatalogUpdate(link.id, revision2),
        targetContentHash: revision2.contentHash,
      }))
      const result = store.commitCatalogUpdateRun({ sourceId: 1, catalogRevision: 2, evaluations, templates: [revision2], automatic: true })

      expect(result.applied).toBe(2)
      expect(store.getProject().revision).toBe(beforeRevision)
      expect(result.affectedProjectIds).toEqual([1])
      expect(result.affectedProjectRevisions).toEqual({})
      expect(result.effects).toMatchObject({
        topology: false,
        compatibility: { projectIds: [1] },
      })
      expect((store.getRegistryState() as any).links).toEqual([
        expect.objectContaining({ importedRevision: 2, state: 'linked' }),
        expect.objectContaining({ importedRevision: 2, state: 'linked' }),
      ])
      expect(store.getRegistryUpdateGroups()).toEqual([
        expect.objectContaining({ status: 'applied', toRevision: 2, items: expect.arrayContaining([expect.any(Object), expect.any(Object)]) }),
      ])
      const revisionAfterApply = store.getProject().revision
      const repeated = store.applyRegistryUpdateGroups([revision2])
      expect(repeated.decisions).toEqual([{ templateKey: revision2.templateKey, toRevision: 2, status: 'applied' }])
      expect(repeated.affectedProjectIds).toEqual([])
      expect(store.getProject().revision).toBe(revisionAfterApply)
      const backupSnapshot = await store.snapshotStores()
      expect((backupSnapshot.registry as any).updateRuns).toEqual([
        expect.objectContaining({ catalogRevision: 2, appliedCount: 2, state: 'completed' }),
      ])
      expect((backupSnapshot.registry as any).updateEvaluations).toHaveLength(2)
      await store.replaceStoresAtomically({ registry: backupSnapshot.registry })
      expect((await store.snapshotStores()).registry).toEqual(backupSnapshot.registry)
    } finally {
      store.close()
    }
  })

  test('applies only the exact review members when one template also has blocked links', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 2, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const revision1 = await catalogTemplate({
        type: 'cpu', name: 'Example CPU 300', manufacturer: 'Example Silicon', model: 'CPU-300', specs: { cores: 4 },
      }, 1, 'cpu-example-cpu-300')
      const revision2 = await catalogTemplate({
        ...revision1.item, specs: { cores: 6 },
      }, 2, revision1.templateKey)
      store.createCatalogInventoryItems(revision1, 2)
      const links = (store.getRegistryState() as any).links
      store.registryTransaction((draft: any) => {
        for (const link of draft.links) Object.assign(link, {
          state: 'update-available', availableRevision: 2, availableContentHash: revision2.contentHash,
        })
      })
      const batch = store.evaluateCatalogUpdates(
        links.map((link: any) => ({ linkId: link.id, templateKey: link.templateKey })),
        [revision2],
      )
      batch.evaluations[0].classification = 'review-required'
      batch.evaluations[0].reasons = ['identity-change']
      batch.evaluations[1].classification = 'blocked'
      batch.evaluations[1].reasons = ['connected-port-change']
      store.commitCatalogUpdateRun({
        sourceId: 1, catalogRevision: 2, evaluations: batch.evaluations, templates: [revision2], automatic: false,
      })
      const reviewGroup = store.getRegistryUpdateGroups().find((group: any) => group.status === 'review') as any
      const blockedGroup = store.getRegistryUpdateGroups().find((group: any) => group.status === 'blocked') as any

      expect(reviewGroup.members.map((member: any) => member.linkId)).toEqual([links[0].id])
      expect(blockedGroup.members.map((member: any) => member.linkId)).toEqual([links[1].id])
      store.applyRegistryUpdateGroupById({
        groupId: reviewGroup.id,
        concurrencyToken: reviewGroup.concurrencyToken,
        template: revision2,
      })

      expect((store.getRegistryState() as any).links).toEqual([
        expect.objectContaining({ id: links[0].id, state: 'linked', importedRevision: 2 }),
        expect.objectContaining({ id: links[1].id, state: 'update-available', importedRevision: 1, availableRevision: 2 }),
      ])
      expect(store.getRegistryUpdateGroups()).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: 'applied', members: [expect.objectContaining({ linkId: links[0].id })] }),
        expect.objectContaining({ status: 'blocked', members: [expect.objectContaining({ linkId: links[1].id })] }),
      ]))
    } finally {
      store.close()
    }
  })

  test('persists a same-revision catalog adoption without treating it as a rollback', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 17, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const template = await catalogTemplate({
        type: 'cpu', name: 'Adopted CPU', manufacturer: 'Example', model: 'CPU-ADOPT', specs: { cores: 4 },
      })
      store.createCatalogInventoryItems(template)
      const link = (store.getRegistryState() as any).links[0]
      store.registryTransaction((draft: any) => Object.assign(draft.links[0], {
        state: 'adoption-available',
        availableRevision: 1,
        availableContentHash: template.contentHash,
      }))
      const batch = store.evaluateCatalogUpdates([{ linkId: link.id, templateKey: link.templateKey }], [template])
      const result = store.commitCatalogUpdateRun({
        sourceId: 1,
        catalogRevision: 17,
        evaluations: batch.evaluations,
        templates: [template],
        automatic: true,
        expectedProjectRevisions: batch.projectRevisions,
      })

      expect(result.applied).toBe(1)
      expect((store.getRegistryState() as any).links[0]).toMatchObject({
        state: 'linked', importedRevision: 1,
      })
      expect(store.getRegistryUpdateGroups()).toEqual([
        expect.objectContaining({ status: 'applied', fromRevision: 1, toRevision: 1 }),
      ])
    } finally {
      store.close()
    }
  })

  test('evaluates every project containing a shared registry item without topology churn', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 2, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const revision1 = await catalogTemplate({
        type: 'cpu', name: 'Shared CPU', manufacturer: 'Example', model: 'CPU-SHARED', specs: { cores: 4 },
      })
      const revision2 = await catalogTemplate({
        ...revision1.item, specs: { ...revision1.item.specs, threads: 8 },
      }, 2)
      store.createCatalogInventoryItems(revision1, 1, { scope: 'global' })
      const link = (store.getRegistryState() as any).links[0]
      const second = store.createProject({ name: 'Secondary lab' })
      store.addGlobalInventoryMembership(second.project.id, { type: link.itemType, id: link.itemId })
      store.registryTransaction((draft: any) => Object.assign(draft.links[0], {
        state: 'update-available',
        availableRevision: 2,
        availableContentHash: revision2.contentHash,
      }))
      const before = new Map(store.listProjects().map((project) => [project.id, project.revision]))
      const batch = store.evaluateCatalogUpdates([{ linkId: link.id, templateKey: link.templateKey }], [revision2])

      expect(batch.projectRevisions).toEqual({
        1: before.get(1),
        [second.project.id]: before.get(second.project.id),
      })
      store.commitCatalogUpdateRun({
        sourceId: 1,
        catalogRevision: 2,
        evaluations: batch.evaluations,
        templates: [revision2],
        automatic: true,
        expectedProjectRevisions: batch.projectRevisions,
      })

      const after = new Map(store.listProjects().map((project) => [project.id, project.revision]))
      expect(after.get(1)).toBe(before.get(1))
      expect(after.get(second.project.id)).toBe(before.get(second.project.id))
      expect(store.getWorkspace(second.project.id, second.defaultWorkspaceId).items[`cpu:${link.itemId}`].specs?.threads).toBe(8)
    } finally {
      store.close()
    }
  })

  test('detects Registry incompatibilities affecting only a component installed on a secondary canvas', async () => {
    const store = await fixtureStore()
    try {
      const primary = store.getWorkspace(1, 2)
      const original = primary.assignments.find((assignment) => assignment.type === 'cpu')!
      const secondary = store.createWorkspace(1, {
        type: 'canvas',
        name: 'Alternative build',
        iconKey: 'network',
        colorKey: 'green',
      }).workspaces.find((workspace) => workspace.name === 'Alternative build')!
      store.setWorkspace(1, 2, {
        ...store.getWorkspace(1, 2),
        assignments: primary.assignments.filter((assignment) => assignment.id !== original.id),
      })
      const empty = store.getWorkspace(1, secondary.id)
      store.setWorkspace(1, secondary.id, {
        ...empty,
        placements: [{ serverId: 'server:7', x: 48, y: 48 }],
        assignments: [{ ...original, id: empty.nextAssignmentId! }],
      })
      const link = (store.getRegistryState() as any).links[0]
      const current = store.getWorkspace(1, secondary.id).items[`cpu:${link.itemId}`]
      const incompatible = await catalogTemplate({
        type: 'cpu',
        name: current.name,
        manufacturer: current.manufacturer,
        family: current.family,
        number: current.number,
        specs: current.specs,
        compatibility: { requirements: { cpu: { socket: 'AM5', generation: '10th Gen', tdpWatts: 35 } } },
      }, 2, link.templateKey)
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1,
          revision: 2,
          generatedAt: '2026-08-25T00:00:00.000Z',
          expiresAt: null,
          activatedAt: '2026-08-25T00:00:00.000Z',
          digest: 'a'.repeat(64),
          templateCount: 1,
          keyId: 'test-key',
        }
        Object.assign(draft.links[0], {
          state: 'update-available',
          availableRevision: 2,
          availableContentHash: incompatible.contentHash,
        })
      })

      const batch = store.evaluateCatalogUpdates(
        [{ linkId: link.id, templateKey: link.templateKey }],
        [incompatible],
      )

      expect(batch.evaluations[0]).toMatchObject({
        classification: 'review-required',
        reasons: ['new-compatibility-findings'],
      })
      expect(batch.evaluations[0].introducedFindings).toEqual([
        expect.stringContaining('cpu.socket.mismatch'),
      ])
      expect(batch.evaluations[0].resolution.projects.map((entry: any) => entry.workspaceId))
        .toEqual([2, secondary.id])
      expect(store.getWorkspace(1, 2).assignments.some((assignment) => assignment.type === 'cpu')).toBe(false)
      expect(store.getWorkspace(1, secondary.id).assignments).toEqual([
        expect.objectContaining({ itemId: original.itemId }),
      ])
    } finally {
      store.close()
    }
  })

  test('updates a registry-linked item owned only by a non-default project', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 2, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const second = store.createProject({ name: 'Secondary lab' })
      const scoped = store.forWorkspace(second.project.id, second.defaultWorkspaceId)
      const revision1 = await catalogTemplate({
        type: 'cpu', name: 'Project CPU', manufacturer: 'Example', model: 'CPU-PROJECT', specs: { cores: 4 },
      })
      const revision2 = await catalogTemplate({ ...revision1.item, specs: { ...revision1.item.specs, threads: 8 } }, 2)
      scoped.createCatalogInventoryItems(revision1, 1, { scope: 'project' })
      const link = (store.getRegistryState() as any).links[0]
      store.registryTransaction((draft: any) => Object.assign(draft.links[0], {
        state: 'update-available', availableRevision: 2, availableContentHash: revision2.contentHash,
      }))
      const rootRevision = store.getProject().revision
      const secondaryRevision = store.getWorkspace(second.project.id, second.defaultWorkspaceId).revision
      const batch = store.evaluateCatalogUpdates([{ linkId: link.id, templateKey: link.templateKey }], [revision2])

      store.commitCatalogUpdateRun({
        sourceId: 1, catalogRevision: 2, evaluations: batch.evaluations, templates: [revision2], automatic: true,
        expectedProjectRevisions: batch.projectRevisions,
      })

      expect(store.getProject().revision).toBe(rootRevision)
      expect(store.getWorkspace(second.project.id, second.defaultWorkspaceId)).toMatchObject({
        revision: secondaryRevision,
        items: { [`cpu:${link.itemId}`]: expect.objectContaining({ specs: expect.objectContaining({ threads: 8 }) }) },
      })
    } finally {
      store.close()
    }
  })

  test('declines only the current catalog revision and reoffers a newer revision', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 2, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const revision1 = await catalogTemplate({ type: 'cpu', name: 'Example CPU 200', manufacturer: 'Example', model: 'CPU-200', specs: { cores: 4 } })
      const revision2 = await catalogTemplate({ ...revision1.item, specs: { cores: 6 } }, 2)
      const revision3 = await catalogTemplate({ ...revision1.item, specs: { cores: 8 } }, 3)
      store.createCatalogInventoryItems(revision1)
      const link = (store.getRegistryState() as any).links[0]
      store.registryTransaction((draft: any) => Object.assign(draft.links[0], { state: 'update-available', availableRevision: 2, availableContentHash: revision2.contentHash }))
      const evaluate = (template: any) => [{ ...store.evaluateCatalogUpdate(link.id, template), targetContentHash: template.contentHash }]
      store.commitCatalogUpdateRun({ sourceId: 1, catalogRevision: 2, evaluations: evaluate(revision2), templates: [revision2], automatic: false })
      expect((store.getRegistryState() as any).updateRuns[0]).toMatchObject({ appliedCount: 0, reviewCount: 1, skippedCount: 0 })
      const reviewGroup = store.getRegistryUpdateGroups().find((group: any) => group.status === 'review') as any
      store.updateInventoryItemProperties({ type: link.itemType, id: link.itemId }, { localNote: 'keep local' })
      expect(() => store.decideRegistryUpdateGroupById({
        groupId: reviewGroup.id,
        concurrencyToken: reviewGroup.concurrencyToken,
        decision: 'declined',
      })).toThrow(/refresh before continuing/iu)
      const refreshedGroup = store.getRegistryUpdateGroups().find((group: any) => group.status === 'review') as any
      const receipt = store.decideRegistryUpdateGroupById({
        groupId: refreshedGroup.id,
        concurrencyToken: refreshedGroup.concurrencyToken,
        decision: 'declined',
      })
      expect(receipt).toMatchObject({
        decisions: [{ previousGroupId: refreshedGroup.id, status: 'declined' }],
        affectedProjectIds: [],
      })
      expect((store.getRegistryState() as any).updateRuns[0]).toMatchObject({ appliedCount: 0, reviewCount: 0, skippedCount: 1 })
      const declinedState = await store.snapshotStores()
      store.decideRegistryUpdateGroups({
        groups: [{ templateKey: revision2.templateKey, toRevision: 2 }],
        decision: 'declined',
      })
      expect((await store.snapshotStores()).registry).toEqual(declinedState.registry)
      store.commitCatalogUpdateRun({ sourceId: 1, catalogRevision: 2, evaluations: evaluate(revision2), templates: [revision2], automatic: true })
      expect(store.getRegistryUpdateGroups()).toEqual([expect.objectContaining({ status: 'declined', toRevision: 2 })])

      store.registryTransaction((draft: any) => {
        draft.snapshot.revision = 3
        Object.assign(draft.links[0], { state: 'update-available', availableRevision: 3, availableContentHash: revision3.contentHash })
      })
      store.commitCatalogUpdateRun({ sourceId: 1, catalogRevision: 3, evaluations: evaluate(revision3), templates: [revision3], automatic: false })
      expect(store.getRegistryUpdateGroups()).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: 'declined', toRevision: 2 }),
        expect.objectContaining({ status: 'review', toRevision: 3 }),
      ]))
      store.decideRegistryUpdateGroups({
        groups: [{ templateKey: revision2.templateKey, toRevision: 2 }],
        decision: 'pending',
      })
      const reconsideredState = await store.snapshotStores()
      store.decideRegistryUpdateGroups({
        groups: [{ templateKey: revision2.templateKey, toRevision: 2 }],
        decision: 'pending',
      })
      expect((await store.snapshotStores()).registry).toEqual(reconsideredState.registry)
    } finally {
      store.close()
    }
  })

  test('persists bounded retry state for failed catalog evaluation runs', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
      })
      store.recordCatalogUpdateFailure({ sourceId: 1, catalogRevision: 4, error: new Error('temporary catalog failure') })
      expect(store.getRegistryUpdateStatus()).toMatchObject({
        catalogRevision: 4,
        state: 'failed',
        attemptCount: 1,
        retryAfter: '2026-08-12T01:01:00.000Z',
        error: 'temporary catalog failure',
      })
      store.recordCatalogUpdateFailure({ sourceId: 1, catalogRevision: 4, error: new Error('still unavailable') })
      expect(store.getRegistryUpdateStatus()).toMatchObject({
        state: 'failed',
        attemptCount: 2,
        retryAfter: '2026-08-12T01:02:00.000Z',
        error: 'still unavailable',
      })
    } finally {
      store.close()
    }
  })

  test('rejects a mixed catalog update batch without partially applying valid groups', async () => {
    const store = await emptyFixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.sources = [{ id: 1, kind: 'official-connected', displayName: 'Official Catalog', enabled: true, createdAt: '2026-08-12T00:00:00.000Z' }]
        draft.snapshot = { sourceId: 1, revision: 2, generatedAt: '2026-08-12T00:00:00.000Z', expiresAt: null, activatedAt: '2026-08-12T00:00:00.000Z', digest: 'b'.repeat(64), templateCount: 1, keyId: 'test-key' }
      })
      const revision1 = await catalogTemplate({ type: 'cpu', name: 'Example CPU 200', manufacturer: 'Example', model: 'CPU-200', specs: { cores: 4 } })
      const revision2 = await catalogTemplate({ ...revision1.item, specs: { cores: 6 } }, 2)
      const unavailableRevision = await catalogTemplate({ ...revision1.item, specs: { cores: 8 } }, 3)
      store.createCatalogInventoryItems(revision1)
      store.registryTransaction((draft: any) => Object.assign(draft.links[0], {
        state: 'update-available',
        availableRevision: 2,
        availableContentHash: revision2.contentHash,
      }))
      const beforeRevision = store.getProject().revision

      expect(() => store.applyRegistryUpdateGroups([revision2, unavailableRevision])).toThrow('One or more registry update groups were not found.')
      expect(store.getProject().revision).toBe(beforeRevision)
      expect((store.getRegistryState() as any).links[0]).toMatchObject({ state: 'update-available', importedRevision: 1, availableRevision: 2 })
    } finally {
      store.close()
    }
  })

  test('rolls back a catalog import when its registry link cannot persist', async () => {
    const store = await fixtureStore()
    try {
      store.registryTransaction((draft: any) => {
        draft.snapshot = {
          sourceId: 1,
          revision: 1,
          generatedAt: '2026-08-12T00:00:00.000Z',
          expiresAt: null,
          activatedAt: '2026-08-12T00:00:00.000Z',
          digest: 'b'.repeat(64),
          templateCount: 1,
          keyId: 'test-key',
        }
      })
      const template = await catalogTemplate({
        type: 'cpu', name: 'Rollback CPU', manufacturer: 'Example', model: 'ROLLBACK-1',
        specs: { cores: 4, threads: 8, socket: 'LGA1200' },
      })
      const beforeProject = store.getProject()
      const beforeRegistry = store.getRegistryState()
      store.core.database.exec(`
        CREATE TEMP TRIGGER reject_catalog_link
        BEFORE INSERT ON registry_links
        BEGIN
          SELECT RAISE(ABORT, 'injected registry failure');
        END;
      `)

      expect(() => store.createCatalogInventoryItems(template)).toThrow(/injected registry failure/iu)
      expect(store.getProject()).toEqual(beforeProject)
      expect(store.getRegistryState()).toEqual(beforeRegistry)
    } finally {
      store.close()
    }
  })

  test('round-trips authentication and backup management transactions', async () => {
    const store = await fixtureStore()
    try {
      const authentication = store.updateAuthentication((draft: any) => {
        draft.configuration.localEnabled = true
        draft.configuration.enabled = true
        draft.configuration.updatedAt = '2026-08-12T01:00:00.000Z'
      })
      expect(authentication.configuration).toMatchObject({ enabled: true, localEnabled: true })
      expect(authentication.accounts).toHaveLength(1)
      expect(authentication.accounts[0]).toMatchObject({ id: 1, username: 'owner' })

      const backups = store.updateBackupManagement((draft: any) => {
        draft.schedule.time = '04:15'
        draft.schedule.retention = 21
      })
      expect(backups.schedule).toMatchObject({ time: '04:15', retention: 21 })
      expect(backups.backups).toHaveLength(1)
      expect(backups.restores).toEqual([])
    } finally {
      store.close()
    }
  })

  test('persists owner bootstrap after built-in authorization records already exist', async () => {
    let store = await fixtureStore((snapshot) => {
      snapshot.authentication = createAuthenticationStore({ setupRequired: true }) as never
    })
    try {
      const initialRoles = (store.getAuthenticationState() as any).roles.map(({ id, key }: any) => ({ id, key }))
      const now = () => new Date('2026-08-12T01:00:00.000Z')
      const sessions = new SessionService({ store, now })
      const authentication = new AuthService({
        store,
        sessionService: sessions,
        now,
        runtime: {
          bootstrapCode: 'bootstrap-code',
          bootstrapSource: 'generated',
          externalUrl: null,
          oidcClientSecret: null,
          oidcClientSecretFile: null,
          oidcSecretLocked: false,
          backupEncryptionConfigured: false,
        },
      })
      const session = await authentication.bootstrap({
        bootstrapCode: 'bootstrap-code',
        username: 'owner',
        displayName: 'Homelab Owner',
        password: 'A-strong-owner-password-123!',
      })
      const bootstrapped = store.getAuthenticationState() as any

      expect(session.token).toBeString()
      expect(bootstrapped.accounts).toHaveLength(1)
      expect(bootstrapped.localCredentials).toHaveLength(1)
      expect(bootstrapped.securityEvents).toHaveLength(1)
      expect(bootstrapped.sessions).toHaveLength(1)
      expect(bootstrapped.accountRoles).toEqual([{
        id: 1,
        accountId: 1,
        roleId: 1,
        scopeKind: 'global',
        scopeId: 0,
      }])
      expect(bootstrapped.roles.map(({ id, key }: any) => ({ id, key }))).toEqual(initialRoles)

      const sessionRows = store.core.database.query('SELECT * FROM sessions ORDER BY id').all()
      await expect(authentication.loginLocal({ username: 'missing-user', password: 'wrong-password' }))
        .rejects.toThrow('Username or password is incorrect.')
      expect(store.core.database.query('SELECT * FROM sessions ORDER BY id').all()).toEqual(sessionRows)
      expect((store.getAuthenticationState() as any).securityEvents.at(-1).type).toBe('local-login-failed')

      const filePath = store.core.filePath
      store.close()
      store = new SqliteHomelabInventoryStore({
        core: await openManagedDatabase({ filePath, schemaName: 'core' }),
        appVersion: '0.16.11',
        now: () => Date.parse('2026-08-12T01:06:00.000Z'),
      })
      const restartedSessions = new SessionService({ store, now: () => new Date('2026-08-12T01:06:00.000Z') })
      const restartedAuth = new AuthService({ store, sessionService: restartedSessions, now })
      expect(restartedSessions.authenticateToken(session.token)?.account.id).toBe(1)
      expect((store.getAuthenticationState() as any).sessions[0].lastSeenAt).toBe('2026-08-12T01:06:00.000Z')
      await expect(restartedAuth.loginLocal({ username: 'owner', password: 'wrong-password' }))
        .rejects.toThrow('Username or password is incorrect.')
      const secondSession = await restartedAuth.loginLocal({ username: 'owner', password: 'A-strong-owner-password-123!' })
      await restartedAuth.logout({ headers: { cookie: `hli_session=${session.token}` } })
      expect(restartedSessions.authenticateToken(session.token)).toBeNull()
      expect(restartedSessions.authenticateToken(secondSession.token)?.account.id).toBe(1)
      expect((store.getAuthenticationState() as any).sessions[1].revokedAt).toBeNull()
      expect(() => assertAuthenticationStoreShape(store.getAuthenticationState())).not.toThrow()
    } finally {
      store.close()
    }
  })

  test.each([null, '2026-08-12T01:00:00.000Z'])('round-trips nullable authentication dates (%s) through SQLite and restart', async (nullableDate) => {
    let store = await fixtureStore()
    const timestamp = '2026-08-12T01:00:00.000Z'
    const expiresAt = '2026-08-13T01:00:00.000Z'
    try {
      const project = store.getProject()
      store.updateAuthentication((draft: any) => {
        draft.oidcIdentities.push({ id: draft.nextOidcIdentityId++, accountId: 1, issuer: 'https://identity.example.test', subject: 'owner', email: null, createdAt: timestamp, lastLoginAt: nullableDate })
        draft.sessions.push({ id: draft.nextSessionId++, accountId: 1, tokenHash: 'a'.repeat(64), remember: false, createdAt: timestamp, lastSeenAt: timestamp, idleExpiresAt: expiresAt, absoluteExpiresAt: expiresAt, revokedAt: nullableDate })
        draft.recoveryTokens.push({ id: draft.nextRecoveryTokenId++, accountId: 1, tokenHash: 'b'.repeat(64), createdAt: timestamp, expiresAt, usedAt: nullableDate })
        draft.oidcTransactions.push({ id: draft.nextOidcTransactionId++, accountId: 1, tokenHash: 'c'.repeat(64), state: 's'.repeat(32), nonce: 'n'.repeat(32), codeVerifier: 'v'.repeat(32), returnTo: '/', createdAt: timestamp, expiresAt, usedAt: nullableDate })
        draft.invitations.push({ id: draft.nextInvitationId++, email: 'invitee@example.test', identityType: 'local', status: nullableDate ? 'accepted' : 'pending', tokenHash: 'd'.repeat(64), createdByAccountId: 1, accountId: null, roleIds: [1], createdAt: timestamp, expiresAt, acceptedAt: nullableDate, revokedAt: nullableDate })
        draft.identityLinkRequests.push({ id: draft.nextIdentityLinkRequestId++, accountId: 1, identityType: 'oidc', status: nullableDate ? 'confirmed' : 'pending', tokenHash: 'e'.repeat(64), createdAt: timestamp, expiresAt, confirmedAt: nullableDate })
      })
      const assertDates = () => {
        const state = store.getAuthenticationState() as any
        expect(() => assertAuthenticationStoreShape(state)).not.toThrow()
        for (const [group, fields] of Object.entries({
          oidcIdentities: ['lastLoginAt'], sessions: ['revokedAt'], recoveryTokens: ['usedAt'],
          oidcTransactions: ['usedAt'], invitations: ['acceptedAt', 'revokedAt'], identityLinkRequests: ['confirmedAt'],
        })) {
          for (const field of fields) expect(state[group][0][field]).toBe(nullableDate)
        }
        return state
      }
      const before = assertDates()
      store.updateAuthentication(() => {})
      expect(assertDates()).toEqual(before)
      const filePath = store.core.filePath
      store.close()
      store = new SqliteHomelabInventoryStore({ core: await openManagedDatabase({ filePath, schemaName: 'core' }), appVersion: '0.16.11', now: () => Date.parse(timestamp) })
      expect(assertDates()).toEqual(before)
      store.updateAuthentication(() => {})
      expect(assertDates()).toEqual(before)
      expect(store.getProject()).toEqual(project)
      expect(() => store.updateAuthentication((draft: any) => { delete draft.sessions[0].revokedAt })).toThrow('revokedAt must be null or an ISO timestamp.')
      expect(() => store.updateAuthentication((draft: any) => { draft.sessions[0].revokedAt = 'invalid' })).toThrow('revokedAt must be null or an ISO timestamp.')
      expect(assertDates()).toEqual(before)
    } finally {
      store.close()
    }
  })

  test('removes an unassigned custom role without replacing built-in roles', async () => {
    const store = await fixtureStore((snapshot) => {
      snapshot.authentication = createAuthenticationStore() as never
    })
    try {
      const builtInRoles = (store.getAuthenticationState() as any).roles.map(({ id, key }: any) => ({ id, key }))
      const timestamp = '2026-08-12T01:00:00.000Z'
      const created = store.updateAuthentication((draft: any) => {
        draft.roles.push({
          id: draft.nextRoleId++,
          key: 'auditor',
          name: 'Auditor',
          description: 'Reviews inventory without editing it.',
          builtIn: false,
          active: true,
          createdAt: timestamp,
          updatedAt: timestamp,
        })
      }) as any
      expect(created.roles.some((role: any) => role.key === 'auditor')).toBe(true)

      const removed = store.updateAuthentication((draft: any) => {
        draft.roles = draft.roles.filter((role: any) => role.key !== 'auditor')
      }) as any
      expect(removed.roles.map(({ id, key }: any) => ({ id, key }))).toEqual(builtInRoles)
    } finally {
      store.close()
    }
  })

  test('rolls back authentication reconciliation when a dependent write fails', async () => {
    const store = await fixtureStore((snapshot) => {
      snapshot.authentication = createAuthenticationStore() as never
    })
    try {
      const before = store.getAuthenticationState()
      store.core.database.exec(`
        CREATE TEMP TRIGGER reject_authentication_session
        BEFORE INSERT ON sessions
        BEGIN
          SELECT RAISE(ABORT, 'injected authentication failure');
        END;
      `)

      expect(() => store.updateAuthentication((draft: any) => {
        draft.sessions.push({
          id: draft.nextSessionId++,
          accountId: null,
          tokenHash: 'c'.repeat(64),
          remember: false,
          createdAt: '2026-08-12T01:00:00.000Z',
          lastSeenAt: '2026-08-12T01:00:00.000Z',
          idleExpiresAt: '2026-08-12T02:00:00.000Z',
          absoluteExpiresAt: '2026-08-12T03:00:00.000Z',
          revokedAt: null,
          userAgent: null,
          ip: null,
        })
      })).toThrow(/injected authentication failure/iu)
      expect(store.getAuthenticationState()).toEqual(before)
    } finally {
      store.close()
    }
  })

  test('preserves public agent IDs and supports enrollment through heartbeat', async () => {
    const store = await fixtureStore()
    try {
      expect(store.findAgentDevice({ deviceId: 4, hostType: 'server', hostId: 7, protocolMajor: 1 })).toMatchObject({
        id: 4,
        hostType: 'server',
        hostId: 7,
      })
      const tokenHash = 'a'.repeat(64)
      const enrollment = store.createAgentEnrollment({
        hostType: 'server',
        hostId: 7,
        protocolMajor: 1,
        tokenHash,
        endpoint: 'https://inventory.example.test',
        createdAt: '2026-08-12T01:00:00.000Z',
        expiresAt: '2026-08-12T02:00:00.000Z',
      })
      expect(store.findAgentEnrollment({
        hostType: 'server', hostId: 7, protocolMajor: 1, tokenHash,
        nowMs: Date.parse('2026-08-12T01:30:00.000Z'),
      })).toMatchObject({ id: enrollment.id })

      const activated = store.activateAgentEnrollment({
        enrollmentId: enrollment.id,
        device: {
          hostType: 'server',
          hostId: 7,
          protocolMajor: 1,
          publicKey: 'replacement-agent-public-key',
          agentVersion: '0.2.0',
          capabilities: { hardware: true },
          createdAt: '2026-08-12T01:05:00.000Z',
          lastSeenAt: null,
          lastSequence: 0,
        },
      })
      expect(activated.revokedDeviceIds).toEqual([4])
      expect(activated.device.id).toBe(5)
      const heartbeat = store.recordAgentHeartbeat({
        deviceId: 5,
        host: { hostType: 'server', hostId: 7 },
        sequence: 1,
        status: {
          lastSeenAt: '2026-08-12T01:06:00.000Z',
          agentVersion: '0.2.0',
          hostname: 'fixture-host',
        },
      })
      expect(heartbeat.device.lastSequence).toBe(1)
      expect(store.getAgentStatusSummary({ now: Date.parse('2026-08-12T01:06:30.000Z') }).hosts['server:7']).toMatchObject({
        hostname: 'fixture-host', state: 'online', connected: true,
      })
    } finally {
      store.close()
    }
  })

  test('exports logical backup sections without runtime relationship keys', async () => {
    const store = await fixtureStore()
    try {
      const snapshot = await store.snapshotStores()
      expect(snapshot.meta.schemaVersion).toBe(29)
      expect(snapshot.project.placements[0]).toMatchObject({ itemType: 'server', itemId: 7 })
      expect(snapshot.project.assignments[0]).toMatchObject({ hostType: 'server', hostId: 7 })
      expect(snapshot.project.connections[0].from).toMatchObject({ itemType: 'switch', itemId: 1 })
      expect(Number.isSafeInteger(snapshot.project.connections[0].to.itemId)).toBe(true)
      expect(snapshot.project.placements.every((placement: any) => (
        Number.isSafeInteger(placement.itemId) && typeof placement.itemType === 'string'
      ))).toBe(true)
    } finally {
      store.close()
    }
  })

  test('restores one inventory section through an isolated SQLite file swap', async () => {
    const store = await fixtureStore()
    try {
      const definition = store.inventoryMetadata.createDefinition({
        name: 'Environment', fieldType: 'shortText', applicableItemTypes: ['server'],
      })
      const tag = store.inventoryMetadata.createTag({ name: 'Production', colorToken: 'red' })
      store.updateInventoryItemMetadata({ type: 'server', id: 7 }, {
        values: [{ definitionId: definition.id, value: 'Primary' }],
        tagIds: [tag.id],
      })
      const before = await store.snapshotStores()
      const projectBefore = structuredClone(before.project)
      const server = store.getProject().items['server:7'] as any
      store.updateInventoryItem({ type: 'server', id: 7 }, { ...server, name: 'Temporary name' })
      store.updateInventoryItemMetadata({ type: 'server', id: 7 }, { values: [], tagIds: [] })
      const projectImmediatelyBeforeRestore = (await store.snapshotStores()).project

      const restored = await store.replaceStoresAtomically({ inventory: before.inventory })

      expect((store.getProject().items['server:7'] as any).name).toBe(server.name)
      expect((await store.snapshotStores()).project).toEqual(projectImmediatelyBeforeRestore)
      expect(projectImmediatelyBeforeRestore).toEqual(projectBefore)
      expect(restored.inventory).toEqual(before.inventory)
      expect(store.getInventoryItemMetadata({ type: 'server', id: 7 })).toMatchObject({
        values: [{ definitionId: definition.id, value: 'Primary' }],
        tags: [{ id: tag.id, name: 'Production' }],
      })
      expect((await stat(store.core.filePath)).mode & 0o777).toBe(0o600)
      expect(store.getPersistenceHealth()).toMatchObject({ ok: true, engine: 'sqlite' })
    } finally {
      store.close()
    }
  })

  test('restores routing cache without changing authoritative project state', async () => {
    const store = await fixtureStore()
    try {
      seedCurrentRoutingCache(store)
      const before = await store.snapshotStores()
      store.setRoutingCache({ plannerVersion: 'temporary', geometryFingerprint: 'temporary', entries: [] })

      await store.replaceStoresAtomically({ routingCache: before.routingCache })

      const { workspaces: _workspaces, ...activeCache } = before.routingCache
      expect(store.getRoutingCache()).toEqual(activeCache)
      expect((await store.snapshotStores()).project).toEqual(before.project)
    } finally {
      store.close()
    }
  })

  test('rejects a selective inventory restore that would orphan untouched relationships', async () => {
    const store = await fixtureStore()
    try {
      const before = await store.snapshotStores()
      const invalidInventory = structuredClone(before.inventory)
      invalidInventory.servers = invalidInventory.servers.filter((server: any) => server.id !== 7)

      await expect(store.replaceStoresAtomically({ inventory: invalidInventory })).rejects.toThrow()

      expect(await store.snapshotStores()).toEqual(before)
      expect(store.getPersistenceHealth()).toMatchObject({ ok: true })
    } finally {
      store.close()
    }
  })

  test('round-trips a complete logical core snapshot with relational integrity', async () => {
    const store = await fixtureStore()
    try {
      seedCurrentRoutingCache(store)
      const before = await store.snapshotStores()

      await store.replaceStoresAtomically(before)

      expect(await store.snapshotStores()).toEqual(before)
      expect(store.getPersistenceHealth()).toMatchObject({ ok: true })
    } finally {
      store.close()
    }
  })

  test('rebuilds selected dependent domains before removing obsolete inventory hosts', async () => {
    const store = await fixtureStore((snapshot) => {
      snapshot.notificationState.incidents = []
      snapshot.notificationState.deliveryJobs = []
    })
    try {
      const replacement = await store.snapshotStores()
      replacement.inventory.servers = replacement.inventory.servers.filter((server: any) => server.id !== 7)
      replacement.project.placements = replacement.project.placements.filter((placement: any) => (
        placement.itemType !== 'server' || placement.itemId !== 7
      ))
      replacement.project.assignments = replacement.project.assignments.filter((assignment: any) => (
        assignment.hostType !== 'server' || assignment.hostId !== 7
      ))
      replacement.project.connections = replacement.project.connections.filter((connection: any) => (
        ![connection.from, connection.to].some((endpoint: any) => (
          (endpoint.itemType === 'server' && endpoint.itemId === 7)
          || (endpoint.hostedItemType === 'server' && endpoint.hostedItemId === 7)
        ))
      ))
      replacement.project.compatibilityPolicy = { disabledHosts: [], ignoredWarningIds: [] }
      delete replacement.project.workbooks
      replacement.agents = { enrollments: {}, devices: {}, hardwareSnapshots: {}, hardwareEvents: {} }
      replacement.agentStatus = { hosts: {} }

      await store.replaceStoresAtomically(replacement)

      expect(store.getProject().items['server:7']).toBeUndefined()
      expect(store.getProject().assignments).toEqual([])
      expect(store.getAgentStatusSummary().registeredHosts).toEqual([])
      expect(store.getPersistenceHealth()).toMatchObject({ ok: true })
    } finally {
      store.close()
    }
  })
})
