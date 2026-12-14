/**
 * dsh-session-inbox — browser (client) half.
 *
 * The problem this solves: a Session finishes while you are elsewhere, the
 * Session row grows the host's completion dot (green), you click the Session
 * to see what happened, the dot clears because the Session is now the main
 * view — and then you get pulled away. The Session no longer looks like
 * anything is owed on it, and you forget it.
 *
 * This plugin keeps its own "unhandled" mark, independent of the host's dot:
 *
 *  - collect: whenever a Session's host completion fact turns on (the same
 *    condition that draws the dot), the Session id is written to this
 *    plugin's own durable set (localStorage) with the time it happened.
 *  - survive opening: the mark is NOT cleared when the Session becomes the
 *    current view. That is the whole point.
 *  - clear: sending more work into that Session (it starts running again),
 *    archiving it, explicitly marking it handled, or the "clear all" action.
 *
 * Surfaces (all additions to slots the shipped packages already allocate):
 *
 *  - sidebar.session.row.trailing  — a small "待" badge after the time label
 *  - sidebar.session.row.hover     — "未处理 · 2 小时前" line in the hover card
 *  - sidebar.workspaces.session.row.action — hover button that marks handled
 *  - contextMenus 'session'        — mark handled / mark pending menu rows
 *  - sidebar.panellist + main      — "会话待办" page listing everything waiting
 *  - shell.overlay                 — floating ball with the waiting list (double-click opens)
 *
 * No host-side state, no network, no session-log writes: the Client already
 * publishes every fact this needs, and the mark belongs to the human's view of
 * the list, not to the Session log.
 */

window.__ModuleLoader__.load({
  id: '@dsh-local/dsh-session-inbox',
  factory: (require) => {
    const VERSION = '0.5.2'
    const React = require('react')
    const { useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'session-inbox'
    const PANEL_ID = 'session-inbox'
    const STORAGE_KEY = 'dsh.session-inbox.v1'
    const TICK_MS = 30000
    const FAB_POSITION_KEY = 'dsh.session-inbox.fab.v2'
    /** Default seat: right edge, above the composer (the input's own height varies). */
    const FAB_DEFAULT_BOTTOM = 160
    const FAB_SIZE = 52
    const FAB_MARGIN = 8
    const FAB_DRAG_THRESHOLD = 4
    const PANEL_MIN_WIDTH = 320

    // ── copy ────────────────────────────────────────────────────────────────
    // Slot entries declare this namespace, so components receive `t`; the
    // inbox page and menu rows use the same dictionary through ctx.locale.bind.
    const zh = {
      'panel.label': '会话待办',
      'panel.labelCount': '会话待办 {n}',
      'panel.badgeAria': '会话待办（{n} 个待处理）',
      'fab.ball': '会话待办（{n}）',
      'fab.ballTitle': '会话待办（{n}）· 可拖动',
      'fab.titleCount': '会话待办（{n}）',
      'fab.empty': '没有待处理的会话',
      'fab.close': '关闭',
      'fab.done': '标记已处理',
      'fab.openHint': '双击打开会话',
      'fab.all': '查看全部',
      'page.title': '会话待办',
      'page.subtitle': '每次回答完成都会记下（包括你正在看的会话）；打开、继续发消息都不清除，归档或标记已处理才移除。',
      'page.count': '{n} 个会话还没处理',
      'page.empty': '没有待处理的会话',
      'page.emptyHint': '会话回答完成时，这里会自动出现一条。',
      'page.clearAll': '全部标记已处理',
      'page.open': '打开',
      'page.done': '已处理',
      'page.untitled': '未命名会话',
      'page.loading': '正在读取会话…',
      'row.badge': '待',
      'row.badgeTitle': '待处理 · {age}',
      'hover.line': '待处理 · {age}',
      'hover.exact': '完成于 {time}',
      'menu.done': '标记为已处理',
      'menu.pending': '标记为待处理',
      'action.done': '标记为已处理',
      'action.pending': '标记为待处理',
      'age.justNow': '刚刚',
      'age.minutes': '{n} 分钟前',
      'age.hours': '{n} 小时前',
      'age.days': '{n} 天前',
      'age.older': '很久以前',
    }
    const en = {
      'panel.label': 'Session inbox',
      'panel.labelCount': 'Session inbox {n}',
      'panel.badgeAria': 'Session inbox ({n} unhandled)',
      'fab.ball': 'Session inbox ({n})',
      'fab.ballTitle': 'Session inbox ({n}) · drag to move',
      'fab.titleCount': 'Session inbox ({n})',
      'fab.empty': 'Nothing waiting',
      'fab.close': 'Close',
      'fab.done': 'Mark as handled',
      'fab.openHint': 'Double-click to open the session',
      'fab.all': 'Show all',
      'page.title': 'Session inbox',
      'page.subtitle': 'Every finished turn is recorded, including the session you are reading. Opening or replying does not clear it; archiving or marking it handled does.',
      'page.count': '{n} sessions still waiting',
      'page.empty': 'Nothing waiting',
      'page.emptyHint': 'A session appears here when its turn finishes.',
      'page.clearAll': 'Mark all handled',
      'page.open': 'Open',
      'page.done': 'Handled',
      'page.untitled': 'Untitled session',
      'page.loading': 'Loading sessions…',
      'row.badge': 'To do',
      'row.badgeTitle': 'Unhandled · {age}',
      'hover.line': 'Unhandled · {age}',
      'hover.exact': 'Finished {time}',
      'menu.done': 'Mark as handled',
      'menu.pending': 'Mark as unhandled',
      'action.done': 'Mark as handled',
      'action.pending': 'Mark as unhandled',
      'age.justNow': 'just now',
      'age.minutes': '{n} min ago',
      'age.hours': '{n} h ago',
      'age.days': '{n} d ago',
      'age.older': 'a long time ago',
    }

    // ── durable set of Session ids waiting for the human ────────────────────
    function readStored() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return {}
        const source = parsed.items !== null && typeof parsed.items === 'object' ? parsed.items : parsed
        const next = {}
        for (const id of Object.keys(source)) {
          const at = source[id]
          if (typeof at === 'number' && Number.isFinite(at) && at > 0) next[id] = at
        }
        return next
      } catch {
        return {}
      }
    }

    function writeStored(items) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, items }))
      } catch {
        /* storage unavailable — the mark stays session-local */
      }
    }

    /**
     * The inbox set as an observable snapshot: `{ items, ids, count }`, where
     * `ids` is oldest-first so the page and the caller share one ordering.
     */
    function createInboxStore() {
      let items = readStored()
      let snapshot = build()
      const listeners = new Set()

      function build() {
        const ids = Object.keys(items).sort((left, right) => {
          const delta = items[left] - items[right]
          return delta === 0 ? (left < right ? -1 : 1) : delta
        })
        return { items, ids, count: ids.length }
      }

      function commit(next, persist) {
        items = next
        snapshot = build()
        if (persist !== false) writeStored(items)
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            console.error('[dsh-session-inbox] listener failed', error)
          }
        }
      }

      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        getSnapshot() {
          return snapshot
        },
        has(id) {
          return items[id] !== undefined
        },
        at(id) {
          return items[id]
        },
        add(id, at) {
          if (id === undefined || id === null || items[id] !== undefined) return false
          commit({ ...items, [id]: typeof at === 'number' ? at : Date.now() })
          return true
        },
        remove(id) {
          if (items[id] === undefined) return false
          const next = { ...items }
          delete next[id]
          commit(next)
          return true
        },
        clear() {
          if (Object.keys(items).length === 0) return false
          commit({})
          return true
        },
        /** Drop ids the caller no longer considers present; persists only on change. */
        prune(keep) {
          const next = {}
          let changed = false
          for (const id of Object.keys(items)) {
            if (keep.has(id)) next[id] = items[id]
            else changed = true
          }
          if (!changed) return false
          commit(next)
          return true
        },
        /** Adopt another tab's write without echoing it back to storage. */
        adopt(raw) {
          commit(raw, false)
        },
      }
    }

    const store = createInboxStore()

    function useInbox() {
      return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    }

    function useNow(intervalMs) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        const timer = setInterval(() => { setNow(Date.now()) }, intervalMs)
        return () => { clearInterval(timer) }
      }, [intervalMs])
      return now
    }

    function ageText(deltaMs, t) {
      const minutes = Math.floor(Math.max(0, deltaMs) / 60000)
      if (minutes < 1) return t('age.justNow')
      if (minutes < 60) return t('age.minutes', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('age.hours', { n: hours })
      const days = Math.floor(hours / 24)
      if (days < 30) return t('age.days', { n: days })
      return t('age.older')
    }

    function clockText(at) {
      try {
        const date = new Date(at)
        const today = new Date()
        const sameDay = date.getFullYear() === today.getFullYear()
          && date.getMonth() === today.getMonth()
          && date.getDate() === today.getDate()
        return sameDay
          ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : date.toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    // ── glyphs (hand-drawn: the shipped primitive package is not importable) ─
    function InboxGlyph({ size }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
      },
        h('path', { d: 'M4.4 13.1 6.5 6.7a2.2 2.2 0 0 1 2.1-1.5h6.8a2.2 2.2 0 0 1 2.1 1.5l2.1 6.4' }),
        h('path', { d: 'M4.4 13.1h4.2l1.1 2.1h4.6l1.1-2.1h4.2v3.4a2.4 2.4 0 0 1-2.4 2.4H6.8a2.4 2.4 0 0 1-2.4-2.4z' }),
      )
    }

    function CheckGlyph({ size }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
      }, h('path', { d: 'm3.4 8.3 2.9 2.9 6.3-6.9' }))
    }

    function PlusGlyph({ size }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        'aria-hidden': true,
        focusable: false,
      },
        h('path', { d: 'M8 3.2v9.6' }),
        h('path', { d: 'M3.2 8h9.6' }),
      )
    }

    // ── slot occupants ──────────────────────────────────────────────────────

    /** Trailing "待" badge after the row's time label; hidden while hovering. */
    function SessionRowBadge({ sessionId, t }) {
      const inbox = useInbox()
      const at = inbox.items[sessionId]
      if (at === undefined) return null
      const label = t('row.badgeTitle', { age: ageText(Date.now() - at, t) })
      return h('span', {
        className: 'dsh-inbox-row-badge',
        role: 'img',
        'aria-label': label,
        title: label,
      }, t('row.badge'))
    }

    /** Hover-card line explaining the badge and when the turn finished. */
    function SessionHoverLine({ sessionId, t }) {
      const inbox = useInbox()
      const at = inbox.items[sessionId]
      const now = useNow(TICK_MS)
      if (at === undefined) return null
      const line = t('hover.line', { age: ageText(now - at, t) })
      const exact = t('hover.exact', { time: clockText(at) })
      return h('div', {
        className: 'dsh-inbox-hover-line',
        'data-dsh-session-inbox-hover': '',
        title: exact,
      },
        h('span', { className: 'dsh-inbox-hover-dot', 'aria-hidden': true }),
        h('span', null, line),
      )
    }

    /** Hover button: mark this Session handled without opening it. */
    function SessionRowHandled({ sessionId, displayTitle, t, markHandled }) {
      const inbox = useInbox()
      if (inbox.items[sessionId] === undefined) return null
      const label = t('action.done')
      return h('button', {
        type: 'button',
        className: 'dsh-inbox-row-action',
        'aria-label': `${label}: ${displayTitle || sessionId}`,
        title: label,
        onClick: (event) => {
          event.preventDefault()
          event.stopPropagation()
          markHandled(sessionId)
        },
      }, h(CheckGlyph, { size: 14 }))
    }

    /** Sidebar launcher icon; a warm dot appears while anything is waiting. */
    function SessionInboxIcon({ size, t }) {
      const inbox = useInbox()
      const waiting = inbox.count > 0
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        'data-dsh-session-inbox-icon': '',
      },
        h('path', { d: 'M4.4 13.1 6.5 6.7a2.2 2.2 0 0 1 2.1-1.5h6.8a2.2 2.2 0 0 1 2.1 1.5l2.1 6.4' }),
        h('path', { d: 'M4.4 13.1h4.2l1.1 2.1h4.6l1.1-2.1h4.2v3.4a2.4 2.4 0 0 1-2.4 2.4H6.8a2.4 2.4 0 0 1-2.4-2.4z' }),
        waiting
          ? h('circle', {
            cx: 19.1,
            cy: 5,
            r: 3.5,
            fill: 'var(--dsw-alias-state-warn-primary, #e09a3c)',
            stroke: 'none',
          })
          : null,
      )
    }

    function workspaceLabelOf(sessions, workspaces) {
      const titleBySession = new Map()
      for (const workspace of workspaces.items) {
        for (const sessionId of workspace.sessionIds) {
          if (!titleBySession.has(sessionId)) titleBySession.set(sessionId, workspace.title)
        }
      }
      return (sessionId, cwd) => {
        const title = titleBySession.get(sessionId)
        if (title !== undefined && title !== '') return title
        if (cwd === undefined || cwd === '') return ''
        const normalised = cwd.replace(/[\\/]+$/, '')
        const cut = Math.max(normalised.lastIndexOf('/'), normalised.lastIndexOf('\\'))
        return cut >= 0 ? normalised.slice(cut + 1) : normalised
      }
    }

    /** The inbox page in the main column. */
    function SessionInboxPage(props) {
      const { t, useSessions, useWorkspaces, onOpen, markHandled, clearAll } = props
      const inbox = useInbox()
      const sessions = useSessions(state => state)
      const workspaces = useWorkspaces(state => state)
      const now = useNow(TICK_MS)
      const labelOf = useMemo(() => workspaceLabelOf(sessions, workspaces), [sessions, workspaces])

      const rows = useMemo(() => {
        const next = []
        for (const id of inbox.ids) {
          const summary = sessions.byId[id]
          if (summary === undefined) continue
          next.push({
            id,
            at: inbox.items[id],
            title: summary.blank || !summary.displayTitle ? t('page.untitled') : summary.displayTitle,
            cwd: summary.cwd,
          })
        }
        return next
      }, [inbox, sessions.byId, t])

      const loading = sessions.phase === 'pending' && rows.length === 0

      return h('div', { className: 'dsh-inbox-page', 'data-dsh-session-inbox-page': '' },
        h('div', { className: 'dsh-inbox-page-scroll' },
          h('div', { className: 'dsh-inbox-page-content' },
            h('div', { className: 'dsh-inbox-heading' },
              h('div', { className: 'dsh-inbox-heading-text' },
                h('h1', { className: 'dsh-inbox-title' }, t('page.title')),
                h('p', { className: 'dsh-inbox-subtitle' },
                  rows.length > 0 ? t('page.count', { n: rows.length }) : t('page.subtitle')),
              ),
              rows.length > 0
                ? h('button', {
                  type: 'button',
                  className: 'dsh-inbox-button',
                  onClick: () => { clearAll() },
                }, t('page.clearAll'))
                : null,
            ),
            loading
              ? h('p', { className: 'dsh-inbox-muted' }, t('page.loading'))
              : rows.length === 0
                ? h('div', { className: 'dsh-inbox-empty' },
                  h('span', { className: 'dsh-inbox-empty-glyph', 'aria-hidden': true },
                    h(InboxGlyph, { size: 40 })),
                  h('p', { className: 'dsh-inbox-empty-title' }, t('page.empty')),
                  h('p', { className: 'dsh-inbox-muted' }, t('page.emptyHint')),
                )
                : h('ul', { className: 'dsh-inbox-list' },
                  rows.map(row => h('li', { key: row.id, className: 'dsh-inbox-row' },
                    h('div', { className: 'dsh-inbox-row-head' },
                      h('div', { className: 'dsh-inbox-row-text' },
                        h('button', {
                          type: 'button',
                          className: 'dsh-inbox-row-title',
                          title: row.title,
                          onClick: () => { onOpen(row.id) },
                        }, row.title),
                        h('span', { className: 'dsh-inbox-row-meta' },
                          [
                            labelOf(row.id, row.cwd),
                            ageText(now - row.at, t),
                          ].filter(part => part !== '').join(' · ')),
                      ),
                      h('div', { className: 'dsh-inbox-row-buttons' },
                        h('button', {
                          type: 'button',
                          className: 'dsh-inbox-button',
                          onClick: () => { markHandled(row.id) },
                        }, t('page.done')),
                        h('button', {
                          type: 'button',
                          className: 'dsh-inbox-button dsh-inbox-button-primary',
                          onClick: () => { onOpen(row.id) },
                        }, t('page.open')),
                      ),
                    ),
                  )),
                ),
          ),
        ),
      )
    }

    /**
     * Expanded list of the floating ball. A single click selects a row (so the
     * highlight survives moving the pointer), a double click opens the real
     * Session, and the row's check button marks it handled in place.
     */
    function InboxFabPanel({ t, rows, selectedId, now, panelStyle, onSelect, onOpen, onHandled, onClose, onOpenPage }) {
      return h('div', { className: 'dsh-inbox-fab-panel', role: 'dialog', style: panelStyle, 'aria-label': t('fab.titleCount', { n: rows.length }) },
        h('div', { className: 'dsh-inbox-fab-head' },
          h('span', { className: 'dsh-inbox-fab-title' }, t('fab.titleCount', { n: rows.length })),
          h('button', {
            type: 'button',
            className: 'dsh-inbox-fab-close',
            title: t('fab.close'),
            'aria-label': t('fab.close'),
            onClick: onClose,
          }, '×')),
        rows.length === 0
          ? h('p', { className: 'dsh-inbox-fab-empty' }, t('fab.empty'))
          : h('ul', { className: 'dsh-inbox-fab-list' },
            rows.map(row => h('li', { key: row.id },
              h('div', {
                className: row.id === selectedId ? 'dsh-inbox-fab-row dsh-inbox-fab-row-selected' : 'dsh-inbox-fab-row',
                role: 'button',
                tabIndex: 0,
                title: t('fab.openHint'),
                onClick: () => onSelect(row.id),
                onDoubleClick: () => onOpen(row.id),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') onOpen(row.id)
                },
              },
                h('span', { className: 'dsh-inbox-fab-row-text' },
                  h('span', { className: 'dsh-inbox-fab-row-title' }, row.title),
                  h('span', { className: 'dsh-inbox-fab-row-meta' }, ageText(now - row.at, t))),
                h('button', {
                  type: 'button',
                  className: 'dsh-inbox-fab-row-done',
                  title: t('fab.done'),
                  'aria-label': `${t('fab.done')}: ${row.title}`,
                  onClick: (event) => {
                    event.stopPropagation()
                    onHandled(row.id)
                  },
                }, h(CheckGlyph, { size: 12 })))))),
        h('div', { className: 'dsh-inbox-fab-foot' },
          h('button', {
            type: 'button',
            className: 'dsh-inbox-fab-link',
            onClick: onOpenPage,
          }, t('fab.all'))),
      )
    }

    // ── draggable floating ball position ────────────────────────────────────
    function readFabPosition() {
      try {
        const raw = localStorage.getItem(FAB_POSITION_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return null
        if (!Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) return null
        return { x: parsed.x, y: parsed.y }
      } catch {
        return null
      }
    }

    function writeFabPosition(position) {
      try {
        if (position === null) localStorage.removeItem(FAB_POSITION_KEY)
        else localStorage.setItem(FAB_POSITION_KEY, JSON.stringify({ x: Math.round(position.x), y: Math.round(position.y) }))
      } catch {
        /* storage unavailable — the ball keeps its in-memory spot */
      }
    }

    /** Viewport in CSS pixels; the defaults only apply outside a browser. */
    function viewportSize() {
      const width = typeof window === 'undefined' || !Number.isFinite(window.innerWidth) ? 1280 : window.innerWidth
      const height = typeof window === 'undefined' || !Number.isFinite(window.innerHeight) ? 800 : window.innerHeight
      return { width, height }
    }

    /** Keep the whole ball inside the viewport after a drag or a resize. */
    function clampFabPosition(position, viewport) {
      const maxX = Math.max(FAB_MARGIN, viewport.width - FAB_SIZE - FAB_MARGIN)
      const maxY = Math.max(FAB_MARGIN, viewport.height - FAB_SIZE - FAB_MARGIN)
      return {
        x: Math.min(Math.max(FAB_MARGIN, position.x), maxX),
        y: Math.min(Math.max(FAB_MARGIN, position.y), maxY),
      }
    }

    /**
     * Small floating ball on the right edge: collapsed to a count, expands to
     * the waiting list. It sits over the Conversation without taking layout
     * space, so it does not add chrome to every view the way a full-width bar
     * would, and it hides itself entirely when nothing is waiting.
     */
    function SessionInboxFab({ t, useSessions, usePanelInfo, openSession, openPage, markHandled }) {
      const inbox = useInbox()
      const sessions = useSessions(state => state)
      const activePanel = usePanelInfo(info => info.activePanelId)
      const now = useNow(TICK_MS)
      const [open, setOpen] = useState(false)
      const [selectedId, setSelectedId] = useState(null)
      // `null` means the default edge seat; a drag pins an explicit position.
      const [position, setPosition] = useState(() => {
        const stored = readFabPosition()
        return stored === null ? null : clampFabPosition(stored, viewportSize())
      })
      const [dragging, setDragging] = useState(false)
      const rootRef = useRef(null)
      const dragRef = useRef(null)
      const draggedRef = useRef(false)

      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const root = rootRef.current
          if (root !== null && root !== undefined && root.contains(event.target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [open])

      // Keep a pinned ball on screen when the window shrinks.
      useEffect(() => {
        if (position === null) return undefined
        const onResize = () => {
          setPosition(current => (current === null ? null : clampFabPosition(current, viewportSize())))
        }
        window.addEventListener('resize', onResize)
        return () => { window.removeEventListener('resize', onResize) }
      }, [position === null])


      const startDrag = (event) => {
        if (event.button !== 0) return
        const rect = event.currentTarget.getBoundingClientRect()
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: rect.left,
          originY: rect.top,
        }
        draggedRef.current = false
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          /* pointer capture is a convenience, not a requirement */
        }
      }

      const moveDrag = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (!draggedRef.current) {
          if (Math.abs(dx) + Math.abs(dy) < FAB_DRAG_THRESHOLD) return
          draggedRef.current = true
          setDragging(true)
          if (open) setOpen(false)
        }
        const next = clampFabPosition({ x: drag.originX + dx, y: drag.originY + dy }, viewportSize())
        drag.last = next
        setPosition(next)
      }

      const endDrag = (event) => {
        const drag = dragRef.current
        if (drag === null) return
        dragRef.current = null
        setDragging(false)
        // One durable write per drag: pointermove must not touch storage.
        if (drag.last !== undefined) writeFabPosition(drag.last)
        try {
          event.currentTarget.releasePointerCapture(drag.pointerId)
        } catch {
          /* already released */
        }
      }

      const toggle = () => {
        // A drag ends with a click event; that one must not also open the list.
        if (draggedRef.current) {
          draggedRef.current = false
          return
        }
        setOpen(!open)
      }

      // The inbox page already lists everything; the ball only earns its place
      // beside another surface, and only while something waits.
      if (inbox.count === 0 || activePanel === PANEL_ID) return null
      const rows = []
      for (const id of inbox.ids) {
        const summary = sessions.byId[id]
        if (summary === undefined) continue
        rows.push({
          id,
          at: inbox.items[id],
          title: summary.blank || !summary.displayTitle ? t('page.untitled') : summary.displayTitle,
        })
      }

      const viewport = viewportSize()
      const anchor = position === null
        ? { x: viewport.width - FAB_SIZE - 16, y: viewport.height - FAB_DEFAULT_BOTTOM - FAB_SIZE }
        : position
      const containerStyle = position === null
        ? { right: '16px', bottom: `${FAB_DEFAULT_BOTTOM}px` }
        : { left: `${position.x}px`, top: `${position.y}px` }
      // Open toward the roomier side and cap the panel to that room, so a ball
      // parked in a corner never pushes the list off screen.
      const spaceAbove = Math.max(0, anchor.y - FAB_MARGIN - 10)
      const spaceBelow = Math.max(0, viewport.height - (anchor.y + FAB_SIZE) - FAB_MARGIN - 10)
      const openDown = spaceBelow >= spaceAbove
      const room = Math.max(200, openDown ? spaceBelow : spaceAbove)
      const fitsRight = anchor.x + PANEL_MIN_WIDTH <= viewport.width - FAB_MARGIN
      const extendRight = anchor.x < viewport.width * 0.5 && fitsRight
      const panelStyle = {
        top: openDown ? 'calc(100% + 10px)' : 'auto',
        bottom: openDown ? 'auto' : 'calc(100% + 10px)',
        left: extendRight ? 0 : 'auto',
        right: extendRight ? 'auto' : 0,
        maxHeight: `${Math.min(room, Math.round(viewport.height * 0.8))}px`,
      }
      const ballClass = [
        'dsh-inbox-fab-ball',
        open ? 'dsh-inbox-fab-ball-open' : '',
        dragging ? 'dsh-inbox-fab-dragging' : '',
      ].filter(Boolean).join(' ')

      return h('div', { className: 'dsh-inbox-fab', ref: rootRef, style: containerStyle },
        open
          ? h(InboxFabPanel, {
            t,
            rows,
            selectedId,
            now,
            panelStyle,
            onSelect: (id) => { setSelectedId(id) },
            onOpen: (id) => {
              setOpen(false)
              openSession(id)
            },
            onHandled: (id) => { markHandled(id) },
            onClose: () => { setOpen(false) },
            onOpenPage: () => {
              setOpen(false)
              openPage()
            },
          })
          : null,
        h('button', {
          type: 'button',
          className: ballClass,
          'aria-expanded': open,
          'aria-label': t('fab.ball', { n: inbox.count }),
          title: t('fab.ballTitle', { n: inbox.count }),
          onPointerDown: startDrag,
          onPointerMove: moveDrag,
          onPointerUp: endDrag,
          onPointerCancel: endDrag,
          onClick: toggle,
        },
          h(InboxGlyph, { size: 20 }),
          h('span', { className: 'dsh-inbox-fab-count' }, inbox.count > 99 ? '99+' : String(inbox.count))))
    }

    // ── styles ──────────────────────────────────────────────────────────────
    const STYLES = `
/* Session-row badge: same box as the pin marker so the timing cell stays put. */
.dsh-inbox-row-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  height: 16px;
  padding: 0 4px;
  margin-inline-start: 2px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 16px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--dsw-alias-state-warn-primary, #b9721f);
  background: var(--dsw-alias-state-warn-tertiary, rgba(224, 154, 60, 0.16));
}

/* Hover-card line between the relative time and the trailing status line. */
.dsh-inbox-hover-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-state-warn-primary, #b9721f);
}

.dsh-inbox-hover-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

/* Row hover button: the row's own strip geometry (20px tall, 14px glyph). */
.dsh-inbox-row-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dsh-inbox-row-action:hover {
  background: var(--dsw-alias-interactive-bg-hover-solid, rgba(0, 0, 0, 0.06));
  color: var(--dsw-alias-state-warn-primary, #b9721f);
}

.dsh-inbox-row-action:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: 1px;
}

/* Inbox page: the Plugins page's centred column and type scale. */
.dsh-inbox-page {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
}

.dsh-inbox-page-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.dsh-inbox-page-content {
  max-width: 960px;
  margin: 0 auto;
  padding: 28px clamp(24px, 4vw, 48px) 48px;
}

.dsh-inbox-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.dsh-inbox-heading-text {
  min-width: 0;
}

.dsh-inbox-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dsh-inbox-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

.dsh-inbox-muted {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-inbox-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 20px 0 0;
  padding: 0;
  list-style: none;
}

.dsh-inbox-row {
  display: flex;
  flex-direction: column;
  border-radius: 8px;
}

.dsh-inbox-row-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px 8px 12px;
  border-radius: 8px;
}

.dsh-inbox-row-head:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
}

.dsh-inbox-row-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 2px;
}

.dsh-inbox-row-title {
  display: block;
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 20px;
  text-align: start;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  cursor: pointer;
}

.dsh-inbox-row-title:hover {
  color: var(--dsw-alias-link, #4d6bfe);
}

.dsh-inbox-row-title:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: 2px;
  border-radius: 4px;
}

.dsh-inbox-row-meta {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dsh-inbox-row-buttons {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.dsh-inbox-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.dsh-inbox-button:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--dsw-alias-label-primary);
}

.dsh-inbox-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: 1px;
}

.dsh-inbox-button-primary {
  border-color: transparent;
  color: var(--dsw-alias-label-on-color, #ffffff);
  background: var(--dsw-alias-button-primary-fill, #4d6bfe);
}

.dsh-inbox-button-primary:hover {
  background: var(--dsw-alias-button-primary-hover, #3f5ae0);
  color: var(--dsw-alias-label-on-color, #ffffff);
}

.dsh-inbox-fab {
  position: fixed;
  z-index: 5;
  pointer-events: auto;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}

.dsh-inbox-fab-ball {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  box-shadow: 0 3px 14px rgba(0, 0, 0, 0.16);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dsh-inbox-fab-ball {
  cursor: grab;
  touch-action: none;
}

.dsh-inbox-fab-dragging {
  cursor: grabbing;
}

.dsh-inbox-fab-ball:hover,
.dsh-inbox-fab-ball-open {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
  color: var(--dsw-alias-label-primary);
}

.dsh-inbox-fab-count {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 9px;
  background: var(--dsw-alias-state-warn-primary, #e09a3c);
  color: #ffffff;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

.dsh-inbox-fab-panel {
  position: absolute;
  display: flex;
  flex-direction: column;
  width: min(320px, calc(100vw - 32px));
  max-height: min(60vh, 480px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: 10px;
  background: var(--dsw-alias-bg-overlay, #ffffff);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.18);
}

.dsh-inbox-fab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 6px;
}

.dsh-inbox-fab-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.dsh-inbox-fab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.dsh-inbox-fab-close:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--dsw-alias-label-primary);
}

.dsh-inbox-fab-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0 6px 6px;
  overflow-y: auto;
  list-style: none;
  scrollbar-gutter: stable;
}

.dsh-inbox-fab-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 8px;
  border-radius: 6px;
  cursor: default;
  user-select: none;
}

.dsh-inbox-fab-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
}

.dsh-inbox-fab-row-selected {
  background: var(--dsw-alias-interactive-bg-hover-solid, rgba(0, 0, 0, 0.07));
}

.dsh-inbox-fab-row:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: -1px;
}

.dsh-inbox-fab-row-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 1px;
}

.dsh-inbox-fab-row-title {
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 17px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dsh-inbox-fab-row-meta {
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  line-height: 14px;
}

.dsh-inbox-fab-row-done {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dsh-inbox-fab-row-done:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.08));
  color: var(--dsw-alias-state-warn-primary, #b9721f);
}

.dsh-inbox-fab-empty {
  margin: 4px 12px 12px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.dsh-inbox-fab-foot {
  display: flex;
  justify-content: flex-end;
  padding: 6px 12px 10px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
}

.dsh-inbox-fab-link {
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-link, #4d6bfe);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.dsh-inbox-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 64px 16px;
  text-align: center;
}

.dsh-inbox-empty-glyph {
  display: inline-flex;
  margin-bottom: 8px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-inbox-empty-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
`

    function installStyles() {
      const element = document.createElement('style')
      element.dataset.plugin = '@dsh-local/dsh-session-inbox'
      element.textContent = STYLES
      document.head.appendChild(element)
      return element
    }

    // ── plugin ──────────────────────────────────────────────────────────────
    // `uiSession.sessionStatus` is a dotted property contributed by the
    // dsh-client-ui-session-status plugin, so it needs its own entry next to
    // the `uiSession` service: DSH 0.3.0 refuses a property access whose exact
    // path is not declared in inject.
    const inject = ['sessions', 'uiSession', 'uiSession.sessionStatus', 'workspaces', 'uiWorkspace', 'layout', 'slots', 'locale', 'contextMenus']

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      // Ids the human marked handled while the host completion dot is still
      // showing (they have not reopened the Session). Without this, the next
      // status publish would immediately re-add the Session.
      const dismissed = new Set()
      // Last observed running state per Session; a true→false edge IS a finished
      // turn, including in the Session you are looking at. The sidebar dot does
      // not exist for that one, so a dot-only trigger misses exactly the case
      // this plugin was asked for ("answered here, I will deal with it later").
      const lastRunning = new Map()

      const statusMap = () => {
        const source = ctx.uiSession === undefined ? undefined : ctx.uiSession.sessionStatus
        if (source === undefined || source === null || typeof source.getSnapshot !== 'function') return null
        return source.getSnapshot()
      }

      const archivedIds = () => {
        const snapshot = ctx.workspaces.list.getSnapshot()
        return new Set(Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds : [])
      }

      /** Record one Session when it is a real, present Session we owe attention. */
      function mark(id, list, archived) {
        if (dismissed.has(id) || archived.has(id)) return false
        const summary = list.byId[id]
        if (summary === undefined || summary.blank || summary.origin === 'subagent') return false
        return store.add(id, Date.now())
      }

      /** Reconcile the durable set with what the host currently reports. */
      function reconcile() {
        const list = ctx.sessions.list.getSnapshot()
        const statuses = statusMap()
        const archived = archivedIds()

        // One running view: the status map is authoritative, the list row is the
        // fallback for Sessions the status map has not observed yet.
        const runningNow = new Map()
        if (statuses !== null) {
          for (const [id, status] of statuses) {
            if (status === undefined || status === null) continue
            runningNow.set(id, status.running === true)
          }
        }
        for (const id of Object.keys(list.byId)) {
          if (runningNow.has(id)) continue
          const summary = list.byId[id]
          if (summary !== undefined) runningNow.set(id, summary.running === true)
        }
        for (const [id, running] of runningNow) {
          const previous = lastRunning.get(id)
          lastRunning.set(id, running)
          // First sight only seeds the edge detector: an idle Session that was
          // already idle when the page loaded is not a new completion.
          if (previous === undefined) continue
          if (previous && !running) {
            mark(id, list, archived)
            continue
          }
          if (!previous && running) {
            // A new turn starts. The item stays (only archiving or marking it
            // handled removes it), but a future completion may mark it again,
            // so the dot suppression from an earlier dismissal ends here.
            dismissed.delete(id)
          }
        }
        if (list.phase === 'ready') {
          for (const id of [...lastRunning.keys()]) {
            if (list.byId[id] === undefined) lastRunning.delete(id)
          }
        }

        // The host completion reminder (a Session finished while you were
        // elsewhere and the sidebar still shows the dot) stays an independent
        // trigger: it survives a client that joined after the turn ended.
        if (statuses !== null) {
          for (const [id, status] of statuses) {
            if (status === undefined || status === null) continue
            if (!status.completionUnread) {
              // The host forgot the dot (the Session was opened, resumed, or
              // closed): a later completion may mark it again.
              dismissed.delete(id)
              continue
            }
            if (dismissed.has(id)) continue
            mark(id, list, archived)
          }
        }

        const keep = new Set()
        for (const id of store.getSnapshot().ids) {
          const summary = list.byId[id]
          if (list.phase === 'ready' && summary === undefined) continue
          if (archived.has(id)) continue
          keep.add(id)
        }
        if (list.phase === 'ready') {
          for (const id of [...dismissed]) {
            if (list.byId[id] === undefined) dismissed.delete(id)
          }
        }
        store.prune(keep)
      }

      function markHandled(id) {
        const statuses = statusMap()
        const status = statuses === null ? undefined : statuses.get(id)
        if (status !== undefined && status !== null && status.completionUnread) dismissed.add(id)
        store.remove(id)
      }

      function markPending(id) {
        dismissed.delete(id)
        store.add(id, Date.now())
      }

      function clearAll() {
        const statuses = statusMap()
        if (statuses !== null) {
          for (const id of store.getSnapshot().ids) {
            const status = statuses.get(id)
            if (status !== undefined && status !== null && status.completionUnread) dismissed.add(id)
          }
        }
        store.clear()
      }

      // A page-level handle makes "is the plugin actually loaded?" answerable
      // from the console, and lets the inbox be inspected without the UI.
      ctx.effect(() => {
        window.__dshSessionInbox = {
          version: VERSION,
          state: () => store.getSnapshot(),
          fabPanel: InboxFabPanel,
          fabPosition: { read: readFabPosition, clamp: clampFabPosition },
          markHandled,
          markPending,
          clearAll,
        }
        console.info(`[dsh-session-inbox] ${VERSION} active`)
        return () => {
          delete window.__dshSessionInbox
        }
      }, 'session-inbox: debug handle')

      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-inbox: dictionaries')
      ctx.effect(() => {
        const element = installStyles()
        return () => { element.remove() }
      }, 'session-inbox: styles')

      // Watch the three sources that decide the set: the list (existence and
      // titles), the host status map (completion dot and running), and the
      // Workspace registry (the archived set).
      ctx.effect(() => {
        const disposers = [ctx.sessions.list.subscribe(() => { reconcile() })]
        const statusSource = ctx.uiSession.sessionStatus
        if (statusSource !== undefined && typeof statusSource.subscribe === 'function') {
          disposers.push(statusSource.subscribe(() => { reconcile() }))
        }
        if (typeof ctx.workspaces.list.subscribe === 'function') {
          disposers.push(ctx.workspaces.list.subscribe(() => { reconcile() }))
        }
        reconcile()
        return () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch (error) {
              console.error('[dsh-session-inbox] unsubscribe failed', error)
            }
          }
        }
      }, 'session-inbox: session watchers')

      // Another tab of the same GUI writes the same key: adopt its set instead
      // of overwriting it on the next local change.
      ctx.effect(() => {
        const onStorage = (event) => {
          if (event.key !== null && event.key !== STORAGE_KEY) return
          store.adopt(readStored())
          reconcile()
        }
        window.addEventListener('storage', onStorage)
        return () => { window.removeEventListener('storage', onStorage) }
      }, 'session-inbox: cross-tab sync')

      // `ctx.slots.inject` owns its own fiber effect: it installs these
      // registrations for each declaration lifetime and removes them on unload.
      ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
        name: 'sidebar.session.row.trailing',
        id: 'session-inbox-badge',
        order: 20,
        locale: NS,
      }, SessionRowBadge))

      ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
        name: 'sidebar.session.row.hover',
        id: 'session-inbox-hover',
        order: 20,
        locale: NS,
      }, SessionHoverLine))

      ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.row.action',
        id: 'session-inbox-handled',
        order: 50,
        locale: NS,
        inject: () => ({ markHandled }),
      }, SessionRowHandled))

      ctx.effect(() => ctx.contextMenus.register({
        id: 'session-inbox.mark',
        target: 'session',
        order: 60,
        observe: () => [store],
        resolve: (target) => {
          const marked = store.has(target.sessionId)
          return [{
            id: 'session-inbox.mark',
            label: marked ? t('menu.done') : t('menu.pending'),
            separatorBefore: true,
            run: () => {
              if (marked) markHandled(target.sessionId)
              else markPending(target.sessionId)
            },
          }]
        },
      }), 'session-inbox: session menu')

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({
          onOpen: (sessionId) => { ctx.uiWorkspace.openSession(sessionId) },
          markHandled,
          clearAll,
          sessions: ctx.sessions,
        }),
      }, SessionInboxPage))

      // The sidebar resolves a panel entry's label from list metadata, so the
      // count can only reach the row by re-registering the entry with a new
      // label. Disposal is synchronous, and the id stays the same, so the row
      // and its panel selection survive the swap.
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'session-inbox-fab',
        order: 20,
        locale: NS,
        inject: () => ({
          openSession: (sessionId) => { ctx.uiWorkspace.openSession(sessionId) },
          openPage: () => {
            try {
              ctx.layout.selectPanel(PANEL_ID)
            } catch (error) {
              console.error('[dsh-session-inbox] open page failed', error)
            }
          },
          markHandled,
        }),
      }, SessionInboxFab))

      ctx.effect(() => {
        let disposeEntry
        let shownCount = -1
        const install = (count) => {
          if (count === shownCount) return
          shownCount = count
          if (disposeEntry !== undefined) {
            try {
              disposeEntry()
            } catch (error) {
              console.error('[dsh-session-inbox] launcher dispose failed', error)
            }
          }
          disposeEntry = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 5,
            locale: NS,
            label: () => (count > 0 ? t('panel.labelCount', { n: count }) : t('panel.label')),
          }, SessionInboxIcon))
        }
        install(store.getSnapshot().count)
        const unsubscribe = store.subscribe(() => { install(store.getSnapshot().count) })
        return () => {
          unsubscribe()
          if (disposeEntry !== undefined) disposeEntry()
        }
      }, 'session-inbox: launcher')
    }

    return { inject, apply }
  },
})
