/**
 * Node smoke test for the browser half, without a browser.
 *
 * Loads client.js through a fake `window.__ModuleLoader__`, materializes the
 * factory with a stub `react`, applies the plugin to a mock Client context,
 * then drives the completion/running/archived inputs and asserts the inbox
 * set plus each slot occupant's output.
 *
 * Run: node test/smoke.mjs
 */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

let registrations = []
let bundleId
let factory
const windowStub = {
  __ModuleLoader__: { load(record) { bundleId = record.id; factory = record.factory } },
  addEventListener() {},
  removeEventListener() {},
}
const storage = new Map()
const localStorageStub = {
  getItem(key) { return storage.has(key) ? storage.get(key) : null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}
const documentStub = {
  head: { appendChild() {} },
  createElement() {
    return { dataset: {}, textContent: '', remove() {} }
  },
}
const consoleStub = { error() {}, warn() {}, log() {}, info() {} }
const timerStub = { setInterval() { return 0 }, clearInterval() {} }

vm.runInNewContext(source, {
  window: windowStub,
  localStorage: localStorageStub,
  document: documentStub,
  console: consoleStub,
  setInterval: timerStub.setInterval,
  clearInterval: timerStub.clearInterval,
  Date,
  Math,
  JSON,
  Map,
  Set,
  Object,
  Array,
  String,
  Number,
  Error,
})

assert(typeof factory === 'function', 'factory registered')
assert(bundleId === '@dsh-local/dsh-session-inbox', 'bundle id')

// ── stub react ──────────────────────────────────────────────────────────────
const React = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
  },
  useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useCallback(callback) { return callback },
  useRef(initial) { return { current: initial ?? null } },
  useMemo(factoryFn) { return factoryFn() },
  useEffect() {},
}

const exportsObject = factory(specifier => {
  if (specifier === 'react') return React
  throw new Error(`unexpected require: ${specifier}`)
})

// ── observables ─────────────────────────────────────────────────────────────
function observable(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot() { return value },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(next) { value = next; for (const listener of [...listeners]) listener() },
  }
}

const sessionsList = observable({ ids: [], byId: {}, phase: 'pending' })
const sessionStatus = observable(new Map())
const workspacesList = observable({
  items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'pending', error: null,
})

const dictionaries = {}
const locale = {
  register(ns, dicts) {
    dictionaries[ns] = { ...(dictionaries[ns] ?? {}), ...(dicts.zh ?? {}) }
    return () => {}
  },
  bind(ns) {
    return (key, params) => {
      const template = dictionaries[ns]?.[key] ?? key
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }
  },
}

const slotEntries = new Map()
const menuContributions = []
const opened = []
const effects = []

const ctx = {
  effect(callback) {
    const dispose = callback()
    effects.push(dispose)
    return () => {}
  },
  locale,
  sessions: { list: sessionsList },
  uiSession: { sessionStatus },
  workspaces: { list: workspacesList },
  uiWorkspace: { openSession(id) { opened.push(id) } },
  slots: {
    inject(name, callback) {
      registrations.push({ name, entries: [] })
      const dispose = callback()
      registrations.at(-1).dispose = dispose
      return () => {}
    },
    register(options, component) {
      const record = registrations.at(-1)
      const entry = { options, component }
      record.entries.push(entry)
      slotEntries.set(`${options.name}#${options.id ?? options.key ?? 'default'}`, entry)
      return () => {}
    },
  },
  contextMenus: {
    register(contribution) {
      menuContributions.push(contribution)
      return () => {}
    },
  },
}

exportsObject.apply(ctx)

const t = locale.bind('session-inbox')
const entry = (name, id) => slotEntries.get(`${name}#${id}`) ?? throwMissing(name, id)
function throwMissing(name, id) { throw new Error(`slot ${name}#${id} not registered`) }
function entryProps(name, id, owner) {
  const found = entry(name, id)
  const injected = typeof found.options.inject === 'function' ? found.options.inject() : {}
  return { ...owner, ...injected, t }
}
function render(component, props) {
  return component(props)
}
function text(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  const children = node.props?.children
  return text(children)
}

function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`)
}

/** Every rendered button-like node, depth-first. */
function buttons(node, found = []) {
  if (node === null || node === undefined || node === false) return found
  if (Array.isArray(node)) {
    for (const child of node) buttons(child, found)
    return found
  }
  if (typeof node !== 'object') return found
  if (node.type === 'button') found.push(node)
  buttons(node.props?.children, found)
  return found
}

function clickButton(node, label) {
  const button = buttons(node).find(candidate => text(candidate).includes(label))
  if (button === undefined) throw new Error(`button not found: ${label}`)
  button.props.onClick()
}

// Shared helpers for this scenario walk.
function storedItems() {
  return JSON.parse(storage.get('dsh.session-inbox.v1') ?? '{"items":{}}').items
}
function setStatus(entries) {
  sessionStatus.set(new Map(entries))
}
function setList(ids, byId, phase = 'ready') {
  sessionsList.set({ ids, byId, phase })
}
function status(running, unread) {
  return { running, pendingInteraction: undefined, completionUnread: unread }
}
const row = (id, title, extra = {}) => ({
  id, displayTitle: title, blank: false, running: false, cwd: `/mnt/data/workcode/${title}`, ...extra,
})

// ── 1. pending list: nothing collected, first sight is not a completion ────
setList([], {}, 'pending')
assert(storedItems().s1 === undefined, 'no data while the list loads')

// ── 2. an idle Session arriving first must not be marked ───────────────────
setList(['s1'], { s1: row('s1', 'CMC') })
setStatus([['s1', status(false, false)]])
assert(storedItems().s1 === undefined, 'first sight of an idle session is not a completion')

// ── 3. the host completion dot still marks (finished while you were away) ──
setStatus([['s1', status(false, true)]])
assert(storedItems().s1 !== undefined, 'completion dot marks the session')
const badge = render(entry('sidebar.session.row.trailing', 'session-inbox-badge').component,
  entryProps('sidebar.session.row.trailing', 'session-inbox-badge', { sessionId: 's1' }))
assert(text(badge) === '待', `badge text, got ${text(badge)}`)
const hoverLine = render(entry('sidebar.session.row.hover', 'session-inbox-hover').component,
  entryProps('sidebar.session.row.hover', 'session-inbox-hover', { sessionId: 's1' }))
assert(text(hoverLine).includes('待处理'), `hover line, got ${text(hoverLine)}`)

// ── 4. opening the Session must NOT clear the mark ────────────────────────
assert(storedItems().s1 !== undefined, 'opening keeps the mark')

// ── 5. launcher label count + page row ────────────────────────────────────
workspacesList.set({
  items: [{ workspaceId: 'w1', path: '/mnt/data/workcode/CMC', title: 'CMC', sessionIds: ['s1'], createdAt: '', updatedAt: '' }],
  archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
})
const icon = render(entry('sidebar.panellist', 'session-inbox').component,
  entryProps('sidebar.panellist', 'session-inbox', { size: 16, active: false }))
assert(JSON.stringify(icon).includes('circle'), 'launcher draws the waiting dot')
assert(entry('sidebar.panellist', 'session-inbox').options.label() === '会话待办 1',
  `launcher label carries the count, got ${entry('sidebar.panellist', 'session-inbox').options.label()}`)
const pageProps = entryProps('main', 'session-inbox', {})
pageProps.useSessions = selector => selector(sessionsList.getSnapshot())
pageProps.useWorkspaces = selector => selector(workspacesList.getSnapshot())
const page = render(entry('main', 'session-inbox').component, pageProps)
assert(text(page).includes('会话待办'), 'page title')
assert(text(page).includes('CMC'), 'page lists the session')

// ── 6. handled from the row button, and the dot must not re-add it ────────
const action = render(entry('sidebar.workspaces.session.row.action', 'session-inbox-handled').component,
  entryProps('sidebar.workspaces.session.row.action', 'session-inbox-handled', { sessionId: 's1', displayTitle: 'CMC' }))
assert(action !== null, 'row action renders while pending')
action.props.onClick({ preventDefault() {}, stopPropagation() {} })
assert(storedItems().s1 === undefined, 'row action marks handled')
setStatus([['s1', status(false, true)]])
assert(storedItems().s1 === undefined, 'dismissed id is not re-added while the dot shows')

// ── 7. THE REPORTED CASE: watched Session completes, no dot at all ────────
setStatus([['s1', status(false, false)]])          // dot cleared by opening
setStatus([['s1', status(true, false)]])           // you send more work
assert(storedItems().s1 === undefined, 'running without a completion leaves no mark')
setStatus([['s1', status(false, false)]])          // the turn ends while you watch
assert(storedItems().s1 !== undefined, 'a watched turn completion is recorded')

// ── 8. replying does NOT clear it: only archive/handled removes ───────────
const markedAt = storedItems().s1
setStatus([['s1', status(true, false)]])
assert(storedItems().s1 !== undefined, 'replying keeps the mark')
setStatus([['s1', status(false, false)]])
assert(storedItems().s1 !== undefined, 'and the next completion keeps it too')
assert(storedItems().s1 === markedAt, 'the original waiting-since time survives')

// ── 9. archiving is what removes it ──────────────────────────────────────
workspacesList.set({ ...workspacesList.getSnapshot(), archivedSessionIds: ['s1'] })
assert(storedItems().s1 === undefined, 'archiving removes the mark')
setStatus([['s1', status(false, true)]])
assert(storedItems().s1 === undefined, 'archived completion stays out')
workspacesList.set({ ...workspacesList.getSnapshot(), archivedSessionIds: [] })
assert(storedItems().s1 !== undefined, 'unarchiving while the dot still shows re-adds it')

// ── 10. a Session already running at load (page refreshed mid-turn) ───────
setList(['s1', 's2'], { s1: row('s1', 'CMC'), s2: row('s2', 'DataSync', { running: true }) })
assert(storedItems().s2 === undefined, 'mid-turn first sight is not a completion')
setStatus([['s1', status(false, false)], ['s2', status(false, false)]])
assert(storedItems().s2 !== undefined, 'that turn completes after the refresh and is recorded')

// ── 11. the session menu toggles the right direction ─────────────────────
assert(menuContributions.length === 1, 'one menu contribution')
const menu = menuContributions[0]
assert(menu.target === 'session', 'session target')
const marked = menu.resolve({ sessionId: 's2', displayTitle: 'DataSync' })
assert(marked[0].label === '标记为已处理', `menu label while marked, got ${marked[0].label}`)
marked[0].run()
assert(storedItems().s2 === undefined, 'menu marks handled')
const unmarked = menu.resolve({ sessionId: 's2', displayTitle: 'DataSync' })
assert(unmarked[0].label === '标记为待处理', `menu label while unmarked, got ${unmarked[0].label}`)
unmarked[0].run()
assert(storedItems().s2 !== undefined, 'menu marks pending')

// ── 12. deleted Sessions are pruned once the list is ready ───────────────
setList([], {})
assert(storedItems().s1 === undefined && storedItems().s2 === undefined, 'vanished sessions pruned')

// ── 13. clear all ────────────────────────────────────────────────────────
setList(['s3'], { s3: row('s3', 'PacsService') })
setStatus([['s3', status(false, true)]])
assert(storedItems().s3 !== undefined, 's3 collected')
const pageProps2 = entryProps('main', 'session-inbox', {})
pageProps2.useSessions = selector => selector(sessionsList.getSnapshot())
pageProps2.useWorkspaces = selector => selector(workspacesList.getSnapshot())
clickButton(render(entry('main', 'session-inbox').component, pageProps2), '全部标记已处理')
assert(storedItems().s3 === undefined, 'clear all empties the set')
assert(entry('sidebar.panellist', 'session-inbox').options.label() === '会话待办',
  `launcher label drops the count when empty, got ${entry('sidebar.panellist', 'session-inbox').options.label()}`)


// ── 15. floating ball: collapsed by default, expands to the list ─────────
setList(['s5'], { s5: row('s5', 'YdCore') })
setStatus([['s5', status(false, true)]])
assert(storedItems().s5 !== undefined, 'fab fixture marked')

const fabEntry = entry('shell.overlay', 'session-inbox-fab')
function fabPropsFor(activePanelId) {
  const props = entryProps('shell.overlay', 'session-inbox-fab', {})
  props.useSessions = selector => selector(sessionsList.getSnapshot())
  props.usePanelInfo = selector => selector({ activePanelId })
  return props
}
const fab = render(fabEntry.component, fabPropsFor(null))
assert(fab !== null, 'fab renders while something waits')
const fabText = text(fab)
assert(fabText.includes('1'), `fab shows the count, got ${fabText}`)
assert(render(fabEntry.component, fabPropsFor('session-inbox')) === null,
  'fab hides while the inbox page is the main panel')

const fabPanel = windowStub.__dshSessionInbox.fabPanel
assert(typeof fabPanel === 'function', 'fab panel helper exported')
const calls = []
const panel = fabPanel({
  t,
  rows: [
    { id: 's5', at: Date.now() - 60000, title: 'YdCore' },
    { id: 's6', at: Date.now() - 3600000, title: 'Fleet' },
  ],
  selectedId: 's5',
  now: Date.now(),
  onSelect: id => calls.push(['select', id]),
  onOpen: id => calls.push(['open', id]),
  onHandled: id => calls.push(['handled', id]),
  onClose: () => calls.push(['close']),
  onOpenPage: () => calls.push(['page']),
})
assert(text(panel).includes('会话待办（2）'), `panel title, got ${text(panel)}`)
assert(text(panel).includes('YdCore') && text(panel).includes('Fleet'), 'panel lists both sessions')

function classList(node) {
  return String(node.props?.className ?? '').split(/\s+/).filter(Boolean)
}
function allNodes(node, found = []) {
  if (node === null || node === undefined || node === false) return found
  if (Array.isArray(node)) { for (const child of node) allNodes(child, found); return found }
  if (typeof node !== 'object') return found
  found.push(node)
  allNodes(node.props?.children, found)
  return found
}
const rowNodes = allNodes(panel).filter(node => classList(node).includes('dsh-inbox-fab-row'))
assert(rowNodes.length === 2, `two fab rows, got ${rowNodes.length}`)
rowNodes[0].props.onClick()
assert(calls.some(([kind, id]) => kind === 'select' && id === 's5'), 'single click selects')
rowNodes[0].props.onDoubleClick()
assert(calls.some(([kind, id]) => kind === 'open' && id === 's5'), 'double click opens the session')
const doneNode = allNodes(panel).find(node => classList(node).includes('dsh-inbox-fab-row-done'))
doneNode.props.onClick({ stopPropagation() {} })
assert(calls.some(([kind]) => kind === 'handled'), 'check button marks handled')
const footNode = allNodes(panel).find(node => classList(node).includes('dsh-inbox-fab-link'))
footNode.props.onClick()
assert(calls.some(([kind]) => kind === 'page'), 'footer opens the inbox page')
const closeNode = allNodes(panel).find(node => classList(node).includes('dsh-inbox-fab-close'))
closeNode.props.onClick()
assert(calls.some(([kind]) => kind === 'close'), 'close button dismisses')

// ── 16. drag position helpers ───────────────────────────────────────────
const fabPosition = windowStub.__dshSessionInbox.fabPosition
assert(fabPosition !== undefined, 'fab position helpers exported')
storage.delete('dsh.session-inbox.fab.v2')
assert(fabPosition.read() === null, 'no stored position means the default seat')
storage.set('dsh.session-inbox.fab.v2', JSON.stringify({ x: 120, y: 240 }))
const storedPos = fabPosition.read()
assert(storedPos !== null && storedPos.x === 120 && storedPos.y === 240, 'stored position is read back')
storage.set('dsh.session-inbox.fab.v2', 'not json')
assert(fabPosition.read() === null, 'corrupt position falls back to the default seat')

const viewport = { width: 1280, height: 800 }
const clampedTopLeft = fabPosition.clamp({ x: -50, y: -50 }, viewport)
assert(clampedTopLeft.x === 8 && clampedTopLeft.y === 8, `top-left clamp, got ${JSON.stringify(clampedTopLeft)}`)
const clampedBottomRight = fabPosition.clamp({ x: 5000, y: 5000 }, viewport)
assert(clampedBottomRight.x === 1280 - 52 - 8 && clampedBottomRight.y === 800 - 52 - 8,
  `bottom-right clamp, got ${JSON.stringify(clampedBottomRight)}`)

const ballNode = allNodes(fab).find(node => classList(node).includes('dsh-inbox-fab-ball'))
assert(ballNode !== undefined, 'fab ball rendered')
for (const handler of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'onClick']) {
  assert(typeof ballNode.props[handler] === 'function', `ball wires ${handler}`)
}

// clean up the fixture so later assertions about emptiness stay meaningful
menu.resolve({ sessionId: 's5', displayTitle: 'YdCore' })[0].run()
setList([], {})

console.log('smoke ok')
