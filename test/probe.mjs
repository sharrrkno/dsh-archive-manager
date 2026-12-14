import { buildSessionView, resolveDshHome } from '../lib/store.js'

const home = resolveDshHome(null)
const view = await buildSessionView(home, { isLive: () => false })
const byState = view.rows.reduce((acc, row) => {
  const key = row.archived ? 'archived' : 'active'
  acc[key] = (acc[key] || 0) + 1
  return acc
}, {})
console.log(JSON.stringify({
  home,
  success: view.success,
  totals: view.totals,
  byState,
  archivedRows: view.rows.filter((row) => row.archived).map((row) => ({
    id: row.id,
    title: row.title,
    bytes: row.bytes,
    missing: row.missing,
  })),
  newestThree: view.rows.slice(0, 3).map((row) => ({ title: row.title, archived: row.archived, bytes: row.bytes })),
}, null, 2))
