/**
 * dsh-archive-manager — host half: a session manager, not just an archive bin.
 *
 * Four Remote endpoints, no tools, no prompt text, no session events of its own, no HTTP routes:
 *
 * - list    every stored session (archived or not) with its disk footprint and state
 * - archive put sessions into DSH's registry-global archive set
 * - restore pull them back out
 * - delete  reclaim their log directories and caches, after unarchiving
 *
 * The archive set belongs to the host \`workspaceRegistry\` service, so this plugin writes it only
 * through \`archiveSession\` / \`unarchiveSession\`. A direct file rewrite exists solely for a
 * reduced composition with no registry.
 *
 * Deleting a session's log behind DSH's back leaves the running client catalog stale, which used to
 * force a restart. Each removal therefore also emits \`api-session/removed\`, the session feed event
 * the client model listens to, so lists drop the row immediately.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import {
  buildSessionView,
  deleteSessionData,
  describeError,
  dropFromArchiveSet,
  ID_PATTERN,
  readArchivedIds,
  resolveDshHome,
} from './lib/store.js'

export const name = 'dsh-archive-manager'

/** The row's host context, captured at activation. */
let hostContext = null

/** Append one boot stage to \`$DSH_HOME/cache/dsh-archive-manager.boot.log\` (never fatal). */
function markBoot(ctx, stage, detail) {
  try {
    const dir = join(resolveDshHome(ctx), 'cache')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'dsh-archive-manager.boot.log'), JSON.stringify({
      at: new Date().toISOString(),
      stage: stage,
      detail: detail === undefined ? '' : String(detail),
      pid: process.pid,
    }) + '\n', 'utf8')
  } catch {
    /* instrumentation must never decide whether the plugin lives */
  }
}

/**
 * Activate the plugin: register the Remote dispatch service the gateway calls as
 * \`ctx.get('dsh-archive-manager').list(...)\`.
 * @param ctx - host context of this row.
 */
export function apply(ctx) {
  markBoot(ctx, 'apply', 'entered')
  hostContext = ctx
  try {
    ctx.plugin(ArchiveManagerService)
    markBoot(ctx, 'service', 'registered')
  } catch (error) {
    markBoot(ctx, 'service-failed', describeError(error))
  }
  ctx.effect(() => () => {
    hostContext = null
  }, 'dsh-archive-manager: host context')
}

/** Lazy, failure-tolerant service lookup: every dependency here is optional. */
function serviceOf(ctx, key) {
  if (ctx === null || ctx === undefined || typeof ctx.get !== 'function') return undefined
  try {
    return ctx.get(key)
  } catch {
    return undefined
  }
}

/** Whether the running host currently holds this session. */
function isLive(ctx, id) {
  const sessions = serviceOf(ctx, 'sessions')
  if (sessions === null || sessions === undefined || typeof sessions.get !== 'function') return false
  try {
    return sessions.get(id) !== undefined
  } catch {
    return false
  }
}

/** An empty view carrying one message. */
function failedView(home, error) {
  return {
    success: false,
    home,
    error,
    generatedAt: Date.now(),
    rows: [],
    totals: { count: 0, archived: 0, active: 0, live: 0, missing: 0, bytes: 0 },
    archiveSetAvailable: false,
    warnings: [],
  }
}

/** Deduplicate and validate an { ids } argument. */
function idsOf(args) {
  const raw = args !== null && typeof args === 'object' && Array.isArray(args.ids) ? args.ids : []
  const ids = []
  const seen = new Set()
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (!ID_PATTERN.test(id) || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** Tell the running client model a session is gone (the piece a restart used to paper over). */
function announceRemoved(ctx, id) {
  if (ctx === null || ctx === undefined || typeof ctx.emit !== 'function') return
  try {
    ctx.emit('api-session/removed', id)
  } catch {
    /* an older host without the feed must not fail the delete */
  }
}

/** Drop one id from the durable archive set through the owning service, or the file fallback. */
async function unarchiveOne(ctx, home, id) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  if (registry !== null && registry !== undefined && typeof registry.unarchiveSession === 'function') {
    try {
      await registry.unarchiveSession(id)
      return { ok: true, via: 'registry', error: undefined }
    } catch (error) {
      return { ok: false, via: 'registry', error: describeError(error) }
    }
  }
  const dropped = await dropFromArchiveSet(home, id)
  return { ok: dropped.ok, via: 'file', error: dropped.error }
}

/** Put one id into the durable archive set. Running sessions are refused by the registry itself. */
async function archiveOne(ctx, home, id) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  if (registry !== null && registry !== undefined && typeof registry.archiveSession === 'function') {
    try {
      await registry.archiveSession(id, {})
      return { ok: true, error: undefined }
    } catch (error) {
      return { ok: false, error: describeError(error) }
    }
  }
  return { ok: false, error: 'workspaceRegistry 不可用，无法归档（' + home + '）' }
}

/** The whole management payload. */
async function listSessions(ctx) {
  const home = resolveDshHome(ctx)
  try {
    const view = await buildSessionView(home, { isLive: (id) => isLive(ctx, id) })
    const registry = serviceOf(ctx, 'workspaceRegistry')
    return Object.assign(view, {
      success: true,
      registry: registry !== null && registry !== undefined && typeof registry.archiveSession === 'function',
      liveGuard: serviceOf(ctx, 'sessions') !== undefined,
    })
  } catch (error) {
    return failedView(home, describeError(error))
  }
}

/** Archive { ids }: hides them from the normal lists, keeps every log. */
async function archiveSessions(ctx, args) {
  const ids = idsOf(args)
  if (ids.length === 0) return { success: false, error: 'empty-ids', results: [] }
  const home = resolveDshHome(ctx)
  const results = []
  for (const id of ids) {
    const archived = await archiveOne(ctx, home, id)
    results.push({ id, ok: archived.ok, error: archived.error })
  }
  return {
    success: results.every((row) => row.ok),
    archived: results.filter((row) => row.ok).length,
    results,
  }
}

/** Unarchive { ids } without touching any data. */
async function restoreSessions(ctx, args) {
  const ids = idsOf(args)
  if (ids.length === 0) return { success: false, error: 'empty-ids', results: [] }
  const home = resolveDshHome(ctx)
  const results = []
  for (const id of ids) {
    const restored = await unarchiveOne(ctx, home, id)
    results.push({ id, ok: restored.ok, via: restored.via, error: restored.error })
  }
  return {
    success: results.every((row) => row.ok),
    restored: results.filter((row) => row.ok).length,
    results,
  }
}

/** Delete { ids }: unarchive when needed, then reclaim the log directory, then tell the client. */
async function deleteSessions(ctx, args) {
  const ids = idsOf(args)
  if (ids.length === 0) return { success: false, error: 'empty-ids', results: [] }
  const home = resolveDshHome(ctx)
  const archivedSet = new Set((await readArchivedIds(home)).ids)
  const results = []
  for (const id of ids) {
    if (isLive(ctx, id)) {
      results.push({ id, ok: false, error: 'session-live', bytes: 0 })
      continue
    }
    if (archivedSet.has(id)) {
      const unarchived = await unarchiveOne(ctx, home, id)
      if (!unarchived.ok) {
        results.push({ id, ok: false, error: 'unarchive-failed: ' + String(unarchived.error), bytes: 0 })
        continue
      }
    }
    const removed = await deleteSessionData(home, id)
    if (removed.ok) announceRemoved(ctx, id)
    results.push({
      id,
      ok: removed.ok,
      bytes: removed.bytes,
      error: removed.error,
      removedCount: removed.removed.length,
    })
  }
  return {
    success: results.every((row) => row.ok),
    home,
    bytes: results.reduce((sum, row) => sum + (row.bytes || 0), 0),
    deleted: results.filter((row) => row.ok).length,
    results,
  }
}

/**
 * The Remote dispatch service. The gateway calls these as \`ctx.get('dsh-archive-manager')[method](args)\`;
 * the typert contract in lib/typert.host.js is what makes them reachable from the browser.
 */
class ArchiveManagerService extends Service {
  constructor(ctx) {
    super(ctx, 'dsh-archive-manager')
    // Build the binding inside the constructor: cordis returns a proxy from new, and a binding
    // created later would carry the proxy instead of this instance.
    this.typertRemote = Object.freeze({
      service: this,
      serviceKey: 'dsh-archive-manager',
      namespace: 'dsh-archive-manager',
    })
  }

  /** Every stored session with its archive state and disk footprint. */
  list() {
    return listSessions(hostContext)
  }

  /** Archive { ids }. */
  archive(args) {
    return archiveSessions(hostContext, args)
  }

  /** Unarchive { ids }. */
  restore(args) {
    return restoreSessions(hostContext, args)
  }

  /** Permanently delete { ids }. */
  delete(args) {
    return deleteSessions(hostContext, args)
  }
}
