// client.js — the browser half of dsh-archive-manager: a workspace-grouped session manager.
//
// Registrations (both disposable with the row's fiber):
//   * sidebar.panellist — the 「会话管理」 row in the left panel list (icon + label).
//   * main (key = the panel id) — the page it opens.
//
// The page mirrors the sidebar's structure: one collapsible group per durable workspace, each
// with its own select-all and count, plus one action row that keeps 全选 next to the batch
// buttons (归档所选 / 恢复所选 / 删除所选). Every mutation goes through this package's typert
// Remote contract; deletes also make the host emit api-session/removed.
window.__ModuleLoader__.load({
  id: 'dsh-archive-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useRef, useSyncExternalStore } = React

    const PACKAGE = 'dsh-archive-manager'
    const PANEL_ID = 'archive-manager'

    const DICT_ZH = {
      entry: '会话管理',
      page_title: '会话管理',
      page_sub: '按工作区分组管理全部会话：批量归档、恢复或永久删除。运行中的会话不能归档或删除。',
      refresh: '刷新',
      search_ph: '搜索标题、路径或 ID…',
      sort_label: '排序',
      sort_recent: '最近活动',
      sort_created: '创建时间',
      sort_size: '占用空间',
      sort_title: '标题',
      filter_all: '全部',
      filter_active: '未归档',
      filter_archived: '已归档',
      select_all: '全选',
      group_all: '全选本组',
      selected_n: '已选 {n} 项',
      clear: '取消选择',
      archive: '归档',
      restore: '恢复',
      delete: '删除',
      archive_selected: '归档所选',
      restore_selected: '恢复所选',
      delete_selected: '删除所选',
      loading: '读取中…',
      empty_title: '没有会话',
      empty_hint: '这个筛选条件下没有会话。',
      no_match: '没有匹配的会话',
      no_workspace: '未归入工作区',
      badge_archived: '已归档',
      badge_live: '运行中',
      badge_missing: '日志缺失',
      confirm_title: '确认删除 {n} 个会话？',
      confirm_body: '会话日志会从磁盘永久移除，无法恢复。',
      confirm_delete: '永久删除',
      cancel: '取消',
      notice_deleted: '已删除 {n} 个会话，释放 {size}',
      notice_restored: '已恢复 {n} 个会话',
      notice_archived: '已归档 {n} 个会话',
      err_load: '读取失败：{reason}',
      err_delete: '删除失败：{reason}',
      err_restore: '恢复失败：{reason}',
      err_archive: '归档失败：{reason}',
      err_channel: '当前宿主没有可用的 Remote 通道',
      err_endpoint: '端点未挂载（插件主机半未激活）',
      total_line: '{n} 个会话 · 共 {size}',
      updated_at: '更新于 {time}',
      unknown_title: '未命名会话',
      warn_missing: '{n} 个归档条目在磁盘上已无日志目录，可以直接清掉。',
      no_selection: '未选择会话',
    }

    const DICT_EN = {
      entry: 'Sessions',
      page_title: 'Session manager',
      page_sub: 'Manage every session grouped by workspace: archive, restore or delete in bulk. A running session can neither be archived nor deleted.',
      refresh: 'Refresh',
      search_ph: 'Search title, path or id…',
      sort_label: 'Sort',
      sort_recent: 'Recent activity',
      sort_created: 'Created',
      sort_size: 'Size',
      sort_title: 'Title',
      filter_all: 'All',
      filter_active: 'Active',
      filter_archived: 'Archived',
      select_all: 'All',
      group_all: 'Select group',
      selected_n: '{n} selected',
      clear: 'Clear',
      archive: 'Archive',
      restore: 'Restore',
      delete: 'Delete',
      archive_selected: 'Archive selected',
      restore_selected: 'Restore selected',
      delete_selected: 'Delete selected',
      loading: 'Loading…',
      empty_title: 'No sessions',
      empty_hint: 'Nothing matches this filter.',
      no_match: 'No matching session',
      no_workspace: 'No workspace',
      badge_archived: 'Archived',
      badge_live: 'Running',
      badge_missing: 'Log missing',
      confirm_title: 'Delete {n} session(s)?',
      confirm_body: 'Their logs are removed from disk permanently. This cannot be undone.',
      confirm_delete: 'Delete forever',
      cancel: 'Cancel',
      notice_deleted: 'Deleted {n} session(s), freed {size}',
      notice_restored: 'Restored {n} session(s)',
      notice_archived: 'Archived {n} session(s)',
      err_load: 'Could not load: {reason}',
      err_delete: 'Delete failed: {reason}',
      err_restore: 'Restore failed: {reason}',
      err_archive: 'Archive failed: {reason}',
      err_channel: 'This host exposes no Remote channel',
      err_endpoint: 'Endpoint not mounted (host half inactive)',
      total_line: '{n} sessions · {size}',
      updated_at: 'updated {time}',
      unknown_title: 'Untitled session',
      warn_missing: '{n} archived entries have no log directory left; they can be cleaned up.',
      no_selection: 'No session selected',
    }

    const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

    function formatBytes(value) {
      let size = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
      let unit = 0
      while (size >= 1024 && unit < UNITS.length - 1) {
        size = size / 1024
        unit += 1
      }
      const shown = unit === 0 ? String(Math.round(size)) : size.toFixed(size >= 100 ? 0 : 1)
      return shown + ' ' + UNITS[unit]
    }

    function baseName(path) {
      if (typeof path !== 'string' || path === '') return ''
      const parts = path.split(/[\\\\/]+/).filter(Boolean)
      return parts.length === 0 ? path : parts[parts.length - 1]
    }

    function timeLabel(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
      const date = new Date(ms)
      const pad = (n) => (n < 10 ? '0' + n : String(n))
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    function sortValue(row, sort) {
      if (sort === 'size') return row.bytes
      if (sort === 'created') return row.createdAt === null ? 0 : row.createdAt
      if (sort === 'title') return 0
      return row.mtimeMs
    }

    function filterRows(rows, query, filter, sort) {
      const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
      const kept = rows.filter((row) => {
        if (filter === 'active' && row.archived) return false
        if (filter === 'archived' && !row.archived) return false
        if (needle === '') return true
        return (row.title + ' ' + row.cwd + ' ' + row.id).toLowerCase().indexOf(needle) >= 0
      })
      kept.sort((left, right) => {
        if (sort === 'title') {
          const leftText = left.title === '' ? left.id : left.title
          const rightText = right.title === '' ? right.id : right.title
          return leftText.localeCompare(rightText)
        }
        const delta = sortValue(right, sort) - sortValue(left, sort)
        return delta === 0 ? left.id.localeCompare(right.id) : delta
      })
      return kept
    }

    /**
     * Group the visible rows the way the sidebar does: one group per durable workspace in the
     * user's own order, then any cwd that is not a registered workspace, then no-cwd sessions.
     * Empty groups disappear, so filtering never leaves a header without rows.
     */
    function groupRows(rows, workspaces, noWorkspaceLabel) {
      const groups = []
      const byKey = new Map()
      const make = (key, title, path) => {
        const group = { key: key, title: title, path: path, rows: [] }
        groups.push(group)
        byKey.set(key, group)
        return group
      }
      for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
        if (typeof workspace.path !== 'string' || workspace.path === '') continue
        const key = 'cwd:' + workspace.path.toLowerCase()
        if (!byKey.has(key)) make(key, typeof workspace.title === 'string' ? workspace.title : workspace.path, workspace.path)
      }
      for (const row of rows) {
        const cwd = typeof row.cwd === 'string' ? row.cwd : ''
        const key = cwd === '' ? 'cwd:none' : 'cwd:' + cwd.toLowerCase()
        if (!byKey.has(key)) make(key, cwd === '' ? noWorkspaceLabel : baseName(cwd), cwd)
        byKey.get(key).rows.push(row)
      }
      return groups.filter((group) => group.rows.length > 0)
    }

    let state = {
      view: null,
      loading: false,
      error: null,
      query: '',
      filter: 'all',
      sort: 'recent',
      selected: [],
      collapsed: [],
      confirming: [],
      notice: null,
    }

    const listeners = new Set()
    let noticeTimer = null

    function snapshot() {
      return state
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }

    function commit(next) {
      state = Object.assign({}, state, next)
      for (const listener of Array.from(listeners)) {
        try {
          listener()
        } catch (error) {
          /* one broken subscriber must not stop the others */
        }
      }
    }

    function notify(kind, text) {
      commit({ notice: { kind: kind, text: text } })
      if (noticeTimer !== null) clearTimeout(noticeTimer)
      noticeTimer = setTimeout(() => {
        noticeTimer = null
        commit({ notice: null })
      }, 5200)
    }

    function toggleSelection(id) {
      const selected = state.selected.indexOf(id) >= 0
        ? state.selected.filter((value) => value !== id)
        : state.selected.concat([id])
      commit({ selected: selected })
    }

    function setSelection(ids) {
      commit({ selected: ids.slice() })
    }

    function toggleCollapsed(key) {
      const collapsed = state.collapsed.indexOf(key) >= 0
        ? state.collapsed.filter((value) => value !== key)
        : state.collapsed.concat([key])
      commit({ collapsed: collapsed })
    }

    const CSS = [
      '.am-page{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;height:100%;min-height:0;width:100%;max-width:1080px;margin:0 auto;padding:18px 20px 14px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55;}',
      '.am-head{display:flex;align-items:flex-start;gap:12px;}',
      '.am-head-text{flex:1;min-width:0;}',
      '.am-title{margin:0;font-size:16px;font-weight:650;letter-spacing:.1px;}',
      '.am-sub{margin:3px 0 0;color:var(--dsw-alias-label-tertiary);font-size:12px;}',
      '.am-count{color:var(--dsw-alias-label-tertiary);font-size:12px;white-space:nowrap;}',
      '.am-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.am-chip{padding:3px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;}',
      '.am-chip:hover{background:var(--dsw-alias-bg-layer-2);}',
      '.am-chip-on{border-color:var(--dsw-alias-state-business-primary,#3b6cf6);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);}',
      '.am-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.am-input{flex:1;min-width:180px;box-sizing:border-box;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:inherit;font:inherit;font-size:12.5px;}',
      '.am-input:focus{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}',
      '.am-select{padding:6px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:inherit;font:inherit;font-size:12.5px;}',
      '.am-list{flex:1 1 auto;min-height:120px;overflow:auto;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);}',
      '.am-group-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:12px;font-weight:650;}',
      '.am-group-toggle{display:flex;align-items:center;gap:6px;flex:1;min-width:0;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;}',
      '.am-group-caret{flex:none;width:12px;color:var(--dsw-alias-label-tertiary);}',
      '.am-group-icon{flex:none;color:var(--dsw-alias-state-business-primary,#7fa9ff);}',
      '.am-group-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.am-group-count{flex:none;color:var(--dsw-alias-label-tertiary);font-weight:500;}',
      '.am-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;padding:8px 14px 8px 32px;border-bottom:.5px solid var(--dsw-alias-border-l1);}',
      '.am-row:hover{background:var(--dsw-alias-bg-layer-2);}',
      '.am-check{width:14px;height:14px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer;}',
      '.am-cell{min-width:0;}',
      '.am-name{display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px;}',
      '.am-name-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.am-meta{margin-top:1px;color:var(--dsw-alias-label-tertiary);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.am-badge{flex:none;padding:0 6px;border-radius:999px;font-size:10.5px;font-weight:600;line-height:17px;border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);}',
      '.am-badge-archived{color:#7fa9ff;border-color:rgba(127,169,255,.45);}',
      '.am-badge-live{color:#f0b45c;border-color:rgba(240,180,92,.45);}',
      '.am-badge-missing{color:#ff7b7b;border-color:rgba(255,123,123,.45);}',
      '.am-row-actions{display:flex;align-items:center;gap:6px;}',
      '.am-btn{flex:none;padding:4px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;}',
      '.am-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}',
      '.am-btn:disabled{opacity:.45;cursor:default;}',
      '.am-btn-danger{color:#ff8080;border-color:rgba(255,128,128,.4);}',
      '.am-btn-danger:hover:not(:disabled){background:rgba(255,128,128,.12);color:#ff9a9a;}',
      '.am-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.am-foot-text{flex:1;min-width:110px;color:var(--dsw-alias-label-tertiary);font-size:12px;}',
      '.am-empty{padding:40px 20px;text-align:center;color:var(--dsw-alias-label-tertiary);}',
      '.am-empty strong{display:block;margin-bottom:4px;color:var(--dsw-alias-label-secondary);font-size:13px;}',
      '.am-notice{font-size:12px;}',
      '.am-notice-ok{color:#5fd08a;}',
      '.am-notice-err{color:#ff8f8f;}',
      '.am-warn{font-size:12px;color:#f0b45c;}',
      '.am-entry{display:inline-flex;align-items:center;gap:6px;}',
      '.am-confirm{position:fixed;inset:0;z-index:90;display:grid;place-items:center;padding:24px;background:rgba(4,6,12,.55);}',
      '.am-confirm-card{width:min(420px,100%);padding:18px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-alias-bg-layer-1,#16181d);color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(0,0,0,.5);}',
      '.am-confirm-card h4{margin:0 0 6px;font-size:14px;font-weight:650;}',
      '.am-confirm-card p{margin:0 0 14px;color:var(--dsw-alias-label-tertiary);font-size:12.5px;}',
      '.am-confirm-actions{display:flex;justify-content:flex-end;gap:8px;}',
      '@media(max-width:720px){.am-row{grid-template-columns:auto minmax(0,1fr);}.am-row-actions{grid-column:1 / -1;justify-content:flex-end;}}',
    ].join('')

    return {
      inject: ['slots'],
      apply(ctx) {
        const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
        let translate = (key) => (DICT_ZH[key] !== undefined ? DICT_ZH[key] : key)
        if (locale !== undefined && typeof locale.register === 'function') {
          try {
            const dispose = locale.register(PACKAGE, { zh: DICT_ZH, en: DICT_EN })
            if (typeof dispose === 'function') ctx.effect(() => dispose, 'dsh-archive-manager: client locale')
            if (typeof locale.bind === 'function') translate = locale.bind(PACKAGE)
          } catch (error) {
            translate = (key) => (DICT_ZH[key] !== undefined ? DICT_ZH[key] : key)
          }
        }

        function t(key, vars) {
          const raw = translate(key)
          const text = typeof raw === 'string' ? raw : String(raw === undefined ? key : raw)
          if (vars === null || vars === undefined) return text
          let out = text
          for (const name of Object.keys(vars)) out = out.split('{' + name + '}').join(String(vars[name]))
          return out
        }

        let styleTag = null
        function installStyles() {
          if (styleTag !== null) return
          styleTag = document.createElement('style')
          styleTag.setAttribute('data-dsh-archive-manager', '1')
          styleTag.textContent = CSS
          document.head.append(styleTag)
        }
        ctx.effect(() => () => {
          if (styleTag !== null) styleTag.remove()
          styleTag = null
        }, 'dsh-archive-manager: styles')

        const ENDPOINTS = ['list', 'archive', 'restore', 'delete']
        const DESCRIPTORS = ENDPOINTS.map((method) => ({
          id: PACKAGE + '#' + PACKAGE + '/' + method,
          service: PACKAGE,
          namespace: PACKAGE,
          method: method,
          invocation: { kind: 'direct' },
          parameters: [{
            name: 'args',
            wire: 'args',
            source: 'json',
            codec: {
              mode: 'strict',
              typeSymbol: PACKAGE + '/typert#EndpointArgs',
              create: () => ({
                parse(value) {
                  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
                    throw new TypeError(PACKAGE + ': endpoint args must be a plain object')
                  }
                  return value
                },
              }),
            },
          }],
          result: { mode: 'src-json' },
        }))

        let mounting = null

        async function namespace() {
          const remote = ctx.get('remote')
          if (!remote || typeof remote.$mount !== 'function') throw new Error(t('err_channel'))
          if (mounting === null) {
            mounting = remote.$mount({ package: PACKAGE, descriptors: DESCRIPTORS }).catch((error) => {
              mounting = null
              throw error
            })
          }
          await mounting
          const ns = ctx.get('remote.' + PACKAGE) || remote[PACKAGE]
          if (!ns) throw new Error(t('err_endpoint'))
          return ns
        }

        function unwrap(answer) {
          if (!answer || typeof answer !== 'object' || typeof answer.ok !== 'boolean') return answer
          if (answer.ok === false && answer.error) {
            const failure = answer.error
            const message = typeof failure === 'string' ? failure : String(failure.message || failure.code || 'remote error')
            throw new Error(message)
          }
          return Object.prototype.hasOwnProperty.call(answer, 'value') ? answer.value : answer
        }

        async function call(method, args) {
          const ns = await namespace()
          if (typeof ns[method] !== 'function') throw new Error(t('err_endpoint'))
          return unwrap(await ns[method](args || {}))
        }

        function describe(error) {
          if (error instanceof Error) return error.message
          return String(error)
        }

        async function refresh() {
          if (state.loading) return
          commit({ loading: true })
          try {
            const view = await call('list', {})
            if (view && view.success === false) {
              commit({ loading: false, error: t('err_load', { reason: String(view.error || 'unknown') }) })
              return
            }
            const known = new Set((view && Array.isArray(view.rows) ? view.rows : []).map((row) => row.id))
            commit({
              loading: false,
              view: view,
              error: null,
              selected: state.selected.filter((id) => known.has(id)),
            })
          } catch (error) {
            commit({ loading: false, error: t('err_load', { reason: describe(error) }) })
          }
        }

        async function runMutation(method, ids, keys) {
          if (ids.length === 0) return
          commit({ loading: true })
          try {
            const answer = await call(method, { ids: ids })
            const failed = (answer && Array.isArray(answer.results) ? answer.results : []).filter((row) => row && row.ok === false)
            commit({ loading: false, selected: [], confirming: [], notice: null })
            if (failed.length > 0) {
              notify('error', t(keys.fail, { reason: describe(failed[0].error || 'unknown') }))
            } else {
              const count = typeof answer[keys.countKey] === 'number' ? answer[keys.countKey] : ids.length
              notify('ok', t(keys.ok, keys.okSize === true
                ? { n: count, size: formatBytes(answer && typeof answer.bytes === 'number' ? answer.bytes : 0) }
                : { n: count }))
            }
            await refresh()
          } catch (error) {
            commit({ loading: false })
            notify('error', t(keys.fail, { reason: describe(error) }))
          }
        }

        function archiveIds(ids) {
          return runMutation('archive', ids, { fail: 'err_archive', ok: 'notice_archived', countKey: 'archived' })
        }

        function restoreIds(ids) {
          return runMutation('restore', ids, { fail: 'err_restore', ok: 'notice_restored', countKey: 'restored' })
        }

        function deleteIds(ids) {
          return runMutation('delete', ids, { fail: 'err_delete', ok: 'notice_deleted', countKey: 'deleted', okSize: true })
        }

        function PanelIcon(props) {
          const size = props !== null && props !== undefined && typeof props.size === 'number' ? props.size : 18
          const active = props !== null && props !== undefined && props.active === true
          return h('svg', {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: active ? 2.1 : 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
            h('rect', { key: 'a', x: '3', y: '4', width: '18', height: '5', rx: '1.6' }),
            h('path', { key: 'b', d: 'M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9' }),
            h('path', { key: 'c', d: 'M9.5 13.5h5' }),
            h('path', { key: 'd', d: 'M9.5 17h3' }))
        }

        function ConfirmDialog(props) {
          const ids = props.ids
          const ref = useRef(null)
          useEffect(() => {
            if (ref.current !== null) ref.current.focus()
          }, [])
          return h('div', {
            className: 'am-confirm',
            onClick: (event) => {
              if (event.target === event.currentTarget) commit({ confirming: [] })
            },
          },
            h('div', { className: 'am-confirm-card', role: 'dialog', 'aria-modal': 'true' },
              h('h4', null, t('confirm_title', { n: ids.length })),
              h('p', null, t('confirm_body')),
              h('div', { className: 'am-confirm-actions' },
                h('button', { type: 'button', className: 'am-btn', onClick: () => commit({ confirming: [] }) }, t('cancel')),
                h('button', {
                  type: 'button',
                  className: 'am-btn am-btn-danger',
                  ref: ref,
                  onClick: () => void deleteIds(ids),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') void deleteIds(ids)
                  },
                }, t('confirm_delete')))))
        }

        function SessionManagerPage() {
          const current = useSyncExternalStore(subscribe, snapshot, snapshot)
          useEffect(() => {
            installStyles()
            if (state.view === null) void refresh()
            const timer = setInterval(() => {
              if (document.visibilityState === 'hidden') return
              if (state.confirming.length > 0) return
              void refresh()
            }, 6000)
            const onVisible = () => {
              if (document.visibilityState === 'visible') void refresh()
            }
            document.addEventListener('visibilitychange', onVisible)
            return () => {
              clearInterval(timer)
              document.removeEventListener('visibilitychange', onVisible)
            }
          }, [])

          const view = current.view
          const rows = view !== null && Array.isArray(view.rows) ? view.rows : []
          const workspaces = view !== null && Array.isArray(view.workspaces) ? view.workspaces : []
          const shown = useMemo(
            () => filterRows(rows, current.query, current.filter, current.sort),
            [view, current.query, current.filter, current.sort]
          )
          const groups = useMemo(
            () => groupRows(shown, workspaces, t('no_workspace')),
            [shown, workspaces]
          )
          const selected = current.selected
          const allSelected = shown.length > 0 && shown.every((row) => selected.indexOf(row.id) >= 0)
          const totals = view !== null && view.totals !== undefined
            ? view.totals
            : { count: 0, archived: 0, active: 0, live: 0, missing: 0, bytes: 0 }
          const warnings = view !== null && Array.isArray(view.warnings) ? view.warnings : [];
          const notice = current.notice;
          const missing = totals.missing !== undefined ? totals.missing : 0;

          const body = [];
          if (current.loading && view === null) {
            body.push(h('div', { key: 'loading', className: 'am-empty' }, t('loading')));
          } else if (rows.length === 0) {
            body.push(h('div', { key: 'empty', className: 'am-empty' },
              h('strong', null, t('empty_title')),
              h('span', null, t('empty_hint'))));
          } else if (shown.length === 0) {
            body.push(h('div', { key: 'nomatch', className: 'am-empty' }, t('no_match')));
          }

          for (const group of groups) {
            const collapsed = current.collapsed.indexOf(group.key) >= 0;
            const groupSelected = group.rows.every((row) => selected.indexOf(row.id) >= 0);
            body.push(h('div', { key: 'head:' + group.key, className: 'am-group-head' },
              h('button', {
                type: 'button',
                className: 'am-group-toggle',
                onClick: () => toggleCollapsed(group.key),
                'aria-expanded': collapsed ? 'false' : 'true',
                title: group.path
              },
                h('span', { className: 'am-group-caret' }, collapsed ? '▸' : '▾'),
                h('span', { className: 'am-group-icon' }, '📁'),
                h('span', { className: 'am-group-title' }, group.title),
                h('span', { className: 'am-group-count' }, String(group.rows.length))),
              h('input', {
                type: 'checkbox',
                className: 'am-check',
                checked: groupSelected,
                title: t('group_all'),
                'aria-label': t('group_all') + ' ' + group.title,
                onChange: () => {
                  const ids = group.rows.map((row) => row.id);
                  if (groupSelected) setSelection(state.selected.filter((id) => ids.indexOf(id) < 0));
                  else setSelection(state.selected.concat(ids.filter((id) => state.selected.indexOf(id) < 0)));
                },
              })));
            if (collapsed) continue;
            for (const row of group.rows) {
              const name = row.title !== '' ? row.title : t('unknown_title') + ' · ' + row.id.slice(0, 18);
              const metaParts = [];
              metaParts.push(formatBytes(row.bytes));
              if (row.mtimeMs > 0) metaParts.push(t('updated_at', { time: timeLabel(row.mtimeMs) }));
              const badges = [];
              if (row.archived) badges.push(h('span', { key: 'archived', className: 'am-badge am-badge-archived' }, t('badge_archived')));
              if (row.live) badges.push(h('span', { key: 'live', className: 'am-badge am-badge-live' }, t('badge_live')));
              if (row.missing) badges.push(h('span', { key: 'missing', className: 'am-badge am-badge-missing' }, t('badge_missing')));
              const nameChildren = [h('span', { key: 'name', className: 'am-name-text', title: row.id }, name)].concat(badges);
              const cell = h('div', { className: 'am-cell' },
                h('div', { className: 'am-name' }, nameChildren),
                h('div', { className: 'am-meta', title: row.cwd !== '' ? row.cwd : row.id }, metaParts.join(' · ')));
              const checkbox = h('input', {
                key: 'check',
                type: 'checkbox',
                className: 'am-check',
                checked: selected.indexOf(row.id) >= 0,
                onChange: () => toggleSelection(row.id),
                'aria-label': name,
              });
              const toggleButton = row.archived
                ? h('button', {
                    key: 'restore',
                    type: 'button',
                    className: 'am-btn',
                    disabled: current.loading,
                    onClick: () => void restoreIds([row.id]),
                  }, t('restore'))
                : h('button', {
                    key: 'archive',
                    type: 'button',
                    className: 'am-btn',
                    disabled: current.loading || row.live,
                    onClick: () => void archiveIds([row.id]),
                  }, t('archive'));
              const actions = h('div', { className: 'am-row-actions' },
                toggleButton,
                h('button', {
                  key: 'delete',
                  type: 'button',
                  className: 'am-btn am-btn-danger',
                  disabled: current.loading || row.live,
                  onClick: () => commit({ confirming: [row.id] }),
                }, t('delete')));
              body.push(h('div', { key: row.id, className: 'am-row' }, checkbox, cell, actions));
            }
          }

          const chips = h('div', { className: 'am-chips' },
            h('button', {
              type: 'button',
              className: 'am-chip' + (current.filter === 'all' ? ' am-chip-on' : ''),
              onClick: () => commit({ filter: 'all' }),
            }, t('filter_all') + ' ' + String(totals.count)),
            h('button', {
              type: 'button',
              className: 'am-chip' + (current.filter === 'active' ? ' am-chip-on' : ''),
              onClick: () => commit({ filter: 'active' }),
            }, t('filter_active') + ' ' + String(totals.active)),
            h('button', {
              type: 'button',
              className: 'am-chip' + (current.filter === 'archived' ? ' am-chip-on' : ''),
              onClick: () => commit({ filter: 'archived' }),
            }, t('filter_archived') + ' ' + String(totals.archived)));

          const header = h('header', { className: 'am-head' },
            h('div', { className: 'am-head-text' },
              h('h3', { className: 'am-title' }, t('page_title')),
              h('p', { className: 'am-sub' }, t('page_sub'))),
            h('div', { className: 'am-entry' },
              h('span', { className: 'am-count' }, t('total_line', { n: totals.count, size: formatBytes(totals.bytes) })),
              h('button', {
                type: 'button',
                className: 'am-btn',
                disabled: current.loading,
                onClick: () => void refresh(),
              }, t('refresh'))));

          const toolbar = h('div', { className: 'am-toolbar' },
            chips,
            h('input', {
              className: 'am-input',
              type: 'search',
              value: current.query,
              placeholder: t('search_ph'),
              onChange: (event) => commit({ query: event.target.value }),
            }),
            h('select', {
              className: 'am-select',
              value: current.sort,
              onChange: (event) => commit({ sort: event.target.value }),
              'aria-label': t('sort_label'),
            },
              h('option', { value: 'recent' }, t('sort_recent')),
              h('option', { value: 'created' }, t('sort_created')),
              h('option', { value: 'size' }, t('sort_size')),
              h('option', { value: 'title' }, t('sort_title'))));

          const actionBar = h('div', { className: 'am-actions' },
            h('label', { className: 'am-btn am-entry' },
              h('input', {
                type: 'checkbox',
                className: 'am-check',
                checked: allSelected,
                onChange: () => {
                  if (allSelected) setSelection([]);
                  else setSelection(shown.map((row) => row.id));
                },
              }),
              t('select_all')),
            h('span', { className: 'am-foot-text' }, selected.length === 0 ? t('no_selection') : t('selected_n', { n: selected.length })),
            h('button', {
              type: 'button',
              className: 'am-btn',
              disabled: selected.length === 0 || current.loading,
              onClick: () => setSelection([]),
            }, t('clear')),
            h('button', {
              type: 'button',
              className: 'am-btn',
              disabled: selected.length === 0 || current.loading,
              onClick: () => void archiveIds(state.selected.slice()),
            }, t('archive_selected')),
            h('button', {
              type: 'button',
              className: 'am-btn',
              disabled: selected.length === 0 || current.loading,
              onClick: () => void restoreIds(state.selected.slice()),
            }, t('restore_selected')),
            h('button', {
              type: 'button',
              className: 'am-btn am-btn-danger',
              disabled: selected.length === 0 || current.loading,
              onClick: () => commit({ confirming: state.selected.slice() }),
            }, t('delete_selected')));

          return h('section', { className: 'am-page' },
            header,
            toolbar,
            missing > 0 ? h('div', { className: 'am-warn' }, t('warn_missing', { n: missing })) : null,
            warnings.length > 0 ? h('div', { className: 'am-warn' }, String(warnings[0])) : null,
            current.error !== null ? h('div', { className: 'am-notice am-notice-err' }, current.error) : null,
            actionBar,
            h('div', { className: 'am-list' }, body),
            notice !== null ? h('div', { className: 'am-notice ' + (notice.kind === 'ok' ? 'am-notice-ok' : 'am-notice-err') }, notice.text) : null,
            current.confirming.length > 0 ? h(ConfirmDialog, { ids: current.confirming }) : null);
        }

        function safeInject(slot, build) {
          try {
            const dispose = ctx.slots.inject(slot, build)
            return typeof dispose === 'function' ? dispose : null
          } catch (error) {
            return null
          }
        }

        ctx.effect(() => {
          const disposers = [
            safeInject('sidebar.panellist', () => ctx.slots.register({
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 35,
              priority: -20,
              label: () => t('entry'),
            }, PanelIcon)),
            safeInject('main', () => ctx.slots.register({
              name: 'main',
              key: PANEL_ID,
              priority: -20,
            }, SessionManagerPage)),
          ]
          return () => {
            for (const dispose of disposers) {
              if (typeof dispose === 'function') {
                try {
                  dispose()
                } catch (error) {
                  /* already released */
                }
              }
            }
          }
        }, 'dsh-archive-manager: sidebar panel + main page')
      },
    }
  },
})
