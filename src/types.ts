export type State = 'working' | 'waiting' | 'blocked' | 'done' | 'idle' | 'unknown'
export type AgentKind = 'codex' | 'antigravity'
export type WorkspaceKind = 'worktree' | 'folder'
export type ModelSource = 'structured' | 'self-reported'

export type LiveAgent = {
  session: string
  pane: string
  kind: AgentKind | null
  title: string | null
  state: State
  at: number
  chat: boolean
}

export type LocalWorkspace = {
  id: string
  key: string
  kind: WorkspaceKind
  path: string
  title: string
  current: boolean
  attention: boolean
  working: boolean
  bot: boolean
  parentId?: string
  botLinked?: boolean
  at: number
  primaryAgent?: AgentKind | null
  agents: LiveAgent[]
}

export type HostWorkspace = {
  id: string
  kind: WorkspaceKind
  path: string
  host: 'local' | null
}

export type DispatchCandidate = {
  id: string
  workspace: string
  kind: AgentKind | null
}

export type Dispatch = {
  id: string
  workspace: string
  kind: AgentKind
  pane: string
  model: string | null
  modelSource?: ModelSource
}

export type WorkerRow = {
  key: string
  title: string
  state: State
  agent: string
  model: string | null
  modelSource?: ModelSource
  dispatched: boolean
  dispatchId?: string
  canOpen: boolean
}

export type WorkspaceRow = {
  key: string
  title: string
  current: boolean
  agent: AgentKind | null
  canOpen: boolean
  workers: WorkerRow[]
}

export type Snapshot = {
  revision: number
  updated: number | null
  phase: 'loading' | 'ready' | 'degraded' | 'error'
  notices: string[]
  context: string | null
  scopeKey: string | null
  all: boolean
  groups: WorkspaceRow[]
}

export type Navigation = { outcome: 'focused' | 'workspace' | 'unavailable'; message: string }

declare module 'orca' {
  interface PluginRequests {
    'workers.lease': { input: { visible: boolean; refresh?: boolean; all?: boolean }; output: Snapshot }
    'workers.open': { input: { key: string }; output: Navigation }
    'workers.copy': { input: { key: string }; output: { copied: boolean } }
  }
  interface PluginPanelEvents {
    'workers.snapshot': Snapshot
    'workers.read': Pick<Snapshot, 'revision' | 'all' | 'updated'>
  }
}
