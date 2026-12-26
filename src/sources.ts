import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import type { HostMethods } from 'orca/host'
import type { AgentKind, Dispatch, DispatchCandidate, HostWorkspace, LiveAgent, LocalWorkspace } from './types.ts'
import { agentKind, agentState, normalizedPath, paneId, safeModel, safeTitle, sessionId } from './tree.ts'
import { projectInboxWorkerDone, selectSelfReportedModel } from './self-report.ts'
import type { MinimizedWorkerDone } from './self-report.ts'

const FALLBACK = 'C:\\app\\codeAgentApp\\Orca\\resources\\bin\\orca.exe'
const LOCAL = ['--environment', 'local'] as const
const WORKTREE_LIMIT = 500
const PAGE_LIMIT = 4
const MODEL_TTL = 5 * 60_000
const INBOX_TTL = 30_000
const INBOX_LIMIT = 50
const INBOX_RUNS_PER_ROUND = 4
const MODEL_PROBES_PER_ROUND = 24
const BACKOFF = 30_000

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const text = (value: unknown, limit = 256): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f]/.test(value)
    ? value : null

const time = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
const dispatchId = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{1,99}$/i.test(value)
  ? value : null
const cursorValue = (value: unknown) => typeof value === 'string' &&
  /^[a-z0-9_+/.=][a-z0-9_+/.=-]{0,2047}$/i.test(value) ? value : null

export function projectAgent(raw: unknown, chat = false): LiveAgent | null {
  const a = record(raw)
  const session = sessionId(a.orcaSessionId)
  const pane = text(a.paneKey) ?? ''
  if (!session || (paneId(pane) && paneId(pane) !== session)) return null
  const kind = agentKind(a.agentType) ?? agentKind(a.agent)
  if (!kind) return null
  return {
    session, pane, kind, title: safeTitle(chat ? a.title : a.conversationName),
    state: agentState(a.state), at: Math.max(time(a.updatedAt), time(a.stateStartedAt)),
    chat: (chat && a.kind === 'chat') || paneId(pane) !== null,
  }
}

export function primaryWorkspaceAgent(rawAgents: readonly unknown[], nested: ReadonlySet<string>): AgentKind | null {
  const kinds = new Set<AgentKind>()
  for (const value of rawAgents) {
    const a = record(value)
    const sid = sessionId(a.orcaSessionId)
    if (sid && nested.has(sid)) continue
    const kind = agentKind(a.agentType) ?? agentKind(a.agent)
    if (!kind) return null
    kinds.add(kind)
    if (kinds.size > 1) return null
  }
  return kinds.size === 1 ? [...kinds][0] : null
}

export function projectWorktrees(raw: unknown): { rows: LocalWorkspace[]; truncated: boolean; total: number } {
  const reply = record(raw)
  if (!Array.isArray(reply.worktrees)) throw new Error('worktree_list_invalid')
  const rows = array(reply.worktrees).flatMap((item): LocalWorkspace[] => {
    const w = record(item)
    const id = text(w.worktreeId, 1024)
    const path = text(w.path, 1024)
    const kind = w.workspaceKind === 'git' ? 'worktree' : w.workspaceKind === 'folder-workspace' ? 'folder' : null
    const identity = record(w.identity)
    if (!id || !path || !kind || w.isArchived !== false) return []
    const localFolder = w.hostId === null && kind === 'folder' && identity.executionHostId === 'local' &&
      /^folder:[a-z0-9-]+$/i.test(id) && normalizedPath(path) !== null
    if (w.hostId !== 'local' && !localFolder) return []
    const key = 'w-' + createHash('sha256').update(id).digest('hex').slice(0, 24)
    const parent = record(w.parent)
    const owner = record(w.botOwner)
    const parents = new Set([
      parent.state === 'known' && record(parent.environment).id === 'local' ? text(parent.selector, 1024) : null,
      text(record(w.workspaceLineage).parentWorkspaceKey, 1024),
      text(w.parentWorktreeId, 1024),
    ].filter((value): value is string => value !== null))
    const linked = w.parent != null || parents.size > 0 || Boolean(owner.botId)
    const bot = kind === 'folder' && (w.bot === true || (!linked && text(w.bot) !== null))
    const topLevel = array(w.agents)
    const nested = new Set(topLevel.flatMap((agent) =>
      array(record(agent).children).flatMap((child) => sessionId(record(child).orcaSessionId) ?? [])))
    return [{
      id, key, kind, path, title: safeTitle(w.displayName) ?? '工作区 ' + key.slice(2, 10),
      current: w.isActive === true, attention: w.sidebarStatus === 'permission',
      working: w.sidebarStatus === 'working', bot,
      parentId: parents.size === 1 ? [...parents][0] : undefined,
      botLinked: linked || w.bot === true || text(w.bot) !== null,
      at: time(w.lastActivityAt),
      primaryAgent: bot ? null : primaryWorkspaceAgent(topLevel, nested),
      // A supervised chat can have a coordinator pane and still be listed at the top level.
      agents: bot ? [] : topLevel.flatMap((value) => {
        const agent = projectAgent(value)
        return agent && !nested.has(agent.session) ? [agent] : []
      }),
    }]
  })
  return { rows, truncated: reply.truncated === true, total: time(reply.totalCount) }
}

export function projectHosts(result: HostMethods['workspace.list']['result']): HostWorkspace[] {
  return result.workspaces.flatMap((w) => {
    if ((w.hostId !== 'local' && w.hostId !== null) || !text(w.id, 1024) || !text(w.path, 1024)) return []
    return [{ id: w.id, kind: w.kind, path: w.path, host: w.hostId }]
  })
}

function projectAgentList(raw: unknown, rows: LocalWorkspace[]) {
  const known = new Set(rows.map((row) => row.id))
  const result = new Map<string, LiveAgent | null>()
  for (const entry of array(record(raw).agents)) {
    const a = record(entry)
    const workspace = text(a.worktreeId, 1024)
    const live = projectAgent(a, true)
    if (!workspace || !known.has(workspace) || a.hostId !== 'local' || !live) continue
    const key = workspace + '\0' + live.session
    const previous = result.get(key)
    result.set(key, previous && (previous.kind !== live.kind || previous.pane !== live.pane) ? null : live)
  }
  for (const row of rows) {
    row.agents = row.agents.map((agent) => {
      const other = result.get(row.id + '\0' + agent.session)
      if (!other || other.kind !== agent.kind || (agent.pane && other.pane && agent.pane !== other.pane &&
        !(paneId(agent.pane) !== null && paneId(agent.pane) === paneId(other.pane)))) return agent
      return { ...agent, pane: agent.pane || other.pane, title: agent.title ?? other.title,
        state: agent.state === 'unknown' ? other.state : agent.state, chat: agent.chat || other.chat }
    })
  }
}

export function projectDispatchCandidate(raw: unknown, workspaces: ReadonlySet<string>): DispatchCandidate | null {
  const row = record(raw)
  const p = record(row.projection)
  const provider = record(p.provider)
  const id = dispatchId(row.dispatchId)
  const kind = agentKind(provider.id)
  const workspace = text(record(p.workspace).id, 1024)
  const owner = dispatchId(record(row.resource).ownerDispatchId)
  if (!id || !workspace || !workspaces.has(workspace) || row.handedOnTo || (owner && owner !== id) ||
    record(p.host).id !== 'local' || ['released', 'release_pending', 'release_unknown'].includes(String(row.terminalState))) {
    return null
  }
  return { id, workspace, kind }
}

export type DispatchDetails = {
  dispatch: Dispatch
  runId: string | null
  taskId: string | null
  terminalHandle: string | null
  lineageIds: string[]
  status: string | null
}

type WorkerListMeta = {
  id: string
  workspace: string
  runId: string | null
  taskId: string | null
  status: string | null
  handle: string | null
  isOwner: boolean
}

function projectWorkerListMeta(raw: unknown, workspaces: ReadonlySet<string>): WorkerListMeta | null {
  const row = record(raw)
  const p = record(row.projection)
  const id = dispatchId(row.dispatchId)
  const workspace = text(record(p.workspace).id, 1024)
  if (!id || !workspace || !workspaces.has(workspace) || record(p.host).id !== 'local') return null
  const resource = record(row.resource)
  const owner = dispatchId(resource.ownerDispatchId)
  return {
    id, workspace,
    runId: dispatchId(row.runId),
    taskId: dispatchId(row.taskId),
    status: text(row.dispatchStatus),
    handle: text(row.agentTerminalHandle) ?? text(resource.terminalHandle),
    isOwner: owner === id,
  }
}

export function projectDispatchDetails(raw: unknown, candidate: DispatchCandidate): DispatchDetails | null {
  const response = record(raw)
  const dispatch = record(response.dispatch)
  const worker = record(response.worker)
  const projection = record(response.projection)
  const provider = record(projection.provider)
  const resource = record(response.terminalResource)
  const launch = record(worker.startOptions)
  const effective = record(record(launch.launch).effective)
  const runtime = record(launch.runtime)
  const configured = record(launch.configured)
  const assignee = text(dispatch.assigneePaneKey)
  const declared = [runtime.model, effective.model, configured.model, provider.model]
    .find((value) => value != null && !(typeof value === 'string' && value.trim() === ''))
  const claimedKinds = [effective.agent, launch.agent, configured.agent, provider.id]
    .filter((value) => value != null && value !== '')
  const kind = agentKind(claimedKinds[0])
  if (!assignee || !paneId(assignee) || dispatch.id !== candidate.id ||
    record(dispatch.hostScope).hostId !== 'local' || record(projection.host).id !== 'local' ||
    worker.worktreeId !== candidate.workspace || record(projection.workspace).id !== candidate.workspace ||
    !kind || (candidate.kind && candidate.kind !== kind) || !claimedKinds.every((value) => value === kind) ||
    (dispatch.status !== 'completed' && dispatch.capabilityRevokedAt) || response.handedOnTo ||
    ['released', 'release_pending', 'release_unknown'].includes(String(resource.releaseState)) ||
    !['dispatched', 'completed'].includes(String(dispatch.status))) return null
  const ownerDispatch = dispatchId(resource.ownerDispatchId)
  const lineageIds = new Set<string>([candidate.id])
  if (!ownerDispatch || ownerDispatch === candidate.id) {
    const origin = dispatchId(resource.originDispatchId)
    if (origin) lineageIds.add(origin)
    for (const prior of array(resource.priorOwnerDispatchIds)) {
      const pid = dispatchId(prior)
      if (pid) lineageIds.add(pid)
    }
  }
  return {
    dispatch: { id: candidate.id, workspace: candidate.workspace, kind, pane: assignee, model: safeModel(declared) },
    runId: dispatchId(dispatch.runId) ?? dispatchId(projection.runId),
    taskId: dispatchId(dispatch.taskId) ?? dispatchId(projection.taskId),
    terminalHandle: text(worker.agentTerminalHandle) ?? text(resource.terminalHandle),
    lineageIds: [...lineageIds],
    status: text(dispatch.status),
  }
}

export function projectDispatch(raw: unknown, candidate: DispatchCandidate): Dispatch | null {
  return projectDispatchDetails(raw, candidate)?.dispatch ?? null
}

async function resolveExecutable() {
  const configured = process.env.ORCA_CLI_COMMAND?.trim().replace(/^"([^"]+)"$/, '$1')
  for (const path of [configured, FALLBACK]) {
    if (!path || !win32.isAbsolute(path) || win32.basename(path).toLowerCase() !== 'orca.exe') continue
    try {
      const resolved = await realpath(path)
      if (win32.basename(resolved).toLowerCase() === 'orca.exe' && (await stat(resolved)).isFile()) return resolved
    } catch { /* Fall back to the known local installation. */ }
  }
  throw new Error('local_cli_unavailable')
}

function childEnvironment(): NodeJS.ProcessEnv {
  const allow = new Set(['systemroot', 'windir', 'path', 'pathext', 'temp', 'tmp', 'userprofile',
    'appdata', 'localappdata', 'programdata', 'home', 'orca_user_data_path', 'orca_wsl_hosts_gate_state'])
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allow.has(name.toLowerCase())))
}

type BaseResult = { rows: LocalWorkspace[]; notices: string[] }
type ModelResult = { rows: Dispatch[]; partial: boolean }
type CacheEntry = {
  at: number
  candidate: DispatchCandidate
  status: string | null
  isOwner: boolean
  details: DispatchDetails | null
}
type InboxCacheEntry = { at: number; messages: MinimizedWorkerDone[] }

export class Sources {
  private executable?: Promise<string>
  private controller = new AbortController()
  private base?: Promise<BaseResult>
  private modelWork?: Promise<ModelResult>
  private backoff = new Map<string, number>()
  private models = new Map<string, CacheEntry>()
  private inbox = new Map<string, InboxCacheEntry>()

  dispose() {
    this.controller.abort()
    this.models.clear()
    this.inbox.clear()
  }

  private async call<T>(label: string, args: string[], project: (value: unknown) => T): Promise<T> {
    if (this.controller.signal.aborted || (this.backoff.get(label) ?? 0) > Date.now()) {
      throw new Error('local_cli_waiting')
    }
    try {
      const cli = await (this.executable ??= resolveExecutable())
      const output = await new Promise<string>((resolve, reject) => {
        execFile(cli, [...args, ...LOCAL, '--json'], {
          shell: false, windowsHide: true, timeout: 4_000, maxBuffer: 4 * 1024 * 1024,
          encoding: 'utf8', signal: this.controller.signal, env: childEnvironment(),
        }, (error, stdout) => error ? reject(new Error('local_cli_failed')) : resolve(stdout))
      })
      const envelope = record(JSON.parse(output))
      if (envelope.ok !== true || !envelope.result) throw new Error('local_cli_invalid')
      return project(envelope.result)
    } catch {
      this.backoff.set(label, Date.now() + BACKOFF)
      // An unpublished payload or stderr can contain the full command or transcript.
      throw new Error('local_cli_failed')
    }
  }

  read(): Promise<BaseResult> {
    return this.base ??= this.readBase().finally(() => { this.base = undefined })
  }

  private async readBase(): Promise<BaseResult> {
    const command = ['worktree', 'ps']
    const notices: string[] = []
    let result = await this.call('worktrees', command, projectWorktrees)
    if (result.truncated && result.total > 0) {
      try {
        result = await this.call('worktrees', [...command, '--limit', String(Math.min(result.total, WORKTREE_LIMIT))],
          projectWorktrees)
      } catch { notices.push('工作区补读失败，结果可能不完整。') }
    }
    if (result.truncated) notices.push('工作区清单已截断。')
    if (result.rows.some((row) => row.agents.some((agent) => !agent.title || !agent.pane || agent.state === 'unknown'))) {
      try {
        await this.call('agents', ['agent', 'list'], (raw) => {
          projectAgentList(raw, result.rows)
          if (record(raw).truncated === true) notices.push('会话补充清单已截断。')
        })
      } catch { notices.push('部分会话元数据暂不可用。') }
    }
    return { rows: result.rows, notices }
  }

  enrich(rows: LocalWorkspace[]): Promise<ModelResult> {
    return this.modelWork ??= this.readModels(rows).finally(() => { this.modelWork = undefined })
  }

  private async readModels(rows: LocalWorkspace[]): Promise<ModelResult> {
    const workspaces = new Set(rows.filter((row) => row.agents.some((agent) => paneId(agent.pane) === agent.session))
      .map((row) => row.id))
    if (workspaces.size === 0) return { rows: [], partial: false }
    const candidates = new Map<string, DispatchCandidate>()
    const metaById = new Map<string, WorkerListMeta>()
    let cursor: string | null = null
    let partial = false
    const seen = new Set<string>()
    for (let page = 0; page < PAGE_LIMIT; page++) {
      const args = ['orchestration', 'worker-list', '--full', '--limit', '100']
      if (cursor) args.push('--cursor', cursor)
      const result = await this.call('worker-list', args, (raw) => {
        const list = record(raw)
        const pagination = record(list.page)
        const workers = array(list.workers)
        return {
          items: workers.flatMap((row) => projectDispatchCandidate(row, workspaces) ?? []),
          metas: workers.flatMap((row) => projectWorkerListMeta(row, workspaces) ?? []),
          more: pagination.hasMore === true, cursor: cursorValue(pagination.nextCursor),
        }
      })
      for (const row of result.items) if (!candidates.has(row.id)) candidates.set(row.id, row)
      for (const meta of result.metas) if (!metaById.has(meta.id)) metaById.set(meta.id, meta)
      if (!result.more) break
      if (!result.cursor || seen.has(result.cursor) || page === PAGE_LIMIT - 1) {
        partial = true
        break
      }
      cursor = result.cursor
      seen.add(cursor)
    }
    const orderedCandidates = [...candidates.values()].sort((a, b) =>
      Number(Boolean(metaById.get(b.id)?.isOwner)) - Number(Boolean(metaById.get(a.id)?.isOwner)))
    let probes = 0
    for (const [id, value] of this.models) {
      if (Date.now() - value.at >= MODEL_TTL) this.models.delete(id)
    }
    const keyOf = (workspace: string, session: string, kind: string) => workspace + '\0' + session + '\0' + kind
    const pending = new Set(rows.flatMap((row) => row.agents.flatMap((agent) =>
      agent.kind && paneId(agent.pane) === agent.session ? keyOf(row.id, agent.session, agent.kind) : [])))
    const matched: { details: DispatchDetails; fresh: boolean }[] = []
    for (const candidate of orderedCandidates) {
      if (this.controller.signal.aborted || !pending.size) break
      const meta = metaById.get(candidate.id)
      const status = meta?.status ?? null
      const isOwner = Boolean(meta?.isOwner)
      let entry = this.models.get(candidate.id)
      if (entry && (entry.candidate.workspace !== candidate.workspace || entry.candidate.kind !== candidate.kind ||
        entry.status !== status || entry.isOwner !== isOwner)) entry = undefined
      let fresh = false
      if (!entry) {
        if (probes >= MODEL_PROBES_PER_ROUND) { partial = true; break }
        probes++
        fresh = true
        try {
          const details = await this.call('worker-show', ['orchestration', 'worker-show', '--dispatch', candidate.id, '--full'],
            (raw) => projectDispatchDetails(raw, candidate))
          entry = { at: Date.now(), candidate, status, isOwner, details }
          if (!this.controller.signal.aborted) this.models.set(candidate.id, entry)
        } catch { partial = true; break }
      }
      const details = entry?.details
      const id = details && paneId(details.dispatch.pane)
      if (details && id && pending.delete(keyOf(details.dispatch.workspace, id, details.dispatch.kind))) {
        matched.push({ details, fresh })
      }
    }
    const found = await this.fillSelfReportedModels(matched, metaById)
    return { rows: found.rows, partial: (pending.size > 0 && partial) || found.partial }
  }

  private async fillSelfReportedModels(
    matched: readonly { details: DispatchDetails; fresh: boolean }[],
    metaById: ReadonlyMap<string, WorkerListMeta>,
  ): Promise<ModelResult> {
    const now = Date.now()
    for (const [runId, entry] of this.inbox) {
      if (now - entry.at >= INBOX_TTL) this.inbox.delete(runId)
    }
    const needRuns = new Map<string, boolean>()
    for (const { details, fresh } of matched) {
      if (details.dispatch.model) continue
      const meta = metaById.get(details.dispatch.id)
      const runId = details.runId ?? meta?.runId ?? null
      const handle = details.terminalHandle ?? meta?.handle ?? null
      if (!runId || !handle) continue
      needRuns.set(runId, (needRuns.get(runId) ?? false) || fresh)
    }
    let inboxProbes = 0
    let partial = false
    for (const [runId, forceFresh] of needRuns) {
      if (this.controller.signal.aborted) break
      const cached = this.inbox.get(runId)
      if (cached && !forceFresh && Date.now() - cached.at < INBOX_TTL) continue
      if (inboxProbes >= INBOX_RUNS_PER_ROUND) { partial = true; break }
      inboxProbes++
      try {
        const messages = await this.call('inbox:' + runId,
          ['orchestration', 'inbox', '--terminal', 'run:' + runId, '--full', '--limit', String(INBOX_LIMIT)],
          projectInboxWorkerDone)
        if (!this.controller.signal.aborted) this.inbox.set(runId, { at: Date.now(), messages })
      } catch { partial = true }
    }
    const rows = matched.map(({ details }): Dispatch => {
      if (details.dispatch.model) return details.dispatch
      const meta = metaById.get(details.dispatch.id)
      const runId = details.runId ?? meta?.runId ?? null
      const terminalHandle = details.terminalHandle ?? meta?.handle ?? null
      const session = paneId(details.dispatch.pane)
      const messages = runId ? this.inbox.get(runId)?.messages : undefined
      if (!runId || !terminalHandle || !session || !messages?.length) return details.dispatch
      const lineage = new Map<string, string>()
      const currentTask = details.taskId ?? meta?.taskId ?? null
      if (currentTask) lineage.set(details.dispatch.id, currentTask)
      for (const id of details.lineageIds) {
        if (lineage.has(id)) continue
        const prior = metaById.get(id)
        if (prior?.taskId && prior.runId === runId && prior.workspace === details.dispatch.workspace) {
          lineage.set(id, prior.taskId)
        }
      }
      const reported = lineage.size
        ? selectSelfReportedModel(messages, { runId, terminalHandle, session, kind: details.dispatch.kind, lineage })
        : null
      return reported ? { ...details.dispatch, model: reported, modelSource: 'self-reported' } : details.dispatch
    })
    return { rows, partial }
  }
}

