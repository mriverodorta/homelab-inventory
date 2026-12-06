import { createHash } from 'node:crypto'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CORE_MIGRATIONS } from '../../server/persistence/core/migrations/manifest'
import { openManagedDatabase } from '../../server/persistence/sqlite/database'
import { applyCommittedMigrations } from '../../server/persistence/sqlite/migrator'
import { SqliteHomelabInventoryStore } from '../../server/persistence/sqlite-store'
import { writeActivationMarker } from '../../server/persistence/migration/activation-marker'
import { openTelemetryDatabase, closeTelemetryDatabase } from '../../server/telemetry/database.mjs'
import { TELEMETRY_SCHEMA_VERSION } from '../../server/telemetry/schema.mjs'
import { CatalogIndex, CATALOG_INDEX_SCHEMA_VERSION } from '../../server/registry/catalog-index.mjs'
import { createCanvasFixture, createInteractionFixture, FIXTURE_TIME, type FixtureScale } from '../../test/react-flow-migration/fixture'
import { assertNoIdentities, repositoryRoot, reserveTaskRoot } from './local-runtime.mjs'

export async function seedFixture(root: string, scale: FixtureScale | 'interaction') {
  const fixture = scale === 'interaction' ? createInteractionFixture(2) : createCanvasFixture(scale, 2)
  await reserveTaskRoot(root)
  const dataDir = join(root, 'data')
  const databaseDir = join(dataDir, 'databases')
  const { version } = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'))
  const core = await openManagedDatabase({ filePath: join(databaseDir, 'homelab-inventory.sqlite'), schemaName: 'core' })
  const store = new SqliteHomelabInventoryStore({ core, dataDir, appVersion: version, now: () => Date.parse(FIXTURE_TIME) })
  let receipt
  try {
    await applyCommittedMigrations(core, await Promise.all(CORE_MIGRATIONS.map(async migration => ({
      id: migration.id, sha256: migration.sha256,
      sql: await readFile(join(repositoryRoot, 'server/persistence/core/migrations/generated', migration.file), 'utf8'),
    }))), { applicationVersion: version })
    store.updateRegistrySettings({ mode: 'disabled', automaticContributions: false, automaticSafeUpdates: false, defaultInventorySource: 'manual' })
    const workbook = store.createProject({ name: 'Synthetic migration lab', includesGlobalInventory: true })
    const projectId = workbook.project.id
    store.updateWorkspaceMetadata(projectId, workbook.defaultWorkspaceId, { name: 'Canvas A' })
    for (const name of ['Canvas B', 'Canvas C', 'Canvas D']) {
      store.createWorkspace(projectId, { type: 'canvas', name, iconKey: 'network', colorKey: 'blue' })
    }
    const canvases = store.getProjectWorkbook(projectId).workspaces.filter(w => w.type === 'canvas').map(({ id, name }) => ({ id, name }))
    const sourceToRuntime = new Map<string, string>()
    const portIds = new Map<string, number>()
    for (const item of Object.values(fixture.items)) {
      const project = store.createInventoryItemsForProject(projectId, { ...item, scope: 'project' })
      const inserted = Object.values(project.items).find(candidate => candidate.name === item.name)!
      if (!inserted) throw new Error('Synthetic inventory creation failed.')
      sourceToRuntime.set(item.key!, inserted.key)
      for (const port of item.ports ?? []) {
        const matches = (inserted.ports ?? []).filter(candidate => candidate.kind === port.kind
          && candidate.type === port.type && (port.key ? candidate.key === port.key : candidate.slotNumber === port.slotNumber))
        if (matches.length !== 1) throw new Error(`Ambiguous synthetic port: ${item.type}/${port.type}/${port.slotNumber}`)
        portIds.set(`${item.key}/${port.id}`, matches[0].id)
      }
    }
    for (const [index, workspace] of canvases.entries()) {
      const current = store.getWorkspace(projectId, workspace.id)
      const connectionOffset = index * fixture.connections.length
      store.setWorkspace(projectId, workspace.id, {
        ...current,
        assignments: fixture.assignments.map(a => ({
          ...a, id: a.id + index * fixture.assignments.length,
          serverId: sourceToRuntime.get(a.serverId)!, itemId: sourceToRuntime.get(a.itemId)!,
        })),
        nextAssignmentId: (index + 1) * fixture.assignments.length + 1,
        placements: fixture.placements.map(p => ({ ...p, serverId: sourceToRuntime.get(p.serverId)! })),
        connections: fixture.connections.map(c => ({
          ...c, id: c.id + connectionOffset,
          from: { ...c.from, itemId: sourceToRuntime.get(c.from.itemId)!, portId: portIds.get(`${c.from.itemId}/${c.from.portId}`)! },
          to: { ...c.to, itemId: sourceToRuntime.get(c.to.itemId)!, portId: portIds.get(`${c.to.itemId}/${c.to.portId}`)! },
        })),
        nextConnectionId: connectionOffset + fixture.connections.length + 1,
      })
    }
    store.dismissOnboarding()
    await store.acknowledgeReleaseNotes()
    receipt = {
      schemaVersion: 1, kind: 'synthetic-react-flow-migration', scale, dataDir, projectId, canvases,
      fixtureHash: createHash('sha256').update(JSON.stringify(fixture)).digest('hex'),
      nodeCount: fixture.placements.length, cableCount: fixture.connections.length,
    }
    if (core.database.query('PRAGMA foreign_key_check').all().length) throw new Error('Synthetic fixture has invalid references.')
  } finally { store.close() }
  const telemetry = await openTelemetryDatabase({ dataDir, filePath: join(databaseDir, 'telemetry.sqlite') })
  closeTelemetryDatabase(telemetry)
  const catalogPath = join(databaseDir, 'catalog.sqlite')
  await new CatalogIndex(catalogPath).rebuild({ templates: [] })
  await chmod(catalogPath, 0o600)
  await writeActivationMarker(dataDir, {
    version: 1, engine: 'sqlite', status: 'active', applicationVersion: version,
    activatedAt: FIXTURE_TIME, sourceSchemaVersion: 0,
    backupPath: 'synthetic-fixture-no-source-backup',
    databases: {
      core: { path: 'databases/homelab-inventory.sqlite', schemaVersion: CORE_MIGRATIONS.length },
      telemetry: { path: 'databases/telemetry.sqlite', schemaVersion: TELEMETRY_SCHEMA_VERSION },
      catalog: { path: 'databases/catalog.sqlite', schemaVersion: CATALOG_INDEX_SCHEMA_VERSION },
    },
  })
  await assertNoIdentities(dataDir)
  await writeFile(join(root, 'fixture-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  return receipt
}

if (import.meta.main) {
  const [root, scale] = process.argv.slice(2)
  console.log(JSON.stringify(await seedFixture(root, scale as FixtureScale)))
}
