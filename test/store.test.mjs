import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildSessionView,
  deleteSessionData,
  dropFromArchiveSet,
  readArchivedIds,
  scanSessionDirs,
} from '../lib/store.js'

const SLUG = '--C-Projects-demo--'
const ID_A = 'session-aaaa1111-2222-3333-4444-555566667777'
const ID_B = 'session-bbbb1111-2222-3333-4444-555566667777'
const ID_C = 'session-cccc1111-2222-3333-4444-555566667777'
const ID_D = 'session-dddd1111-2222-3333-4444-555566667777'

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-am-'))
  await mkdir(join(home, 'sessions', SLUG, ID_A), { recursive: true })
  await mkdir(join(home, 'sessions', SLUG, ID_B), { recursive: true })
  await mkdir(join(home, 'sessions', SLUG, ID_D), { recursive: true })
  await mkdir(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true })

  await writeFile(join(home, 'sessions', SLUG, ID_A, 'session.v4.jsonl.zstd'), Buffer.alloc(2048, 7))
  await writeFile(join(home, 'sessions', SLUG, ID_B, 'session.v4.jsonl.zstd'), Buffer.alloc(1024, 3))
  await writeFile(join(home, 'sessions', SLUG, ID_D, 'session.v4.jsonl.zstd'), Buffer.alloc(512, 1))

  await writeFile(join(home, 'storages', 'session_projcache', 'sessions', ID_A + '.json'), JSON.stringify({
    version: 7,
    record: {
      identity: { cwd: 'C:\\Projects\\demo', createdAt: 1790000000000 },
      rows: { title: { ver: 1, seq: 9, val: 'Demo session' } },
    },
  }))
  await writeFile(join(home, 'storages', 'session_projcache.json'), JSON.stringify({
    unit: { name: 'session_projcache', version: 3 },
    global: null,
    tables: { sessions: { [ID_B]: { identity: { cwd: 'C:\\other' }, rows: { title: { ver: 1, seq: 3, val: 'Aggregate title' } } } } },
  }))
  await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['w1'], archivedSessionIds: [ID_A, ID_B, ID_C, 'not a valid id', ID_A], pinnedSessionIds: [] },
    tables: { workspaces: { w1: { path: 'C:\\Projects\\demo', title: 'demo', sessionIds: [ID_A], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } } },
  }))
  return home
}

test('readArchivedIds keeps order, drops duplicates and junk', async () => {
  const home = await fixture()
  const archived = await readArchivedIds(home)
  assert.equal(archived.available, true)
  assert.deepEqual(archived.ids, [ID_A, ID_B, ID_C])
})

test('scanSessionDirs indexes ids with byte sizes', async () => {
  const home = await fixture()
  const dirs = await scanSessionDirs(home)
  assert.equal(dirs.size, 3)
  assert.equal(dirs.get(ID_A).bytes, 2048)
  assert.equal(dirs.get(ID_A).slug, SLUG)
})

test('buildSessionView lists every stored session with its archive state', async () => {
  const home = await fixture()
  const view = await buildSessionView(home, { isLive: (id) => id === ID_D })
  assert.equal(view.success, true)
  assert.equal(view.rows.length, 4, 'three directories plus one archive-only id')
  assert.deepEqual(view.totals, { count: 4, archived: 3, live: 1, missing: 1, bytes: 3584, active: 1 })

  assert.equal(view.workspaces.length, 1, 'the page groups by the durable workspace list')
  assert.equal(view.workspaces[0].title, 'demo')
  assert.equal(view.workspaces[0].path, 'C:\\Projects\\demo')

  const rowA = view.rows.find((row) => row.id === ID_A)
  assert.equal(rowA.archived, true)
  assert.equal(rowA.title, 'Demo session')
  assert.equal(rowA.cwd, 'C:\\Projects\\demo')
  assert.equal(rowA.missing, false)

  const rowB = view.rows.find((row) => row.id === ID_B)
  assert.equal(rowB.archived, true)
  assert.equal(rowB.title, 'Aggregate title', 'falls back to the aggregate projection index')

  const rowC = view.rows.find((row) => row.id === ID_C)
  assert.equal(rowC.archived, true)
  assert.equal(rowC.missing, true, 'an archived id whose log is gone stays listed')
  assert.equal(rowC.bytes, 0)

  const rowD = view.rows.find((row) => row.id === ID_D)
  assert.equal(rowD.archived, false, 'a plain session is part of the manager list')
  assert.equal(rowD.live, true)
  assert.equal(rowD.bytes, 512)
})

test('buildSessionView sorts the newest activity first', async () => {
  const home = await fixture()
  await writeFile(join(home, 'sessions', SLUG, ID_D, 'session.v4.jsonl.zstd'), Buffer.alloc(4096, 1))
  const view = await buildSessionView(home, {})
  assert.equal(view.rows[0].id, ID_D)
})

test('deleteSessionData removes the log directory and the per-session cache', async () => {
  const home = await fixture()
  const result = await deleteSessionData(home, ID_A)
  assert.equal(result.ok, true)
  assert.ok(result.bytes >= 2048, 'log directory bytes are credited, cache file included')
  assert.equal(result.removed.length, 2)

  await assert.rejects(stat(join(home, 'sessions', SLUG, ID_A)))
  await assert.rejects(stat(join(home, 'storages', 'session_projcache', 'sessions', ID_A + '.json')))

  const dirs = await scanSessionDirs(home)
  assert.equal(dirs.has(ID_A), false)
  assert.equal(dirs.has(ID_B), true)
})

test('deleteSessionData refuses ids that could escape the sessions tree', async () => {
  const home = await fixture()
  const result = await deleteSessionData(home, '../storages')
  assert.equal(result.ok, false)
  assert.equal(result.error, 'invalid-id')
  await stat(join(home, 'storages', 'workspace.json'))
})

test('dropFromArchiveSet rewrites only the archive array', async () => {
  const home = await fixture()
  const dropped = await dropFromArchiveSet(home, ID_B)
  assert.equal(dropped.ok, true)
  const doc = JSON.parse(await readFile(join(home, 'storages', 'workspace.json'), 'utf8'))
  assert.deepEqual(doc.global.archivedSessionIds, [ID_A, ID_C, 'not a valid id', ID_A])
  assert.deepEqual(doc.global.workspaceIds, ['w1'])
  assert.equal(doc.tables.workspaces.w1.sessionIds[0], ID_A)
})
