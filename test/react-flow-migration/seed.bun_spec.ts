import { afterEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { seedFixture } from '../../scripts/react-flow-migration/seed'
import { openManagedDatabase } from '../../server/persistence/sqlite/database'
import { SqliteHomelabInventoryStore } from '../../server/persistence/sqlite-store'
import { assertNoIdentities, taskParent } from '../../scripts/react-flow-migration/local-runtime.mjs'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

test('seeds four current-schema canvases and refuses to overwrite the fixture', async () => {
  const root = join(taskParent, `hli-rf13-seed-${randomUUID()}`)
  roots.push(root)
  const receipt = await seedFixture(root, 'small')
  const core = await openManagedDatabase({ filePath: join(receipt.dataDir, 'databases/homelab-inventory.sqlite'), schemaName: 'core' })
  const store = new SqliteHomelabInventoryStore({ core })
  try {
    expect(core.database.query('PRAGMA foreign_key_check').all()).toEqual([])
    expect(core.database.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(receipt.canvases).toHaveLength(4)
    expect(store.getRegistryState().settings).toMatchObject({ mode: 'disabled', automaticContributions: false })
    for (const { id } of receipt.canvases) {
      const project = store.getWorkspace(receipt.projectId, id)
      expect(project.placements).toHaveLength(20)
      expect(project.connections).toHaveLength(30)
    }
    const one = store.getWorkspace(receipt.projectId, receipt.canvases[0].id)
    const two = store.getWorkspace(receipt.projectId, receipt.canvases[1].id)
    expect(one.connections.some(c => two.connections.some(d => d.id === c.id))).toBe(false)
    expect(receipt.fixtureHash).toMatch(/^[a-f0-9]{64}$/)
  } finally { store.close() }
  await expect(seedFixture(root, 'small')).rejects.toThrow()
  await assertNoIdentities(receipt.dataDir)
}, 30_000)

test('persists independent assignment identities and fixed components in every interaction canvas', async () => {
  const root = join(taskParent, `hli-rf13-seed-${randomUUID()}`)
  roots.push(root)
  const receipt = await seedFixture(root, 'interaction')
  const core = await openManagedDatabase({ filePath: join(receipt.dataDir, 'databases/homelab-inventory.sqlite'), schemaName: 'core' })
  const store = new SqliteHomelabInventoryStore({ core })
  try {
    const ids = new Set<number>()
    for (const canvas of receipt.canvases) {
      const project = store.getWorkspace(receipt.projectId, canvas.id)
      expect(project.placements).toHaveLength(4)
      expect(project.assignments).toHaveLength(1)
      expect(project.connections).toHaveLength(3)
      const power = project.connections.find(connection => connection.type === 'power')!
      expect(project.items[power.to.itemId].type).toBe('monitor')
      expect(project.items[power.to.itemId].ports?.find(port => port.id === power.to.portId)?.key).toBe('ac-input')
      expect(Object.values(project.items).find(item => item.type === 'server')?.fixedComponents).toHaveLength(1)
      expect(ids.has(project.assignments[0].id)).toBe(false)
      ids.add(project.assignments[0].id)
    }
    expect(core.database.query('PRAGMA foreign_key_check').all()).toEqual([])
    const project = store.getWorkspace(receipt.projectId, receipt.canvases[0].id)
    const panel = Object.values(project.items).find(item => item.type === 'patchPanel')!
    expect(() => store.forWorkspace(receipt.projectId, receipt.canvases[0].id)
      .updateInventoryItemAndReconcileCatalog({ type: panel.type, id: panel.id }, panel, 'a'.repeat(64))).not.toThrow()
  } finally { store.close() }
}, 30_000)
