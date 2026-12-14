/**
 * dsh-archive-manager — pure storage layer (no DSH imports, unit-testable).
 *
 * The manager owns no state of its own. Everything it shows comes from two durable places:
 *
 * 1. \`$DSH_HOME/sessions/<cwd-slug>/<session-id>/session.v4.jsonl.zstd\` — every stored session,
 *    including archived ones (archiving only hides a row; the log stays). Directory bytes are the
 *    space a delete reclaims.
 * 2. \`$DSH_HOME/storages/workspace.json\` → \`global.archivedSessionIds\` — DSH's registry-global
 *    archive set. This module only ever READS that file; the host \`workspaceRegistry\` service is
 *    the single writer.
 *
 * Titles/cwd/createdAt come from the session projection cache, which is a cache: a missing entry
 * only costs a placeholder title.
 */
import { readdir, readFile, rm, stat, writeFile, rename } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

/** Session ids are directory names: keep the alphabet strictly boring. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/

/**
 * Resolve the harness home directory.
 * @param ctx - host context (consulted through \`homePaths\` when that service exists).
 * @returns absolute DSH home path.
 */
export function resolveDshHome(ctx) {
  const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  if (fromEnv !== '') return resolve(fromEnv)
  const homePaths = ctx !== null && ctx !== undefined && typeof ctx.get === 'function' ? ctx.get('homePaths') : undefined
  if (homePaths !== null && typeof homePaths === 'object') {
    for (const key of ['home', 'root', 'dir', 'dshHome']) {
      const value = homePaths[key]
      if (typeof value === 'string' && value.trim() !== '') return resolve(value)
    }
  }
  return join(homedir(), '.dsh')
}

/** The five paths this plugin touches. */
export function pathsOf(home) {
  return {
    home,
    sessions: join(home, 'sessions'),
    workspace: join(home, 'storages', 'workspace.json'),
    projIndex: join(home, 'storages', 'session_projcache.json'),
    projSessions: join(home, 'storages', 'session_projcache', 'sessions'),
  }
}

/** Read and parse one JSON file; undefined for absent, unreadable or malformed. */
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** Write one JSON document atomically beside its target. */
async function writeJsonAtomic(file, value) {
  const temporary = file + '.archive-manager-' + process.pid + '.tmp'
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
}

/**
 * Read DSH's durable archive set.
 * @param home - DSH home.
 * @returns { ids, available, error } — ids deduplicated, order preserved.
 */
export async function readArchivedIds(home) {
  const doc = await readJson(pathsOf(home).workspace)
  if (doc === undefined) return { ids: [], available: false, error: 'workspace.json 不可读' }
  const raw = doc?.global?.archivedSessionIds
  if (!Array.isArray(raw)) return { ids: [], available: true, error: '工作区存储里没有 archivedSessionIds' }
  const ids = []
  const seen = new Set()
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (!ID_PATTERN.test(id) || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return { ids, available: true, error: undefined }
}

/**
 * Read the durable workspace list in display order: the directory groups the sidebar shows.
 * Sessions belong to a workspace through their header \`cwd\`, matched against these paths.
 * @param home - DSH home.
 * @returns [{ id, path, title }] in \`global.workspaceIds\` order.
 */
export async function readWorkspaces(home) {
  const doc = await readJson(pathsOf(home).workspace)
  if (doc === undefined) return []
  const order = Array.isArray(doc?.global?.workspaceIds) ? doc.global.workspaceIds : []
  const table = doc?.tables?.workspaces !== null && typeof doc?.tables?.workspaces === 'object' ? doc.tables.workspaces : {}
  const out = []
  for (const id of order) {
    const entry = table === undefined ? undefined : table[id]
    if (entry === null || typeof entry !== 'object') continue
    const path = typeof entry.path === 'string' ? entry.path : ''
    const title = typeof entry.title === 'string' ? entry.title : ''
    if (path === '') continue
    out.push({ id: String(id), path: path, title: title === '' ? path : title })
  }
  return out
}

/** Sum one directory tree: bytes, file count, newest mtime. */
export async function measureDir(dir) {
  let bytes = 0
  let files = 0
  let mtimeMs = 0
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { bytes, files, mtimeMs }
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await measureDir(full)
      bytes += nested.bytes
      files += nested.files
      if (nested.mtimeMs > mtimeMs) mtimeMs = nested.mtimeMs
      continue
    }
    try {
      const info = await stat(full)
      bytes += info.size
      files += 1
      if (info.mtimeMs > mtimeMs) mtimeMs = info.mtimeMs
    } catch {
      /* a vanished file contributes nothing */
    }
  }
  return { bytes, files, mtimeMs }
}

/**
 * Index every stored session directory by session id.
 * @param home - DSH home.
 * @param options - { only } limits measurement to a set of ids (listing everything measures all).
 * @returns Map<sessionId, { id, slug, dir, bytes, files, mtimeMs }>.
 */
export async function scanSessionDirs(home, options) {
  const root = pathsOf(home).sessions
  const only = options !== null && typeof options === 'object' && options.only instanceof Set ? options.only : null
  const found = new Map()
  let slugs = []
  try {
    slugs = await readdir(root, { withFileTypes: true })
  } catch {
    return found
  }
  for (const slug of slugs) {
    if (!slug.isDirectory()) continue
    const slugDir = join(root, slug.name)
    let children = []
    try {
      children = await readdir(slugDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of children) {
      if (!child.isDirectory()) continue
      if (!ID_PATTERN.test(child.name)) continue
      const dir = join(slugDir, child.name)
      if (only !== null && !only.has(child.name)) {
        found.set(child.name, { id: child.name, slug: slug.name, dir, bytes: 0, files: 0, mtimeMs: 0 })
        continue
      }
      const measured = await measureDir(dir)
      found.set(child.name, { id: child.name, slug: slug.name, dir, ...measured })
    }
  }
  return found
}

/** Lift the durable fields this plugin displays out of one projection record. */
function pickProjection(record) {
  if (record === null || typeof record !== 'object') return undefined
  const rows = record.rows !== null && typeof record.rows === 'object' ? record.rows : {}
  const titleValue = rows.title !== undefined && rows.title !== null ? rows.title.val : undefined
  const title = typeof titleValue === 'string' ? titleValue.trim() : ''
  const identity = record.identity !== null && typeof record.identity === 'object' ? record.identity : {}
  const cwd = typeof identity.cwd === 'string' ? identity.cwd : ''
  const createdAt = typeof identity.createdAt === 'number' ? identity.createdAt : null
  if (title === '' && cwd === '' && createdAt === null) return undefined
  return { title, cwd, createdAt }
}

/** Resolve one session's title / cwd / createdAt through the projection cache. */
export async function readProjection(home, id, indexCache) {
  const paths = pathsOf(home)
  const perSession = await readJson(join(paths.projSessions, id + '.json'))
  const one = pickProjection(perSession?.record === undefined ? perSession : perSession.record)
  if (one !== undefined) return one
  if (indexCache !== null && typeof indexCache === 'object') {
    if (indexCache.status !== 'loaded') {
      indexCache.doc = await readJson(paths.projIndex)
      indexCache.status = 'loaded'
    }
    return pickProjection(indexCache.doc?.tables?.sessions?.[id])
  }
  return undefined
}

/**
 * Build the management page payload: EVERY stored session, newest activity first, each carrying
 * its archive state. Archived ids whose log directory is gone are kept (missing: true) so a dead
 * archive entry stays visible and removable.
 * @param home - DSH home.
 * @param options - { isLive } optional predicate for sessions held by the running host.
 * @returns the view object the client renders.
 */
export async function buildSessionView(home, options) {
  const isLive = options !== null && typeof options === 'object' && typeof options.isLive === 'function'
    ? options.isLive
    : () => false
  const archived = await readArchivedIds(home)
  const archivedSet = new Set(archived.ids)
  const workspaces = await readWorkspaces(home)
  const dirs = await scanSessionDirs(home)
  const indexCache = { status: 'idle', doc: undefined }
  const rows = []
  const seen = new Set()

  const push = async (id, dir) => {
    const projection = await readProjection(home, id, indexCache)
    let live = false
    try {
      live = isLive(id) === true
    } catch {
      live = false
    }
    rows.push({
      id,
      title: projection !== undefined ? projection.title : '',
      cwd: projection !== undefined ? projection.cwd : '',
      createdAt: projection !== undefined ? projection.createdAt : null,
      bytes: dir !== undefined ? dir.bytes : 0,
      files: dir !== undefined ? dir.files : 0,
      mtimeMs: dir !== undefined ? dir.mtimeMs : 0,
      slug: dir !== undefined ? dir.slug : '',
      dir: dir !== undefined ? dir.dir : '',
      archived: archivedSet.has(id),
      missing: dir === undefined,
      live,
    })
  }

  for (const [id, dir] of dirs) {
    seen.add(id)
    await push(id, dir)
  }
  for (const id of archived.ids) {
    if (seen.has(id)) continue
    await push(id, undefined)
  }

  rows.sort((left, right) => (right.mtimeMs - left.mtimeMs) || left.id.localeCompare(right.id))
  const warnings = []
  if (archived.error !== undefined) warnings.push(archived.error)
  const totals = {
    count: rows.length,
    archived: rows.filter((row) => row.archived).length,
    live: rows.filter((row) => row.live).length,
    missing: rows.filter((row) => row.missing).length,
    bytes: rows.reduce((sum, row) => sum + row.bytes, 0),
  }
  totals.active = totals.count - totals.archived
  return {
    success: true,
    home,
    generatedAt: Date.now(),
    rows,
    totals,
    workspaces,
    archiveSetAvailable: archived.available,
    warnings,
  }
}

/**
 * Delete one session's stored data: its log directory in every cwd bucket plus its per-session
 * projection cache file.
 * @returns { id, ok, bytes, removed, error }
 */
export async function deleteSessionData(home, id) {
  if (!ID_PATTERN.test(id)) return { id, ok: false, bytes: 0, removed: [], error: 'invalid-id' }
  const paths = pathsOf(home)
  const removed = []
  let bytes = 0
  let slugs = []
  try {
    slugs = await readdir(paths.sessions, { withFileTypes: true })
  } catch {
    slugs = []
  }
  for (const slug of slugs) {
    if (!slug.isDirectory()) continue
    const target = join(paths.sessions, slug.name, id)
    let info
    try {
      info = await stat(target)
    } catch {
      continue
    }
    if (!info.isDirectory()) continue
    const measured = await measureDir(target)
    try {
      await rm(target, { recursive: true, force: true })
      bytes += measured.bytes
      removed.push(target)
    } catch (error) {
      return { id, ok: false, bytes, removed, error: describeError(error) }
    }
  }
  const cacheFile = join(paths.projSessions, id + '.json')
  try {
    const info = await stat(cacheFile)
    await rm(cacheFile, { force: true })
    bytes += info.size
    removed.push(cacheFile)
  } catch {
    /* no cache entry */
  }
  return { id, ok: true, bytes, removed, error: undefined }
}

/**
 * Remove one id from the durable archive set without the workspace service (reduced compositions).
 * The host workspaceRegistry stays the only writer whenever it exists.
 */
export async function dropFromArchiveSet(home, id) {
  const file = pathsOf(home).workspace
  const doc = await readJson(file)
  if (doc === undefined) return { ok: false, error: 'workspace.json 不可读' }
  const raw = doc?.global?.archivedSessionIds
  if (!Array.isArray(raw)) return { ok: false, error: '没有 archivedSessionIds' }
  const next = raw.filter((value) => value !== id)
  if (next.length === raw.length) return { ok: true, error: undefined }
  doc.global.archivedSessionIds = next
  try {
    await writeJsonAtomic(file, doc)
    return { ok: true, error: undefined }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

/** One readable line from an unknown thrown value. */
export function describeError(error) {
  if (error instanceof Error) return error.message
  return String(error)
}
