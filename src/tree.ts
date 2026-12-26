import type { TreeItem } from 'orca'
import type {
  AgentKind, Dispatch, HostWorkspace, LiveAgent, LocalWorkspace, Navigation, State, WorkerRow, WorkspaceRow,
} from './types.ts'

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const assistantId = new RegExp('^(?:orca_session_id:)?(' + uuid + ')$', 'i')
const structuredId = new RegExp('^structured-agent-session-(' + uuid + ')$', 'i')

export function sessionId(value: unknown): string | null {
  return typeof value === 'string' ? assistantId.exec(value)?.[1].toLowerCase() ?? null : null
}

export function paneId(pane: string): string | null {
  return structuredId.exec(pane.split(':', 1)[0])?.[1].toLowerCase() ?? null
}

export function agentKind(value: unknown): AgentKind | null {
  return value === 'codex' || value === 'antigravity' ? value : null
}

export function agentState(value: unknown): State {
  switch (value) {
    case 'working': case 'waiting': case 'blocked': case 'done': case 'idle': return value
    default: return 'unknown'
  }
}

export function safeTitle(value: unknown): string | null {
  if (typeof value !== 'string' || /[\r\n\t]/.test(value)) return null
  const title = value.trim()
  if (!title || title.length > 64 || title.split(/\s+/).length > 9) return null
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._·（）()-]*$/u.test(title)) return null
  if (/(?:密码|密钥|令牌|凭据|授权码|password|passwd|credential|bearer|api.?key|token|secret|sk-[a-z0-9]|eyJ[a-z0-9_-]{12})/i.test(title)) return null
  if (/^(?:请|帮我|你是|你在|继续|根据|使用|运行|执行|修复|修改|检查|分析|实现|创建|删除|对比|部署|从|task\b|prompt\b|run\b|fix\b|please\b|you\b|create\b|use\b|implement\b|inspect\b|npm\b|git\b|powershell\b|node\b|cmd\b|ssh\b|curl\b)/i.test(title)) return null
  if (/[a-z0-9_-]{26,}/i.test(title)) return null
  return title
}

export function safeModel(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 100) return null
  // Reject arbitrary text, paths, and secret-shaped tokens from the full worker records.
  const identifier = /^(?:[a-z][a-z0-9-]{0,30}\/)?(?:gpt|codex|claude|gemini|deepseek|qwen|o[134])(?:[.-][a-z0-9]+)+$/i
  return identifier.test(value) && !/(?:token|secret|password|credential|api.?key|[a-z0-9]{25,})/i.test(value)
    ? value : null
}

export function normalizedPath(path: string): string | null {
  const parts = /^([a-z]):[\\/](.*)$/i.exec(path)
  if (!parts || /[\x00-\x1f]/.test(path)) return null
  const segments = parts[2].split(/[\\/]+/).filter(Boolean)
  if (segments.some((part) => part === '.' || part === '..')) return null
  return (parts[1] + ':\\' + segments.join('\\')).toLowerCase()
}

export function matchWorkspace(source: LocalWorkspace, hosts: HostWorkspace[]): string | null {
  // Unknown hosts are only eligible for confirmed local folders with the same absolute identity.
  const path = normalizedPath(source.path)
  const eligible = hosts.filter((host) => host.kind === source.kind && (
    host.host === 'local' || (host.host === null && source.kind === 'folder' && path !== null &&
      normalizedPath(host.path) === path)
  ))
  const exact = eligible.filter((host) => host.id === source.id)
  if (exact.length) return exact.length === 1 ? exact[0].id : null
  if (!path) return null
  const candidates = eligible.filter((host) => normalizedPath(host.path) === path)
  return candidates.length === 1 ? candidates[0].id : null
}

export function dispatchMatch(workspace: string, agent: LiveAgent, rows: Dispatch[]) {
  const id = paneId(agent.pane)
  const confirmed = id !== null && id === agent.session
    ? rows.find((row) => row.workspace === workspace && row.kind === agent.kind && paneId(row.pane) === id)
    : undefined
  return {
    dispatched: Boolean(confirmed),
    ...(confirmed ? { dispatchId: confirmed.id } : {}),
    model: confirmed?.model ?? null,
    ...(confirmed?.model && confirmed.modelSource ? { modelSource: confirmed.modelSource } : {}),
  }
}

export function workerModelDetail(worker: Pick<WorkerRow, 'agent' | 'model' | 'modelSource'>): string {
  if (!worker.model) return worker.agent + ' · 模型未知'
  return worker.modelSource === 'self-reported' ? worker.model + ' · 自报' : worker.model
}

const statusLabels: Record<State, string> = {
  working: '工作中', waiting: '等待', blocked: '阻塞', done: '完成', idle: '空闲', unknown: '未知',
}
export { statusLabels }

export const rank = (state: State) =>
  state === 'blocked' || state === 'waiting' ? 0 : state === 'working' ? 1 : state === 'idle' ? 2 : 3

export const kindLabel = (kind: AgentKind | null) =>
  kind === 'codex' ? 'Codex' : kind === 'antigravity' ? 'Antigravity' : 'Worker'

export function dedupeAgents(agents: LiveAgent[]): LiveAgent[] {
  const unique = new Map<string, LiveAgent>()
  for (const agent of agents) {
    const previous = unique.get(agent.session)
    if (!previous || agent.at > previous.at || (agent.at === previous.at && rank(agent.state) < rank(previous.state))) {
      unique.set(agent.session, agent)
    }
  }
  return [...unique.values()]
}

type Target = { workspace: LocalWorkspace; agent: LiveAgent | null; hostId: string | null }

export function workspaceScope(workspaces: LocalWorkspace[]) {
  const byId = new Map(workspaces.map((row) => [row.id, row]))
  const owner = (row: LocalWorkspace): string | null | undefined => {
    const visited = new Set<string>()
    let entry: LocalWorkspace | undefined = row
    while (entry && !visited.has(entry.id)) {
      if (entry.bot) return entry.id
      visited.add(entry.id)
      if (!entry.parentId) return entry.botLinked ? undefined : null
      entry = byId.get(entry.parentId)
    }
    return undefined
  }
  const focus = workspaces.find((row) => row.current)
  const currentOwner = focus ? owner(focus) : null
  const context = currentOwner ? byId.get(currentOwner)?.title ?? null : null
  const scopeKey = currentOwner === null ? 'independent' : currentOwner
    ? byId.get(currentOwner)?.key ?? null : focus?.key ?? null
  const keys = new Set(workspaces
    .filter((row) => !row.bot && (currentOwner === undefined ? row.id === focus?.id : owner(row) === currentOwner))
    .map((row) => row.key))
  return { context, scopeKey, keys }
}

export function resolveWorkspaceAgent(workspace: LocalWorkspace): AgentKind | null {
  if (workspace.primaryAgent !== undefined) return workspace.primaryAgent
  const kinds = new Set<AgentKind>()
  for (const agent of dedupeAgents(workspace.agents)) {
    if (!agent.kind) return null
    kinds.add(agent.kind)
    if (kinds.size > 1) return null
  }
  return kinds.size === 1 ? [...kinds][0] : null
}

export function snapshotRows(workspaces: LocalWorkspace[], hosts: HostWorkspace[], dispatched: Dispatch[]) {
  const targets = new Map<string, Target>()
  const unique = new Map(workspaces.filter((row) => !row.bot).map((row) => [row.id, row]))
  const groups = [...unique.values()].sort((a, b) =>
    Number(b.current) - Number(a.current) ||
    Number(b.attention || b.agents.some((x) => rank(x.state) === 0)) -
      Number(a.attention || a.agents.some((x) => rank(x.state) === 0)) ||
    Number(b.working || b.agents.some((x) => x.state === 'working')) -
      Number(a.working || a.agents.some((x) => x.state === 'working')) ||
    b.at - a.at || a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id))
  let truncated = groups.length > 160
  let remaining = 300
  const publicGroups: WorkspaceRow[] = groups.slice(0, 160).map((workspace) => {
    const hostId = matchWorkspace(workspace, hosts)
    targets.set(workspace.key, { workspace, agent: null, hostId })
    const agents = dedupeAgents(workspace.agents).sort((a, b) =>
      rank(a.state) - rank(b.state) || b.at - a.at || a.session.localeCompare(b.session))
    if (agents.length > remaining) truncated = true
    const workers = agents.slice(0, remaining).map((agent) => {
      const key = workspace.key + ':' + agent.session
      targets.set(key, { workspace, agent, hostId })
      return {
        key, title: agent.title ?? kindLabel(agent.kind) + ' ' + agent.session.slice(0, 8),
        state: agent.state, agent: kindLabel(agent.kind), canOpen: Boolean(hostId),
        ...dispatchMatch(workspace.id, agent, dispatched),
      }
    })
    remaining -= workers.length
    return {
      key: workspace.key, title: workspace.title, current: workspace.current,
      agent: resolveWorkspaceAgent(workspace), canOpen: Boolean(hostId), workers,
    }
  })
  return { groups: publicGroups, targets, truncated }
}

export type Filters = { query: string; state: State | 'all'; confirmed: boolean; showEmpty: boolean }

export function treeItems(groups: WorkspaceRow[], filters: Filters): TreeItem[] {
  const query = filters.query.trim().toLocaleLowerCase()
  const matches = (...values: (string | null)[]) => values.some((value) => value?.toLocaleLowerCase().includes(query))
  return groups.flatMap((group): TreeItem[] => {
    const groupMatch = matches(group.title)
    const children: TreeItem[] = group.workers.filter((worker) =>
      (groupMatch || matches(worker.title, worker.agent, worker.model,
        worker.modelSource === 'self-reported' ? '自报' : null, statusLabels[worker.state])) &&
      (filters.state === 'all' || filters.state === worker.state) &&
      (!filters.confirmed || worker.dispatched)).map((worker) => ({
      key: worker.key, label: worker.title, icon: 'bot',
      description: statusLabels[worker.state] + ' · ' + workerModelDetail(worker),
    }))
    const showEmpty = filters.showEmpty && group.workers.length === 0 && groupMatch &&
      filters.state === 'all' && !filters.confirmed
    if (!children.length && !showEmpty) return []
    return [{ key: group.key, label: group.title, icon: group.agent ? 'agent' : 'folder',
      description: [group.current ? '当前' : '', children.length + ' 个'].filter(Boolean).join(' · '),
      children }]
  })
}

export class RevisionGate {
  private revision = 0
  invalidate() { return ++this.revision }
  current(value: number) { return value === this.revision }
}

export async function navigate(
  workspaceId: string | null, terminalId: string | null,
  focus: (id: string) => Promise<boolean>, open: (id: string) => Promise<boolean>, worker: boolean,
): Promise<Navigation> {
  if (workspaceId) {
    if (terminalId && await focus(terminalId).catch(() => false)) {
      return { outcome: 'focused', message: '已定位终端。' }
    }
    if (await open(workspaceId).catch(() => false)) {
      return { outcome: 'workspace', message: worker ? '已打开工作区，请手动选择对应会话。' : '已打开工作区。' }
    }
  }
  return { outcome: 'unavailable', message: '无法定位当前行，请刷新后重试。' }
}
