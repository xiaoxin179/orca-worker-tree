import type { JsonValue } from 'orca/host'
import type { Snapshot, State } from './types.ts'
import { statusLabels, treeItems, workerModelDetail } from './tree.ts'
import { emptyPreferences, moved, ordered, readPreferences, reconcile } from './order.ts'
import type { DragTarget } from './order.ts'
import { pointerSort } from './drag.ts'
import { placeChildren, setAttribute, setClass, setHidden, setText } from './reconcile-dom.ts'
import { snapshotChange } from './snapshot.ts'
import { copyReference, workerReference } from './reference.ts'
import { setWorkspaceIcon } from './icons.ts'

type ItemView = { button: HTMLButtonElement; icon?: HTMLSpanElement; title: HTMLSpanElement; prefix: HTMLSpanElement; detail: HTMLSpanElement }
type RowView = { block: HTMLLIElement; item: ItemView }
type GroupView = RowView & { fold: HTMLButtonElement; children: HTMLUListElement; workers: Map<string, RowView> }

const STORE = 'tree-preferences-v1'
export function showWorkingSpinner(state: State) {
  return state === 'working'
}
export function menuPosition(point: number, size: number, edge: number) {
  return Math.min(Math.max(4, point), Math.max(4, edge - size - 4))
}
function node<K extends keyof HTMLElementTagNameMap>(tag: K, content = '', css = '') {
  const element = document.createElement(tag)
  element.textContent = content
  element.className = css
  return element
}

function button(text: string, press: () => void, css = '') {
  const element = node('button', text, css)
  element.type = 'button'
  element.addEventListener('click', press)
  return element
}

function checkbox(text: string, change: (checked: boolean) => void) {
  const label = node('label', '', 'switch')
  const input = node('input')
  input.type = 'checkbox'
  input.addEventListener('change', () => change(input.checked))
  label.append(input, node('span', text))
  return { label, input }
}

function mount() {
  const frame = window.orca
  let prefs = emptyPreferences()
  let snapshot: Snapshot | undefined
  let pendingSnapshot: Snapshot | undefined
  let chosen = ''
  let filter: State | 'all' = 'all'
  let pending = false
  let queued = false
  let queuedRefresh = false
  let closed = false
  let opening = false
  let toastTimer = 0
  let issue = ''
  let storageIssue = ''
  let writes = Promise.resolve()
  let menuTarget: DragTarget | null = null
  let reconciledScroll: number | null = null
  const groupViews = new Map<string, GroupView>()

  const root = node('main')
  const header = node('header')
  const refresh = button('刷新', () => request(true))
  header.append(node('h1', '工作区与 Worker'), refresh)
  const context = node('p', '', 'muted context')
  const search = node('input')
  search.type = 'search'
  search.placeholder = '搜索工作区、会话或模型'
  search.setAttribute('aria-label', search.placeholder)
  search.oninput = render
  const status = node('select')
  status.setAttribute('aria-label', '状态筛选')
  for (const [value, label] of [['all', '全部状态'], ...Object.entries(statusLabels)]) {
    const option = node('option', label)
    option.value = value
    status.append(option)
  }
  status.onchange = () => { filter = status.value as typeof filter; render() }
  const confirmed = checkbox('仅已确认派发', render)
  const all = checkbox('显示全部 Bot 工作区', (checked) => {
    prefs.all = checked; save(); render(); request()
  })
  const empty = checkbox('显示空组', (checked) => { prefs.empty = checked; save(); render() })
  const toggles = node('div', '', 'toggles')
  toggles.append(confirmed.label, all.label, empty.label)
  const badges = node('div', '', 'badges')
  const badgeNodes = ['需处理', '工作中', '完成'].map((label) => {
    const badge = node('span', '', 'badge')
    badges.append(badge)
    return { label, badge }
  })
  const notice = node('div', '', 'notice')
  notice.setAttribute('role', 'status')
  const tree = node('ul', '', 'groups')
  tree.setAttribute('aria-label', '工作区树')
  const emptyRow = node('li', '', 'empty')
  tree.append(emptyRow)
  const footer = node('footer', '', 'muted status-line')
  const stamp = node('span', '', 'stamp')
  const toast = node('span', '', 'toast')
  toast.setAttribute('role', 'status')
  footer.append(stamp, toast)
  const menu = node('div', '', 'menu')
  menu.setAttribute('role', 'menu')
  menu.tabIndex = -1
  menu.hidden = true
  const menuControl = button('', () => { if (menuTarget) openItem(menuTarget) })
  const copyControl = button('添加到聊天', () => { if (menuTarget) void copyItem(menuTarget) })
  menuControl.setAttribute('role', 'menuitem')
  copyControl.setAttribute('role', 'menuitem')
  menu.append(menuControl, copyControl)
  const drag = pointerSort(tree, reorder)
  root.append(header, context, search, status, toggles, badges, notice, tree, footer)

  const style = node('style', STYLES)
  document.head.append(style)
  document.body.append(root, menu)
  const theme = frame.on('theme', ({ colorScheme }) => { document.documentElement.style.colorScheme = colorScheme })
  const subscription = frame.plugin.on('workers.snapshot', accept)
  const heartbeat = frame.plugin.on('workers.read', acceptRead)
  const lifecycle = new AbortController()
  const listeners = { signal: lifecycle.signal }
  window.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target as Node)) closeMenu()
  }, listeners)
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); closeMenu() }
  }, listeners)
  window.addEventListener('scroll', (event) => {
    if (event.target === tree && tree.scrollTop === reconciledScroll) {
      reconciledScroll = null
      return
    }
    closeMenu()
  }, { ...listeners, capture: true })
  window.addEventListener('resize', closeMenu, listeners)

  function save() {
    const value = JSON.parse(JSON.stringify(prefs)) as JsonValue
    writes = writes.catch(() => {}).then(() => frame.storage.set(STORE, value)).then(() => {
      if (!storageIssue) return
      storageIssue = ''
      if (!closed) render()
    }).catch(() => {
      storageIssue = '偏好暂未保存。'
      if (!closed) render()
    })
  }

  function request(force = false) {
    if (closed) return
    if (pending) { queued = true; queuedRefresh ||= force; return }
    pending = true
    refresh.disabled = true
    const mode = prefs.all
    void frame.plugin.request('workers.lease', { visible: true, all: mode, refresh: force })
      .then(accept).catch(() => {
        if (mode === prefs.all && !closed) { issue = '无法读取工作区，请稍后刷新。'; render() }
      }).finally(() => {
        pending = false
        refresh.disabled = false
        if (queued) {
          const forceNext = queuedRefresh
          queued = false
          queuedRefresh = false
          request(forceNext)
        }
      })
  }

  function accept(value: Snapshot) {
    if (closed || value.all !== prefs.all || (snapshot?.all === value.all && value.revision < snapshot.revision)) return
    if (drag.active()) {
      if (!pendingSnapshot || value.all !== pendingSnapshot.all || value.revision >= pendingSnapshot.revision) {
        pendingSnapshot = value
      }
      return
    }
    const unchanged = snapshot && snapshotChange(snapshot, value) !== 'tree' && !issue
    snapshot = value
    updateStamp(value.updated)
    if (!unchanged) {
      issue = ''
      const before = JSON.stringify(prefs)
      reconcile(prefs, value)
      if (JSON.stringify(prefs) !== before) save()
      render()
    }
  }

  function acceptRead(value: Pick<Snapshot, 'revision' | 'all' | 'updated'>) {
    if (closed || value.all !== prefs.all) return
    if (pendingSnapshot?.all === value.all && value.revision >= pendingSnapshot.revision) {
      pendingSnapshot = { ...pendingSnapshot, updated: value.updated }
    } else if (snapshot?.all === value.all && value.revision >= snapshot.revision) {
      snapshot = { ...snapshot, updated: value.updated }
      updateStamp(value.updated)
    }
  }

  function updateStamp(updated: number | null) {
    setText(stamp, updated ? '最近读取 ' + new Date(updated).toLocaleTimeString('zh-CN') : '尚无成功读取记录')
  }

  function scopeKey() { return prefs.all ? 'all' : snapshot?.scopeKey ?? null }

  function groups() {
    if (!snapshot || snapshot.all !== prefs.all) return []
    const scope = scopeKey()
    return ordered(snapshot.groups, scope ? prefs.workspace[scope] : undefined)
      .map((group) => ({ ...group, workers: ordered(group.workers, prefs.worker[group.key]) }))
  }

  function addRow(row: HTMLElement, block: HTMLElement, item: DragTarget) {
    const handle = node('span', '⋮⋮', 'grip')
    handle.title = '拖动排序'
    handle.setAttribute('aria-hidden', 'true')
    row.append(handle)
    drag.register(row, block, item)
    row.onclick = (event) => {
      if (!(event.target as Element)?.closest('button')) select(item.key)
    }
    row.ondblclick = (event) => {
      if (event.button === 0 && !(event.target as Element)?.closest('.fold')) openItem(item)
    }
    row.oncontextmenu = (event) => {
      event.preventDefault()
      if (drag.active()) return
      select(item.key)
      menuTarget = item
      setText(menuControl, item.group ? '打开 Worker' : '打开工作区')
      menuControl.disabled = !canOpen(item)
      setHidden(copyControl, !item.group)
      setHidden(menu, false)
      const bounds = menu.getBoundingClientRect()
      menu.style.left = menuPosition(event.clientX, bounds.width, document.documentElement.clientWidth) + 'px'
      menu.style.top = menuPosition(event.clientY, bounds.height, document.documentElement.clientHeight) + 'px'
      if (menuControl.disabled && item.group) copyControl.focus({ preventScroll: true })
      else if (menuControl.disabled) menu.focus({ preventScroll: true })
      else menuControl.focus({ preventScroll: true })
    }
  }

  function closeMenu() { menuTarget = null; setHidden(menu, true) }

  function reorder(from: DragTarget, to: DragTarget | null, below: boolean) {
    if (to && (!pendingSnapshot ||
      (pendingSnapshot.all === snapshot?.all && pendingSnapshot.scopeKey === snapshot?.scopeKey))) {
      const entries = groups()
      const siblings = from.group ? entries.find((group) => group.key === from.group)?.workers ?? [] : entries
      const result = moved(siblings.map((entry) => entry.key), from, to, below)
      if (result) {
        const scope = scopeKey()
        if (from.group) prefs.worker[from.group] = result
        else if (scope) prefs.workspace[scope] = result
        save()
      }
    }
    const fresh = pendingSnapshot
    pendingSnapshot = undefined
    if (fresh) accept(fresh)
    render()
  }

  function select(key: string) {
    if (chosen === key) return
    const previous = chosen
    chosen = key
    for (const [value, selected] of [[previous, false], [key, true]] as const) {
      const group = groupViews.get(value) ?? groupViews.get(value.split(':', 1)[0])?.workers.get(value)
      if (group) setAttribute(group.item.button, 'aria-pressed', String(selected))
    }
  }

  function render() {
    if (drag.active()) return
    const entries = groups()
    const workers = entries.flatMap((group) => group.workers)
    const items = treeItems(entries, { query: search.value, state: filter, confirmed: confirmed.input.checked,
      showEmpty: prefs.empty })
    const busy = !snapshot || snapshot.all !== prefs.all || snapshot.phase === 'loading'
    setText(context, snapshot?.context ? '当前 Bot：' + snapshot.context : '')
    setHidden(context, !context.textContent)
    if (all.input.checked !== prefs.all) all.input.checked = prefs.all
    if (empty.input.checked !== prefs.empty) empty.input.checked = prefs.empty
    const counts = [
      workers.filter((x) => x.state === 'waiting' || x.state === 'blocked').length,
      workers.filter((x) => x.state === 'working').length,
      workers.filter((x) => x.state === 'done').length,
    ]
    badgeNodes.forEach(({ label, badge }, index) => setText(badge, label + ' ' + counts[index]))
    setText(notice, [issue, storageIssue, ...(snapshot?.notices ?? [])].filter(Boolean).join(' '))
    setHidden(notice, !notice.textContent)
    setClass(notice, 'error', Boolean(issue) || snapshot?.phase === 'error')
    if (snapshot?.all === prefs.all) updateRows(entries, items)
    else for (const row of groupViews.values()) setHidden(row.block, true)
    setHidden(emptyRow, items.length > 0)
    if (!items.length) setText(emptyRow, issue || snapshot?.phase === 'error' ?
      '暂无可用结果' : busy ? '读取工作区…' : '没有匹配的 Worker')
    if (menuTarget && snapshot?.all === prefs.all) {
      const target = groupViews.get(menuTarget.group ?? menuTarget.key)
      if (!target || (menuTarget.group && !target.workers.has(menuTarget.key))) closeMenu()
      else {
        const disabled = !canOpen(menuTarget)
        if (menuControl.disabled !== disabled) menuControl.disabled = disabled
      }
    }
    updateStamp(snapshot?.updated ?? null)
  }

  function itemButton(key: string, withIcon = false): ItemView {
    const control = button('', () => select(key), 'item')
    control.dataset.key = key
    const icon = withIcon ? node('span', '', 'workspace-icon') : undefined
    if (icon) icon.setAttribute('aria-hidden', 'true')
    const title = node('span', '', 'title')
    const description = node('span', '', 'muted description')
    const prefix = node('span')
    const detail = node('span')
    description.append(prefix, detail)
    if (icon) control.append(icon, title, description)
    else control.append(title, description)
    return { button: control, icon, title, prefix, detail }
  }

  function createGroup(key: string): GroupView {
    const block = node('li', '', 'group')
    const row = node('div', '', 'row group-row')
    const children = node('ul', '', 'children')
    const item = itemButton(key, true)
    const fold = button('', () => {
      prefs.collapsed = prefs.collapsed.includes(key) ? prefs.collapsed.filter((entry) => entry !== key) :
        [...prefs.collapsed, key]
      save(); render()
    }, 'fold')
    addRow(row, block, { key, group: null })
    row.append(fold, item.button)
    block.append(row, children)
    return { block, item, fold, children, workers: new Map() }
  }

  function updateItem(view: ItemView, row: { key: string; title: string; canOpen: boolean }, prefix: string, detail: string) {
    setText(view.title, row.title)
    setText(view.prefix, prefix)
    setText(view.detail, detail)
    setAttribute(view.button, 'title', prefix + detail)
    setAttribute(view.button, 'aria-pressed', String(row.key === chosen))
    setAttribute(view.button, 'data-can-open', String(row.canOpen))
  }

  function removeMissing<T extends RowView>(views: Map<string, T>, keys: ReadonlySet<string>) {
    for (const [key, view] of views) {
      if (keys.has(key)) continue
      view.block.remove()
      views.delete(key)
    }
  }

  function updateRows(entries: Snapshot['groups'], items: ReturnType<typeof treeItems>) {
    const scroll = tree.scrollTop
    const focus = document.activeElement
    const visible = new Map(items.map((item) => [item.key, new Set(item.children?.map((row) => row.key))]))
    removeMissing(groupViews, new Set(entries.map((row) => row.key)))
    const blocks = entries.map((group) => {
      let gb = groupViews.get(group.key)
      if (!gb) { gb = createGroup(group.key); groupViews.set(group.key, gb) }
      const allowed = visible.get(group.key)
      const expanded = !prefs.collapsed.includes(group.key)
      const count = allowed?.size ?? 0
      setHidden(gb.block, !allowed)
      setHidden(gb.fold, count === 0)
      setText(gb.fold, expanded ? '▾' : '▸')
      setAttribute(gb.fold, 'aria-expanded', String(expanded))
      setAttribute(gb.fold, 'aria-label', (expanded ? '折叠 ' : '展开 ') + group.title)
      setHidden(gb.children, !expanded || count === 0)
      if (gb.item.icon) setWorkspaceIcon(gb.item.icon, group.agent)
      updateItem(gb.item, group, group.current ? '当前 · ' : '', count + ' 个')
      removeMissing(gb.workers, new Set(group.workers.map((row) => row.key)))
      const children = group.workers.map((worker) => {
        let wb = gb.workers.get(worker.key)
        if (!wb) {
          const block = node('li', '', 'row worker-row')
          addRow(block, block, { key: worker.key, group: group.key })
          const item = itemButton(worker.key)
          const spinner = node('span', '', 'worker-spinner')
          spinner.setAttribute('aria-hidden', 'true')
          block.append(item.button, spinner)
          wb = { block, item }
          gb.workers.set(worker.key, wb)
        }
        setHidden(wb.block, !allowed?.has(worker.key))
        setAttribute(wb.block, 'data-state', worker.state)
        setAttribute(wb.block, 'data-dispatched', String(worker.dispatched))
        setAttribute(wb.block, 'data-model-source', worker.modelSource ?? (worker.model ? 'structured' : 'none'))
        updateItem(wb.item, worker, statusLabels[worker.state] + ' · ', workerModelDetail(worker))
        return wb.block
      })
      placeChildren(gb.children, children)
      return gb.block
    })
    placeChildren(tree, blocks, emptyRow)
    if (focus instanceof HTMLElement && tree.contains(focus) && !focus.closest('[hidden]') &&
      document.activeElement !== focus) focus.focus({ preventScroll: true })
    if (tree.scrollTop !== scroll) {
      tree.scrollTop = scroll
      reconciledScroll = tree.scrollTop
    }
  }

  function canOpen(item: DragTarget) {
    const group = groups().find((row) => row.key === (item.group ?? item.key))
    return !opening && !issue && Boolean(item.group ?
      group?.workers.find((worker) => worker.key === item.key)?.canOpen : group?.canOpen)
  }

  function showToast(message: string) {
    if (closed) return
    toast.textContent = message
    toast.title = message
    clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => { toast.textContent = ''; toast.title = '' }, 4500)
  }

  function openItem(item: DragTarget) {
    closeMenu()
    if (!canOpen(item)) return
    opening = true
    void frame.plugin.request('workers.open', { key: item.key })
      .then((result) => showToast(result.message))
      .catch(() => showToast('跳转未完成，请刷新后重试。'))
      .finally(() => { opening = false })
  }

  async function copyItem(item: DragTarget) {
    closeMenu()
    const group = groups().find((row) => row.key === item.group)
    const worker = group?.workers.find((row) => row.key === item.key)
    const text = group && worker ? workerReference(group, worker) : null
    const copied = text && await copyReference(text,
      (reference) => navigator.clipboard.writeText(reference),
      () => frame.plugin.request('workers.copy', { key: item.key }))
    showToast(copied && worker ? '已复制「' + worker.title + '」，按 Ctrl+V 贴入聊天' : '复制失败，请刷新后重试。')
  }

  const timer = window.setInterval(() => request(), 18_000)
  window.addEventListener('pagehide', () => {
    closed = true
    clearInterval(timer)
    clearTimeout(toastTimer)
    lifecycle.abort()
    drag.dispose()
    theme.dispose()
    subscription.dispose()
    heartbeat.dispose()
    void frame.plugin.request('workers.lease', { visible: false }).catch(() => {})
  }, { once: true })
  render()
  void frame.storage.get(STORE).then((value) => { if (!closed) prefs = readPreferences(value) })
    .catch(() => { storageIssue = '暂时无法读取保存的偏好。' })
    .finally(() => { if (!closed) { render(); request(true) } })
}

const STYLES = [
  '*,*::before,*::after{box-sizing:border-box}',
  'html,body{margin:0;background:var(--orca-background);color:var(--orca-foreground);font:13px/1.4 var(--orca-font-sans,system-ui)}',
  'main{height:100dvh;padding:10px;display:flex;flex-direction:column;gap:8px;overflow:hidden}main>*{flex-shrink:0}',
  'header{display:flex;gap:6px;align-items:center;justify-content:space-between}',
  'h1,h2,p{margin:0;overflow-wrap:anywhere}h1{font-size:14px;font-weight:650}h2{font-size:13px}',
  'button,input,select{font:inherit;border:1px solid var(--orca-border);border-radius:var(--orca-radius,5px);background:var(--orca-card);color:inherit;padding:4px 7px;min-width:0}',
  'button{cursor:pointer}button:disabled{opacity:.6;cursor:default}',
  'button:hover:not(:disabled),.item[aria-pressed="true"]{background:var(--orca-accent);color:var(--orca-accent-foreground)}',
  ':focus-visible{outline:2px solid var(--orca-ring);outline-offset:1px}',
  '.muted{color:var(--orca-muted-foreground);font-size:12px}.context{margin-top:-4px}',
  '.toggles,.badges{display:flex;flex-wrap:wrap;gap:4px 8px}.switch{display:flex;align-items:center;gap:3px}.switch input{margin:0;accent-color:var(--orca-primary)}',
  '.badge{padding:2px 6px;border-radius:9px;background:var(--orca-secondary);color:var(--orca-secondary-foreground);font-size:11px}',
  '.notice{padding:7px;border:1px solid var(--orca-border);border-radius:var(--orca-radius,5px);background:var(--orca-card);overflow-wrap:anywhere}',
  '.notice.error{border-color:var(--orca-destructive)}',
  'ul{padding:0;margin:0;list-style:none;min-width:0}.children{margin-left:46px;border-left:1px solid var(--orca-border);padding-left:6px}',
  '.groups,.children{position:relative}.groups{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;overscroll-behavior:contain}',
  '.row{position:relative;display:flex;align-items:center;gap:2px;min-width:0}',
  '.worker-row{border-radius:var(--orca-radius,5px);padding-left:2px}',
  '.worker-row:not(.dragging):hover,.worker-row:not(.dragging):has(>.item[aria-pressed="true"]){background:var(--orca-accent);color:var(--orca-accent-foreground)}',
  '.worker-row:not(.dragging):hover .grip,.worker-row:not(.dragging):has(>.item[aria-pressed="true"]) .grip{color:currentColor;opacity:1}',
  '.worker-row:not(.dragging):hover .item,.worker-row:not(.dragging):has(>.item[aria-pressed="true"]) .item{background:transparent}',
  '.worker-spinner{flex:0 0 auto;width:12px;height:12px;margin:0 5px 0 2px;border-radius:50%;border:1.5px solid var(--orca-border);border-top-color:var(--orca-primary,var(--orca-foreground));visibility:hidden;opacity:0;pointer-events:none}',
  '.worker-row[data-state="working"] .worker-spinner{visibility:visible;opacity:.9;animation:orca-spin .85s linear infinite}',
  '.worker-row:not(.dragging):hover .worker-spinner,.worker-row:not(.dragging):has(>.item[aria-pressed="true"]) .worker-spinner{border-top-color:currentColor}',
  '@keyframes orca-spin{to{transform:rotate(360deg)}}',
  '@media (prefers-reduced-motion:reduce){.worker-row[data-state="working"] .worker-spinner{animation:none}}',
  '.group[hidden],.worker-row[hidden],.fold[hidden],.children[hidden]{display:none}',
  '.item{display:grid;flex:1;gap:1px;border:0;background:transparent;text-align:left;padding:4px 5px;min-width:0}',
  '.group-row .item{grid-template-columns:16px minmax(0,1fr);column-gap:6px;align-items:center}',
  '.workspace-icon{grid-column:1;grid-row:1/span 2;width:16px;height:16px;display:inline-flex;align-items:center;justify-content:center;color:var(--orca-foreground)}',
  '.workspace-icon[data-agent="neutral"]{color:var(--orca-muted-foreground)}',
  '.workspace-icon svg{display:block;width:14px;height:14px}',
  '.group-row .title,.group-row .description{grid-column:2}',
  '.title,.description{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.group-row .title{font-weight:600}',
  '.item[aria-pressed="true"] .workspace-icon,button:hover:not(:disabled) .workspace-icon{color:currentColor}',
  '.fold{border:0;background:transparent;padding:1px 3px}.grip{color:var(--orca-muted-foreground);cursor:grab;padding:2px;user-select:none}.worker-row .grip{font-size:11px;opacity:.75}',
  '.sorting{cursor:grabbing;user-select:none;overflow-anchor:none}.drag-peer{transition:transform 160ms cubic-bezier(0.2, 0, 0, 1)}',
  '.dragging{position:relative;z-index:2;transition:none;background:var(--orca-card);border-radius:var(--orca-radius,5px);box-shadow:0 2px 9px #0003;pointer-events:none}',
  '.dragging.settling{transition:transform 160ms cubic-bezier(0.2, 0, 0, 1)}.drop-denied{opacity:.65}',
  '.drag-slot{position:absolute;left:0;right:0;z-index:1;border:1px dashed var(--orca-primary);border-radius:var(--orca-radius,5px);background:var(--orca-muted);opacity:.55;pointer-events:none;transition:top 160ms cubic-bezier(0.2, 0, 0, 1)}.children .drag-slot{left:6px}',
  '.status-line{display:flex;gap:7px;min-width:0;align-items:center;white-space:nowrap}.toast{min-width:0;overflow:hidden;text-overflow:ellipsis}',
  '.menu{position:fixed;z-index:10;padding:3px;max-width:calc(100vw - 8px);border:1px solid var(--orca-border);border-radius:var(--orca-radius,5px);color:var(--orca-popover-foreground);background:var(--orca-popover);box-shadow:0 3px 12px #0003}',
  '.menu button{display:block;width:100%;text-align:left;border:0;background:transparent}.empty{padding:8px;color:var(--orca-muted-foreground)}',
  '.menu button[hidden]{display:none}',
].join('\n')

if (typeof document !== 'undefined' && typeof window.orca !== 'undefined') mount()

