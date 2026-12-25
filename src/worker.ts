import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import type { HostWorkspace, LocalWorkspace, Snapshot } from './types.ts'
import { Sources, projectHosts } from './sources.ts'
import { RevisionGate, agentKind, matchWorkspace, navigate, safeTitle, sessionId, snapshotRows, workspaceScope } from './tree.ts'
import { snapshotChange } from './snapshot.ts'
import { workerReference } from './reference.ts'
import { writeWindowsClipboard } from './clipboard.ts'
import { ordered } from './order.ts'

const LEASE_MS = 43_000
const POLL_MS = 50_000
const EVENTS = ['workspace.created', 'workspace.removed', 'workspace.changed', 'agent.status.changed'] as const

let stopWorker: (() => void) | undefined

export default function activate(orca: OrcaWorkerApi) {
  const leases = new Map<string, { until: number; all: boolean }>()
  const gate = new RevisionGate()
  let source: Sources | undefined
  let subscriptions: Disposable[] = []
  let expiry: ReturnType<typeof setTimeout> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let pending: Promise<Snapshot> | undefined
  let rerun = false
  let serial = Date.now() * 1024
  let snapshot: Snapshot = { revision: serial, updated: null, phase: 'loading', notices: [],
    context: null, scopeKey: null, all: false, groups: [] }
  let scopedKeys = new Set<string>()
  let targets = snapshotRows([], [], []).targets

  function view(all: boolean, data = snapshot, keys = scopedKeys): Snapshot {
    return { ...data, all, groups: all ? data.groups : data.groups.filter((group) => keys.has(group.key)) }
  }

  function publish(next: Omit<Snapshot, 'revision' | 'all'>, keys: Set<string>) {
    const before = snapshot
    const previousKeys = scopedKeys
    const data: Snapshot = { ...next, revision: serial, all: false }
    if (snapshotChange(view(true), view(true, data, keys)) === 'tree' ||
      snapshotChange(view(false), view(false, data, keys)) === 'tree') {
      serial = Math.max(serial + 1, Date.now() * 1024)
    }
    snapshot = { ...data, revision: serial }
    scopedKeys = keys
    for (const [panel, lease] of leases) {
      if (lease.until <= Date.now()) continue
      const payload = view(lease.all)
      const change = snapshotChange(view(lease.all, before, previousKeys), payload)
      if (change === 'tree') orca.panels.post('workers.snapshot', payload, { panel })
      else if (change === 'read') {
        const { revision, all, updated } = payload
        orca.panels.post('workers.read', { revision, all, updated }, { panel })
      }
    }
  }

  function schedule() {
    gate.invalidate()
    if (debounce) clearTimeout(debounce)
    if (source) debounce = setTimeout(() => { debounce = undefined; void refresh() }, 320)
  }

  function stop() {
    gate.invalidate()
    if (expiry) clearTimeout(expiry)
    if (debounce) clearTimeout(debounce)
    if (poll) clearInterval(poll)
    expiry = undefined
    debounce = undefined
    poll = undefined
    subscriptions.forEach((subscription) => subscription.dispose())
    subscriptions = []
    source?.dispose()
    source = undefined
    pending = undefined
    rerun = false
    targets.clear()
    scopedKeys.clear()
    snapshot = { revision: snapshot.revision, updated: null, phase: 'loading', notices: [],
      context: null, scopeKey: null, all: false, groups: [] }
  }

  function updateLeases() {
    if (expiry) clearTimeout(expiry)
    for (const [id, lease] of leases) if (lease.until <= Date.now()) leases.delete(id)
    if (!leases.size) { stop(); return }
    expiry = setTimeout(updateLeases, Math.max(1, Math.min(...[...leases.values()].map(({ until }) => until)) - Date.now()))
    if (!source) {
      source = new Sources()
      subscriptions = EVENTS.map((event) => orca.events.on(event, schedule))
      poll = setInterval(schedule, POLL_MS)
    }
  }

  async function hosts() {
    return orca.host.call('workspace.list', { includeStatus: true }, { signal: AbortSignal.timeout(3_500) })
  }

  async function fillHostTitles(rows: LocalWorkspace[], workspaces: HostWorkspace[]) {
    const missing = rows.filter((row) => matchWorkspace(row, workspaces) && row.agents.some((agent) => !agent.title))
    let partial = missing.length > 12
    for (let start = 0; start < Math.min(missing.length, 12); start += 3) {
      await Promise.all(missing.slice(start, start + 3).map(async (row) => {
        const workspaceId = matchWorkspace(row, workspaces)
        if (!workspaceId || !source) return
        try {
          const answer = await orca.host.call('agents.list', { workspaceId }, { signal: AbortSignal.timeout(2_000) })
          for (const agent of row.agents) {
            if (agent.title) continue
            const matching = answer.agents.filter((host) =>
              sessionId(host.sessionId) === agent.session && agentKind(host.agent) === agent.kind)
            if (matching.length === 1) agent.title = safeTitle(matching[0].title)
          }
        } catch { partial = true }
      }))
    }
    return partial
  }

  function refresh(): Promise<Snapshot> {
    if (!source) return Promise.resolve(snapshot)
    if (pending) { rerun = true; return pending }
    const activeSource = source
    const revision = gate.invalidate()
    const current = () => source === activeSource && gate.current(revision)
    pending = (async () => {
      const [base, host] = await Promise.allSettled([activeSource.read(), hosts()])
      if (!current()) return snapshot
      if (base.status === 'rejected') {
        targets.clear()
        const previous = snapshot.groups.map((group) => ({
          ...group, canOpen: false, workers: group.workers.map((worker) => ({
            ...worker, canOpen: false, model: null, dispatched: false,
          })),
        }))
        publish({ phase: previous.length ? 'degraded' : 'error', groups: previous,
          updated: snapshot.updated, context: null, scopeKey: null, notices: ['本机 CLI 暂不可用，请稍后刷新。'] }, new Set())
        return snapshot
      }
      const { rows, notices } = base.value
      const workspaces = host.status === 'fulfilled' ? projectHosts(host.value) : []
      if (host.status === 'rejected') notices.push('工作区映射暂不可用，跳转已停用。')
      else if (host.value.truncated || host.value.statusTruncated) notices.push('Orca 工作区映射或状态不完整。')
      const partialTitles = await fillHostTitles(rows, workspaces)
      if (!current()) return snapshot
      if (partialTitles) notices.push('部分会话标题未核实。')
      const rowsOnly = snapshotRows(rows, workspaces, [])
      const scope = workspaceScope(rows)
      if (rowsOnly.truncated) notices.push('树的显示数量已达上限。')
      const updated = Date.now()
      const commit = (rows: typeof rowsOnly, summary: string[]) => {
        targets = rows.targets
        // Use priority order on first display. Later activity and status updates
        // must not move existing rows while the user is reading the tree.
        const previous = new Map(snapshot.groups.map((group) => [group.key, group]))
        const groups = ordered(rows.groups, [...previous.keys()]).map((group) => ({
          ...group, workers: ordered(group.workers, previous.get(group.key)?.workers.map((worker) => worker.key)),
        }))
        publish({ phase: summary.length ? 'degraded' : 'ready', groups,
          context: scope.context, scopeKey: scope.scopeKey, notices: summary, updated }, scope.keys)
      }
      // Only the cold start needs a model-free preview. A normal refresh keeps
      // the last complete snapshot until the new model data has been checked.
      if (snapshot.phase === 'loading') commit(rowsOnly, notices)
      const showAll = [...leases.values()].some((lease) => lease.all)
      try {
        const result = await activeSource.enrich(rows.filter((row) => !row.bot && (showAll || scope.keys.has(row.key))))
        if (current()) commit(snapshotRows(rows, workspaces, result.rows),
          result.partial ? [...notices, '部分派发模型待核实。'] : notices)
      } catch {
        if (current()) commit(rowsOnly, [...notices, '派发模型暂不可用。'])
      }
      return snapshot
    })().finally(() => {
      if (source !== activeSource) return
      pending = undefined
      if (rerun) {
        rerun = false
        if (debounce) clearTimeout(debounce)
        debounce = setTimeout(() => { debounce = undefined; void refresh() }, 320)
      }
    })
    return pending
  }

  const lease = orca.panels.handle('workers.lease', async (input, ctx) => {
    if (ctx.panel.contributionId !== 'workers' || ctx.signal.aborted || typeof input?.visible !== 'boolean') {
      return { ...view(false), groups: [] }
    }
    if (!input.visible) {
      leases.delete(ctx.panel.id)
      updateLeases()
      return view(false)
    }
    const expanded = input.all === true && leases.get(ctx.panel.id)?.all !== true
    leases.set(ctx.panel.id, { until: Date.now() + LEASE_MS, all: input.all === true })
    updateLeases()
    if (input.refresh || expanded || snapshot.phase === 'loading') await refresh()
    return view(leases.get(ctx.panel.id)?.all === true)
  })

  const open = orca.panels.handle('workers.open', async (input, ctx) => {
    const unavailable = { outcome: 'unavailable', message: '无法定位当前行，请刷新后重试。' } as const
    const caller = leases.get(ctx.panel.id)
    if (ctx.panel.contributionId !== 'workers' || !caller || caller.until <= Date.now() || ctx.signal.aborted ||
      typeof input?.key !== 'string' || input.key.length > 65) return unavailable
    const activeSource = source
    const target = targets.get(input.key)
    if (!activeSource || !target?.hostId || (!caller.all && !scopedKeys.has(target.workspace.key))) return unavailable
    const verified = await Promise.all([activeSource.read(), hosts()]).catch(() => null)
    if (!verified || source !== activeSource || ctx.signal.aborted) return unavailable
    const [base, host] = verified
    const workspace = base.rows.find((row) => row.id === target.workspace.id && row.key === target.workspace.key)
    const lease = leases.get(ctx.panel.id)
    if (!workspace || workspace.bot || !lease || lease.until <= Date.now() ||
      (!lease.all && !workspaceScope(base.rows).keys.has(workspace.key))) return unavailable
    const hostId = matchWorkspace(workspace, projectHosts(host))
    if (!hostId || hostId !== target.hostId) return unavailable
    let terminalId: string | null = null
    if (target.agent) {
      const agent = workspace.agents.find((row) => row.session === target.agent?.session && row.kind === target.agent.kind)
      if (!agent) return unavailable
      if (!agent.chat && orca.host.has('terminal.focus')) {
        const agents = await orca.host.call('agents.list', { workspaceId: hostId }, { signal: ctx.signal })
          .catch(() => null)
        const live = agents?.agents.filter((row) => row.terminalId &&
          sessionId(row.sessionId) === agent.session && agentKind(row.agent) === agent.kind) ?? []
        if (live.length === 1) terminalId = live[0].terminalId
      }
    }
    if (ctx.signal.aborted || source !== activeSource) return unavailable
    return navigate(hostId, terminalId,
      async (id) => (await orca.host.call('terminal.focus', { terminalId: id }, { signal: ctx.signal })).focused === true,
      async (id) => (await orca.host.call('workspace.open', { workspaceId: id }, { signal: ctx.signal })).opened === true,
      target.agent !== null)
  })

  const copy = orca.panels.handle('workers.copy', async (input, ctx) => {
    const failed = { copied: false }
    const activeSource = source
    const caller = leases.get(ctx.panel.id)
    if (ctx.panel.contributionId !== 'workers' || !activeSource || !caller || caller.until <= Date.now() ||
      ctx.signal.aborted || typeof input?.key !== 'string' || input.key.length > 65) return failed
    const target = targets.get(input.key)
    if (!target?.agent || (!caller.all && !scopedKeys.has(target.workspace.key))) return failed
    const base = await activeSource.read().catch(() => null)
    const lease = leases.get(ctx.panel.id)
    if (!base || source !== activeSource || !lease || lease.until <= Date.now() || ctx.signal.aborted ||
      (!lease.all && !workspaceScope(base.rows).keys.has(target.workspace.key))) return failed
    const live = base.rows.find((row) => row.id === target.workspace.id && row.key === target.workspace.key && !row.bot)
    if (!live?.agents.some((agent) => agent.session === target.agent?.session && agent.kind === target.agent.kind)) return failed
    const group = view(lease.all).groups.find((row) => row.key === live.key)
    const worker = group?.workers.find((row) => row.key === input.key)
    const text = group && worker ? workerReference(group, worker) : null
    if (!text) return failed
    try {
      await writeWindowsClipboard(text, ctx.signal)
      return { copied: true }
    } catch { return failed }
  })

  stopWorker = () => {
    leases.clear()
    stop()
    lease.dispose()
    open.dispose()
    copy.dispose()
  }
}

export function deactivate() {
  stopWorker?.()
  stopWorker = undefined
}

