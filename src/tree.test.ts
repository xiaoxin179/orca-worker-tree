import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import * as workerModule from './worker.ts'
import { Sources, primaryWorkspaceAgent, projectAgent, projectDispatch, projectDispatchCandidate, projectDispatchDetails, projectWorktrees } from './sources.ts'
import { dispatchMatch, matchWorkspace, navigate, resolveWorkspaceAgent, RevisionGate, snapshotRows, treeItems, workerModelDetail, workspaceScope } from './tree.ts'
import { setWorkspaceIcon, workspaceIconSpec } from './icons.ts'
import { parseSelfReportedModel, projectInboxWorkerDone, safeReportedModel, selectSelfReportedModel } from './self-report.ts'
import { moved, orderedKeys, readPreferences, reconcile } from './order.ts'
import { preview } from './drag.ts'
import { menuPosition, showWorkingSpinner } from './panel.ts'
import { stablePositions } from './reconcile-dom.ts'
import { snapshotChange } from './snapshot.ts'
import { copyReference, workerReference } from './reference.ts'
import { writeWindowsClipboard } from './clipboard.ts'
import type { execFile } from 'node:child_process'
import type { Dispatch, LiveAgent, LocalWorkspace, Snapshot } from './types.ts'

test('equal independent snapshot objects produce only a read heartbeat when time changed', () => {
  const live: Snapshot = {
    revision: 1, updated: 1, phase: 'ready', all: false, notices: [], context: '研发',
    scopeKey: 'dev', groups: [{ key: 'w-a', title: '开发', current: true, agent: 'codex', canOpen: true,
      workers: [{ key: 'worker', title: '规则', state: 'done', agent: 'Codex', model: 'gpt-6.2-sol',
        dispatched: true, canOpen: true }] }],
  }
  const next = structuredClone(live)
  next.revision++
  assert.equal(snapshotChange(live, next), 'none')
  next.updated = 2
  assert.equal(snapshotChange(live, next), 'read')
  for (const patch of [{ phase: 'degraded' }, { context: '文档' }, { scopeKey: 'docs' }, { all: true },
    { notices: ['受限'] }]) {
    assert.equal(snapshotChange(live, { ...next, ...patch } as Snapshot), 'tree')
  }
  for (const patch of [{ state: 'working' }, { model: null }, { modelSource: 'self-reported' }, { agent: 'Gemini' }, { title: '新标题' },
    { canOpen: false }, { dispatched: false }, { dispatchId: 'ctx_new' }, { key: 'other' }]) {
    const group = next.groups[0]
    const worker = { ...group.workers[0], ...patch } as typeof group.workers[number]
    assert.equal(snapshotChange(live, { ...next, groups: [{ ...group, workers: [worker] }] }), 'tree')
  }
  assert.equal(snapshotChange(live, { ...next, groups: [{ ...next.groups[0], current: false }] }), 'tree')
  assert.equal(snapshotChange(live, { ...next, groups: [{ ...next.groups[0], agent: 'antigravity' }] }), 'tree')
  assert.equal(snapshotChange(live, { ...next, groups: [{ ...next.groups[0], agent: null }] }), 'tree')
  assert.equal(snapshotChange(live, { ...next, groups: [{ ...next.groups[0], workers: [] }] }), 'tree')
})

test('minimal keyed reconciliation leaves the stationary subsequence and ignores new rows', () => {
  assert.deepEqual([...stablePositions([0, 1, 2, 3])], [3, 2, 1, 0])
  assert.deepEqual([...stablePositions([1, 2, 3, 0])].sort(), [0, 1, 2])
  assert.deepEqual([...stablePositions([-1, 0, 1, -1, 3])].sort(), [1, 2, 4])
})

test('pointer preview gives way by the dragged height in both directions', () => {
  const slots = [{ top: 0, height: 45 }, { top: 45, height: 25 }, { top: 70, height: 55 }]
  assert.deepEqual(preview(slots, 0, 22.5), { index: 0, shifts: [0, 0, 0], top: 0 })
  assert.deepEqual(preview(slots, 0, 109), { index: 2, shifts: [0, -45, -45], top: 80 })
  assert.deepEqual(preview(slots, 2, 12), { index: 0, shifts: [55, 55, 0], top: 0 })
})

test('context menu stays within each viewport edge', () => {
  assert.equal(menuPosition(292, 110, 300), 186)
  assert.equal(menuPosition(510, 32, 520), 484)
  assert.equal(menuPosition(22, 110, 300), 22)
  assert.equal(menuPosition(-5, 110, 300), 4)
})

const ID = '12345678-abcd-4321-8123-123456789abc'
const OTHER = '12345678-abcd-4321-8123-123456789abd'
const PANE = 'structured-agent-session-' + ID
const agent: LiveAgent = { session: ID, pane: PANE + ':live', state: 'working', kind: 'codex',
  title: '规则验证', at: 50, chat: true }
const workspace: LocalWorkspace = { id: 'repo::A', key: 'w-a', path: 'C:\\Demo\\A',
  title: '开发', kind: 'worktree', current: true, attention: false, working: true, at: 2, bot: false, agents: [agent] }
const candidate = { id: 'ctx_demo', workspace: workspace.id, kind: 'codex' } as const
const dispatched: Dispatch = { ...candidate, model: 'gpt-6.2-sol', pane: PANE + ':old' }
const filters = { query: '', state: 'all', confirmed: false, showEmpty: false } as const

test('references use a verified dispatch or the row session, with safe Chinese display text', () => {
  const group = snapshotRows([workspace], [], []).groups[0]
  const row = group.workers[0]
  assert.equal(workerReference(group, row),
    '[Worker] 开发 / 规则验证（Codex · 模型未知 · 工作中 · session:' + ID + '）')
  assert.equal(workerReference({ ...group, title: '研发/测试' }, { ...row, title: '方案]\n复核',
    model: 'gpt-6.2-sol', state: 'waiting', dispatched: true, dispatchId: 'ctx_demo' }),
    '[Worker] 研发／测试 / 方案］ 复核（Codex · gpt-6.2-sol · 等待 · dispatch:ctx_demo）')
  assert.equal(workerReference(group, { ...row, dispatched: true, dispatchId: 'ctx_bad\n' }),
    '[Worker] 开发 / 规则验证（Codex · 模型未知 · 工作中 · session:' + ID + '）')
  assert.equal(workerReference(group, { ...row, key: 'other:' + ID }), null)
})

test('clipboard fallback is used only for a rejected or unavailable browser clipboard', async () => {
  const calls: string[] = []
  const fallback = async () => { calls.push('fallback'); return { copied: true } }
  assert.equal(await copyReference('中文引用', async (value) => { calls.push(value) }, fallback), true)
  assert.deepEqual(calls, ['中文引用'])
  assert.equal(await copyReference('中文引用', async () => { throw new Error('not allowed') }, fallback), true)
  assert.deepEqual(calls, ['中文引用', 'fallback'])
  assert.equal(await copyReference('中文引用', async () => { throw new Error('not allowed') },
    async () => { throw new Error('worker unavailable') }), false)
})

test('Windows worker clipboard sends UTF-8 through stdin and uses fixed arguments', async () => {
  if (process.platform !== 'win32') return
  const text = '中文；$(never-run) "引号"'
  let received: [string, string] | undefined
  const run = ((_file: string, args: string[], options: { shell: boolean; windowsHide: boolean; timeout: number },
    done: (error: null) => void) => {
    assert.ok(!args.some((arg) => arg.includes(text) || arg.includes('never-run')))
    assert.equal(options.shell, false)
    assert.equal(options.windowsHide, true)
    assert.equal(options.timeout, 4000)
    return { stdin: { on() {}, end(value: string, encoding: string) { received = [value, encoding]; done(null) } } }
  }) as unknown as typeof execFile
  await writeWindowsClipboard(text, undefined, run)
  assert.deepEqual(received, [text, 'utf8'])
})

test('worker refresh posts only a small heartbeat until a row actually changes', async () => {
  const read = Sources.prototype.read
  const enrich = Sources.prototype.enrich
  let timestamp = 1000
  const now = Date.now
  let state: LiveAgent['state'] = 'done'
  Sources.prototype.read = async () => ({ rows: [{ ...workspace, agents: [{ ...agent, state }] }], notices: [] })
  Sources.prototype.enrich = async () => ({ rows: [dispatched], partial: false })
  Date.now = () => timestamp
  try {
    const posts: { event: string; payload: unknown }[] = []
    let readLease: ((input: { visible: boolean; refresh: boolean }, ctx: PanelRequestContext) => Promise<Snapshot>) | undefined
    const disposable = { dispose() {} }
    workerModule.default({
      events: { on: () => disposable },
      panels: { post: (event: string, payload: unknown) => posts.push({ event, payload }),
        handle: (name: string, handler: typeof readLease) => {
          if (name === 'workers.lease') readLease = handler
          return disposable
        } },
      host: { call: async () => ({ truncated: false, workspaces: [
        { id: workspace.id, kind: 'worktree', hostId: 'local', name: workspace.title, path: workspace.path, branch: null },
      ] }) },
    } as unknown as OrcaWorkerApi)
    try {
      assert.ok(readLease)
      const lease = readLease
      const refresh = () => lease({ visible: true, refresh: true }, {
        panel: { id: 'test-panel', contributionId: 'workers', surface: 'panel' }, signal: new AbortController().signal,
      })
      const first = await refresh()
      assert.equal(first.groups[0]?.workers[0]?.model, 'gpt-6.2-sol')
      const initialPosts = posts.length
      timestamp++
      const identical = await refresh()
      assert.equal(identical.revision, first.revision)
      assert.deepEqual(posts.slice(initialPosts).map((post) => post.event), ['workers.read'])
      assert.deepEqual(posts.at(-1)?.payload, { updated: timestamp, all: false, revision: first.revision })
      state = 'working'
      timestamp++
      const changed = await refresh()
      assert.equal(changed.groups[0]?.workers[0]?.state, 'working')
      assert.deepEqual(posts.slice(initialPosts + 1).map((post) => post.event), ['workers.snapshot'])
    } finally { workerModule.deactivate() }
  } finally {
    Sources.prototype.read = read
    Sources.prototype.enrich = enrich
    Date.now = now
  }
})

test('two levels, same names in two groups, deduped sessions and optional empty groups', () => {
  const rows = snapshotRows([
    { ...workspace, agents: [agent, { ...agent, state: 'done', at: 40 }] },
    { ...workspace, id: 'repo::B', key: 'w-b', current: false },
    { ...workspace, id: 'repo::C', key: 'w-c', agents: [] },
  ], [], []).groups
  const visible = treeItems(rows, filters)
  assert.equal(visible.length, 2)
  assert.equal(visible[0].children?.length, 1)
  assert.equal(visible[0].children?.[0].label, visible[1].children?.[0].label)
  assert.notEqual(visible[0].children?.[0].key, visible[1].children?.[0].key)
  assert.equal(visible[0].children?.[0].children, undefined)
  assert.equal(treeItems(rows, { ...filters, showEmpty: true }).length, 3)
  assert.equal(treeItems(rows, { ...filters, confirmed: true }).length, 0)
  assert.equal(rows.find((row) => row.key === 'w-a')?.workers[0].state, 'working')
})

test('main list filters other hosts, unconfirmed folders, archived workspaces and nested agents', () => {
  const raw = { worktreeId: 'id', path: 'C:\\Demo', workspaceKind: 'git', hostId: 'local', isArchived: false,
    displayName: '工作区', agents: [{ agentType: 'codex', orcaSessionId: ID, paneKey: PANE,
      parentPaneKey: 'coordinator', children: [{ orcaSessionId: OTHER }] },
      { agentType: 'codex', orcaSessionId: OTHER, parentPaneKey: PANE }] }
  const rows = projectWorktrees({ worktrees: [
    raw, { ...raw, hostId: 'ssh:another' }, { ...raw, isArchived: true },
    { ...raw, hostId: null, workspaceKind: 'folder-workspace', worktreeId: 'folder:test' },
    { ...raw, hostId: null, workspaceKind: 'folder-workspace', worktreeId: 'folder:confirmed',
      identity: { executionHostId: 'local' }, bot: 'bot' },
  ] }).rows
  assert.deepEqual(rows.map((row) => row.id), ['id', 'folder:confirmed'])
  assert.equal(rows[0].agents.length, 1)
  assert.equal(rows[1].bot, true)
})

test('Bot focus and descendant focus show only siblings belonging to the same Bot', () => {
  const folder = (id: string, displayName: string) => ({
    worktreeId: id, displayName, bot: displayName, workspaceKind: 'folder-workspace',
    hostId: 'local', path: 'C:/Demo/' + id.slice(7), isArchived: false,
  })
  const repo = (id: string, displayName: string, parentId?: string) => ({
    worktreeId: id, displayName, hostId: 'local', path: 'C:/Demo/' + id, workspaceKind: 'git', isArchived: false,
    parent: parentId && { state: 'known', selector: parentId, environment: { id: 'local' } },
    workspaceLineage: parentId && { parentWorkspaceKey: parentId },
  })
  const raw = [
    folder('folder:a', '示例开发'), folder('folder:b', '示例开发'), folder('folder:c', '其他 Bot'),
    repo('develop', '开发', 'folder:a'), repo('wiki', '资料维护', 'folder:a'),
    repo('tools', '工具开发', 'folder:b'), repo('shots', '截图工具', 'folder:b'),
    repo('main', 'main'), repo('standalone', 'standalone'),
    repo('orphan', '待核实归属', 'folder:missing'),
  ]
  const focus = (id: string) => projectWorktrees({
    worktrees: raw.map((row) => ({ ...row, isActive: row.worktreeId === id })),
  }).rows
  const titles = (id: string) => {
    const rows = focus(id)
    const scope = workspaceScope(rows)
    return snapshotRows(rows, [], []).groups.filter((group) => scope.keys.has(group.key)).map((group) => group.title).sort()
  }
  assert.deepEqual(titles('folder:a'), ['开发', '资料维护'])
  assert.deepEqual(titles('develop'), ['开发', '资料维护'])
  assert.deepEqual(titles('tools'), ['工具开发', '截图工具'])
  assert.deepEqual(titles('main'), ['main', 'standalone'])
  assert.deepEqual(titles('orphan'), ['待核实归属'])
  assert.equal(workspaceScope(focus('develop')).context, '示例开发')
  assert.ok(snapshotRows(focus('folder:a'), [], []).groups.every((row) => row.title !== '示例开发' && row.title !== '其他 Bot'))
})

test('workspace navigation matches exact ID, then only a unique same-kind local path', () => {
  const remote = { id: workspace.id, kind: 'worktree', path: workspace.path, host: null } as const
  const path = { id: 'host-local', kind: 'worktree', path: 'c:/demo/a', host: 'local' } as const
  assert.equal(matchWorkspace(workspace, [remote, path]), path.id)
  assert.equal(matchWorkspace(workspace, [path, { ...path, id: 'duplicate' }]), null)
  assert.equal(matchWorkspace(workspace, [path, { ...path, id: workspace.id }]), workspace.id)
  assert.equal(matchWorkspace(workspace, [{ ...path, kind: 'folder' }]), null)
  assert.equal(matchWorkspace({ ...workspace, kind: 'folder' }, [{ ...remote, kind: 'folder' }]), workspace.id)
})

test('dispatch matching ignores only the pane instance and prefers the latest verified dispatch', () => {
  assert.equal(dispatchMatch(workspace.id, agent, [dispatched]).model, 'gpt-6.2-sol')
  assert.equal(dispatchMatch(workspace.id, agent, [{ ...dispatched, pane: PANE + '0:old' }]).model, null)
  assert.equal(dispatchMatch(workspace.id, agent, [{ ...dispatched, pane: PANE.replace(ID, OTHER) }]).model, null)
  assert.equal(dispatchMatch(workspace.id, agent, [{ ...dispatched, workspace: 'different' }]).model, null)
  assert.equal(dispatchMatch(workspace.id, agent, [{ ...dispatched, kind: 'antigravity' }]).model, null)
  assert.equal(dispatchMatch(workspace.id, agent, []).model, null)
  assert.equal(dispatchMatch(workspace.id, agent,
    [{ ...dispatched, id: 'ctx_new', model: 'gpt-6.3-astra' }, dispatched]).model, 'gpt-6.3-astra')
  assert.equal(dispatchMatch(workspace.id, agent, [{ ...dispatched, model: null }, dispatched]).model, null)
  const rows = snapshotRows([{ ...workspace, agents: [] }], [], [dispatched]).groups
  assert.equal(rows[0].workers.length, 0)
})

test('dispatch projection rejects release, host and model conflicts and never supplies worker state', () => {
  const projection = { host: { id: 'local' }, workspace: { id: workspace.id }, provider: null }
  const payload = { dispatchId: candidate.id, terminalState: 'retained', projection }
  assert.deepEqual(projectDispatchCandidate(payload, new Set([workspace.id])), { ...candidate, kind: null })
  assert.equal(projectDispatchCandidate({ ...payload, terminalState: 'released' }, new Set([workspace.id])), null)
  assert.equal(projectDispatchCandidate(payload, new Set(['other'])), null)
  const raw = { dispatch: { id: candidate.id, status: 'completed', hostScope: { hostId: 'local' },
    assigneePaneKey: PANE + ':old' }, worker: { worktreeId: workspace.id, state: 'done',
      startOptions: { agent: 'codex', runtime: { model: dispatched.model } } }, projection }
  assert.deepEqual(projectDispatch(raw, candidate), dispatched)
  assert.deepEqual(projectDispatch({ ...raw, dispatch: { ...raw.dispatch, capabilityRevokedAt: '2026-12-01' } },
    candidate), dispatched)
  assert.equal(projectDispatch({ ...raw, dispatch: { ...raw.dispatch, status: 'dispatched',
    capabilityRevokedAt: '2026-12-01' } }, candidate), null)
  assert.equal(projectDispatch({ ...raw, handedOnTo: 'new-owner' }, candidate), null)
  assert.equal(projectDispatch({ ...raw, projection: { ...projection, host: { id: 'remote' } } }, candidate), null)
  assert.equal(projectDispatch({ ...raw, worker: { ...raw.worker,
    startOptions: { agent: 'antigravity', runtime: { model: 'gpt-6.3-astra' } } } }, candidate), null)
  assert.equal(snapshotRows([workspace], [], [dispatched]).groups[0].workers[0].state, 'working')
})

test('a cold worker list without provider projection resolves the durable model in priority order', () => {
  const projection = { host: { id: 'local' }, workspace: { id: workspace.id } }
  const cold = projectDispatchCandidate({ dispatchId: candidate.id, terminalState: 'retained', projection },
    new Set([workspace.id]))
  assert.ok(cold)
  const dispatch = { id: candidate.id, status: 'completed', hostScope: { hostId: 'local' }, assigneePaneKey: PANE }
  const lookup = (startOptions: unknown, provider?: unknown) => projectDispatch({
    dispatch, projection: { ...projection, provider }, worker: { worktreeId: workspace.id, startOptions },
  }, cold)
  const launch = { effective: { agent: 'codex', model: 'gpt-6.2-sol' } }
  assert.equal(lookup({ launch, runtime: { model: 'gpt-6.3-astra' } })?.model, 'gpt-6.3-astra')
  assert.equal(lookup({ launch })?.model, 'gpt-6.2-sol')
  assert.equal(lookup({ launch: { effective: { agent: 'antigravity', model: 'gemini-helium' } } })?.model, 'gemini-helium')
  assert.equal(lookup({ agent: 'codex', configured: { model: 'gpt-6.3-astra' } })?.model, 'gpt-6.3-astra')
  assert.equal(lookup({}, { id: 'codex', model: 'gpt-6.2-sol' })?.model, 'gpt-6.2-sol')
  assert.equal(lookup({ launch, runtime: { model: 'secret-fragment' } })?.model, null)
})

test('only explicit idle; projected titles reject prompt and credentials, raw body fields are discarded', () => {
  const raw = { orcaSessionId: ID, paneKey: PANE, agentType: 'codex', state: 'active',
    prompt: 'SENTINEL_PROMPT', taskTitle: 'SENTINEL_TASK', lastAssistantMessage: 'SENTINEL_REPLY',
    command: 'SENTINEL_COMMAND', environment: { x: 'SENTINEL_ENV' }, conversationName: '请执行这条命令' }
  const result = projectAgent(raw)
  assert.equal(result?.title, null)
  assert.equal(result?.state, 'unknown')
  assert.equal(projectAgent({ ...raw, state: 'idle', conversationName: '规则验证' })?.state, 'idle')
  assert.equal(projectAgent({ ...raw, conversationName: 'password-abc' })?.title, null)
  assert.ok(!JSON.stringify(result).includes('SENTINEL'))
})

test('newer refresh invalidates an in-flight result', async () => {
  const gate = new RevisionGate()
  const calls: number[] = []
  const first = gate.invalidate()
  const delayed = Promise.resolve().then(() => { if (gate.current(first)) calls.push(first) })
  const second = gate.invalidate()
  if (gate.current(second)) calls.push(second)
  await delayed
  assert.deepEqual(calls, [second])
})

test('focus succeeds only on focused=true; falls back to workspace or blocks unknown mappings', async () => {
  const calls: string[] = []
  const open = async (id: string) => { calls.push(id); return true }
  assert.equal((await navigate('ws', 'terminal', async () => true, open, true)).outcome, 'focused')
  assert.equal(calls.length, 0)
  assert.equal((await navigate('ws', 'terminal', async () => false, open, true)).outcome, 'workspace')
  assert.equal((await navigate('ws', null, async () => { throw new Error('unexpected') }, open, true)).outcome, 'workspace')
  assert.equal((await navigate(null, 'terminal', async () => true, open, true)).outcome, 'unavailable')
  assert.deepEqual(calls, ['ws', 'ws'])
})

test('workspace and sibling ordering retain saved order, append new items and clean missing items', () => {
  assert.deepEqual(orderedKeys(['a', 'b', 'c'], ['b', 'old', 'a', 'b']), ['b', 'a', 'c'])
  assert.deepEqual(moved(['a', 'b', 'c'], { key: 'c', group: null }, { key: 'a', group: null }, false), ['c', 'a', 'b'])
  assert.deepEqual(moved(['a', 'b', 'c'], { key: 'a', group: 'workspace' }, { key: 'c', group: 'workspace' }, true), ['b', 'c', 'a'])
  assert.equal(moved(['a', 'b'], { key: 'a', group: 'one' }, { key: 'b', group: 'two' }, false), null)
  const a = 'w-' + 'a'.repeat(24)
  const b = 'w-' + 'b'.repeat(24)
  const stale = 'w-' + 'c'.repeat(24)
  const oldWorker = a + ':' + OTHER
  const liveWorker = a + ':' + ID
  const prefs = readPreferences({
    all: true, empty: true, collapsed: [a, stale],
    workspace: { all: [b, stale] }, worker: { [a]: [oldWorker], [stale]: [oldWorker] },
  })
  const snap: Snapshot = { revision: 1, updated: 1, phase: 'ready', all: true,
    context: null, scopeKey: 'independent', notices: [], groups: [
      { key: a, title: '开发', current: true, agent: 'codex', canOpen: true,
        workers: [{ key: liveWorker, title: '协作', state: 'idle', agent: 'Codex',
          canOpen: true, model: null, dispatched: false }] },
      { key: b, title: '资料', current: false, agent: null, canOpen: true, workers: [] },
    ] }
  reconcile(prefs, { ...snap, phase: 'degraded', groups: [] })
  assert.deepEqual(prefs.workspace.all, [b, stale])
  reconcile(prefs, snap)
  assert.deepEqual(prefs.workspace.all, [b, a])
  assert.deepEqual(prefs.worker[a], [liveWorker])
  assert.equal(prefs.worker[stale], undefined)
  assert.deepEqual(prefs.collapsed, [a])
  assert.equal(prefs.empty, true)
  assert.equal(prefs.all, true)
})

test('search and status and confirmed filters compose for the HTML panel', () => {
  const groups = snapshotRows([workspace, { ...workspace, id: 'empty', key: 'empty', agents: [] }], [], [dispatched]).groups
  assert.equal(treeItems(groups, { ...filters, query: 'gpt-6.2', state: 'working', confirmed: true })[0].children?.length, 1)
  assert.equal(treeItems(groups, { ...filters, query: 'gpt-6.2', state: 'waiting', confirmed: true }).length, 0)
  assert.equal(treeItems(groups, { ...filters, query: '无结果', showEmpty: true }).length, 0)
  assert.equal(treeItems(groups, { ...filters, showEmpty: true }).length, 2)
})

test('workspace primary agent resolves only verifiable unanimous top-level sessions and falls back neutrally otherwise', () => {
  const THIRD = '12345678-abcd-4321-8123-123456789abe'
  const rawRow = (id: string, displayName: string, agents: unknown[]) => ({
    worktreeId: id, path: 'C:\\Demo\\' + id, workspaceKind: 'git', hostId: 'local', isArchived: false, displayName, agents,
  })
  const rows = projectWorktrees({
    worktrees: [
      rawRow('orca-worker-tree', 'Orca 编排侧栏', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'antigravity', state: 'working', updatedAt: 30 },
      ]),
      rawRow('todolist', 'todolist 日常开发', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'codex', state: 'done', updatedAt: 20 },
      ]),
      rawRow('screenshot', 'Snaply 截图工具', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'codex', state: 'done', updatedAt: 10 },
        { orcaSessionId: OTHER, paneKey: 'structured-agent-session-' + OTHER, agentType: 'codex', state: 'done', updatedAt: 25 },
      ]),
      rawRow('mixed-done', '多会话混排已结束', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'antigravity', state: 'done', updatedAt: 10 },
        { orcaSessionId: OTHER, paneKey: 'structured-agent-session-' + OTHER, agentType: 'codex', state: 'done', updatedAt: 99 },
      ]),
      rawRow('mixed-active', '多会话工作与结束混排', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'codex', state: 'done', updatedAt: 10 },
        { orcaSessionId: OTHER, paneKey: 'structured-agent-session-' + OTHER, agentType: 'antigravity', state: 'working', updatedAt: 99 },
      ]),
      rawRow('mixed-other-agent', '含其他官方Agent类型', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'codex', state: 'done', updatedAt: 10 },
        { orcaSessionId: OTHER, paneKey: 'structured-agent-session-' + OTHER, agentType: 'gemini', state: 'done', updatedAt: 20 },
      ]),
      rawRow('unsupported-only', '仅未映射Agent类型', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'claude', state: 'done', updatedAt: 10 },
      ]),
      rawRow('nested-subagent', '含不同类型嵌套子Agent', [
        { orcaSessionId: ID, paneKey: PANE, agentType: 'codex', state: 'working', children: [{ orcaSessionId: OTHER }] },
        { orcaSessionId: OTHER, paneKey: 'structured-agent-session-' + OTHER, agentType: 'antigravity', state: 'working' },
      ]),
      rawRow('empty-workspace', '无会话工作区', []),
      rawRow('unknown-agent', '缺失Agent字段', [
        { orcaSessionId: THIRD, paneKey: 'structured-agent-session-' + THIRD, agentType: null, state: 'done' },
      ]),
    ],
  }).rows
  const byId = new Map(snapshotRows(rows, [], []).groups.map((group) => [group.title, group]))
  assert.equal(byId.get('Orca 编排侧栏')?.agent, 'antigravity')
  assert.equal(byId.get('todolist 日常开发')?.agent, 'codex')
  assert.equal(byId.get('Snaply 截图工具')?.agent, 'codex')
  assert.equal(byId.get('多会话混排已结束')?.agent, null)
  assert.equal(byId.get('多会话工作与结束混排')?.agent, null)
  assert.equal(byId.get('含其他官方Agent类型')?.agent, null)
  assert.equal(byId.get('仅未映射Agent类型')?.agent, null)
  assert.equal(byId.get('含不同类型嵌套子Agent')?.agent, 'codex')
  assert.equal(byId.get('无会话工作区')?.agent, null)
  assert.equal(byId.get('缺失Agent字段')?.agent, null)
  assert.equal(primaryWorkspaceAgent([], new Set()), null)
  assert.equal(resolveWorkspaceAgent({ ...workspace, agents: [] }), null)
  assert.equal(resolveWorkspaceAgent({ ...workspace, agents: [agent, { ...agent, session: OTHER, kind: 'antigravity' }] }), null)
})

test('worker publishes a tree snapshot when the workspace primary session switches or clears', async () => {
  const read = Sources.prototype.read
  const enrich = Sources.prototype.enrich
  let currentAgents: LiveAgent[] = [{ ...agent, kind: 'codex' }]
  let primaryAgent: LocalWorkspace['primaryAgent'] = 'codex'
  Sources.prototype.read = async () => ({
    rows: [{ ...workspace, primaryAgent, agents: currentAgents }], notices: [],
  })
  Sources.prototype.enrich = async () => ({ rows: [], partial: false })
  try {
    const posts: { event: string; payload: Snapshot }[] = []
    let readLease: ((input: { visible: boolean; refresh: boolean }, ctx: PanelRequestContext) => Promise<Snapshot>) | undefined
    const disposable = { dispose() {} }
    workerModule.default({
      events: { on: () => disposable },
      panels: {
        post: (event: string, payload: Snapshot) => posts.push({ event, payload }),
        handle: (name: string, handler: typeof readLease) => {
          if (name === 'workers.lease') readLease = handler
          return disposable
        },
      },
      host: { call: async () => ({ truncated: false, workspaces: [] }) },
    } as unknown as OrcaWorkerApi)
    try {
      assert.ok(readLease)
      const lease = () => readLease!({ visible: true, refresh: true }, {
        panel: { id: 'switch-panel', contributionId: 'workers', surface: 'panel' }, signal: new AbortController().signal,
      })
      const first = await lease()
      assert.equal(first.groups[0]?.agent, 'codex')

      currentAgents = [{ ...agent, session: OTHER, kind: 'antigravity' }]
      primaryAgent = 'antigravity'
      const switched = await lease()
      assert.equal(switched.groups[0]?.agent, 'antigravity')
      assert.ok(switched.revision > first.revision)
      assert.equal(posts.at(-1)?.event, 'workers.snapshot')
      assert.equal(posts.at(-1)?.payload.groups[0]?.agent, 'antigravity')

      currentAgents = []
      primaryAgent = null
      const cleared = await lease()
      assert.equal(cleared.groups[0]?.agent, null)
      assert.ok(cleared.revision > switched.revision)
      assert.equal(posts.at(-1)?.event, 'workers.snapshot')
      assert.equal(posts.at(-1)?.payload.groups[0]?.agent, null)
    } finally { workerModule.deactivate() }
  } finally {
    Sources.prototype.read = read
    Sources.prototype.enrich = enrich
  }
})

test('workspace icon specs cover antigravity, codex and neutral fallback and update SVG in place', () => {
  assert.equal(workspaceIconSpec('antigravity').kind, 'antigravity')
  assert.equal(workspaceIconSpec('codex').kind, 'codex')
  assert.equal(workspaceIconSpec(null).kind, 'neutral')
  assert.equal(workspaceIconSpec(undefined).kind, 'neutral')

  const originalDocument = globalThis.document
  type MockNode = { tag: string; attrs: Record<string, string>; children: MockNode[]; setAttribute(k: string, v: string): void; append(...nodes: MockNode[]): void }
  const created: MockNode[] = []
  globalThis.document = {
    createElementNS(_ns: string, tag: string): MockNode {
      const el: MockNode = {
        tag, attrs: {}, children: [],
        setAttribute(k, v) { this.attrs[k] = v },
        append(...nodes) { this.children.push(...nodes) },
      }
      created.push(el)
      return el
    },
  } as unknown as Document
  try {
    const host = {
      dataset: {} as Record<string, string>,
      title: '',
      firstElementChild: null as MockNode | null,
      replaceChildren(node: MockNode) { this.firstElementChild = node },
    }
    setWorkspaceIcon(host as unknown as HTMLElement, 'antigravity')
    assert.equal(host.dataset.agent, 'antigravity')
    assert.equal(host.firstElementChild?.tag, 'svg')
    assert.equal(host.firstElementChild?.children[0]?.attrs.d, workspaceIconSpec('antigravity').path)
    const countAfterFirst = created.length

    setWorkspaceIcon(host as unknown as HTMLElement, 'antigravity')
    assert.equal(created.length, countAfterFirst)

    setWorkspaceIcon(host as unknown as HTMLElement, 'codex')
    assert.equal(host.dataset.agent, 'codex')
    assert.equal(host.firstElementChild?.children[0]?.attrs.d, workspaceIconSpec('codex').path)

    setWorkspaceIcon(host as unknown as HTMLElement, null)
    assert.equal(host.dataset.agent, 'neutral')
    assert.equal(host.firstElementChild?.attrs.stroke, 'currentColor')
    assert.equal(host.firstElementChild?.children[0]?.attrs.d, workspaceIconSpec(null).path)
  } finally {
    globalThis.document = originalDocument
  }
})

test('self-report parser accepts bounded formal and natural-language reports and rejects prose, secrets and wrong agent families', () => {
  assert.equal(parseSelfReportedModel('[self-report-model: Gemini Neon (High)]', 'antigravity'), 'Gemini Neon (High)')
  assert.equal(parseSelfReportedModel('模型自报：Gemini Carbon（Medium 思考级别）', 'antigravity'), 'Gemini Carbon (Medium)')
  assert.equal(
    parseSelfReportedModel('本会话当前可见的运行模型为 Gemini Neon、思考级别为 High，该值源自会话初始原生设置通知。', 'antigravity'),
    'Gemini Neon (High)',
  )
  assert.equal(
    parseSelfReportedModel('当前会话可确认的实际运行模型为 Gemini Neon（High 思考级别）。', 'antigravity'),
    'Gemini Neon (High)',
  )
  assert.equal(parseSelfReportedModel('实际模型为 Gemini Helium (XHigh)，已完成修改。', 'antigravity'), 'Gemini Helium (XHigh)')
  assert.equal(parseSelfReportedModel('当前模型为 gpt-6.2-sol（Medium）', 'codex'), 'gpt-6.2-sol (Medium)')
  // Reject audit prose mentioning models without a self-report clause, plus secrets, URLs and wrong provider family.
  assert.equal(
    parseSelfReportedModel('Codex 即使未传 --model 也有 runtime.source=admitted 及 model=gpt-6.2-sol；公开接口中仅 orca agent models 可得主机级默认配置模型（gemini-4-neon，非单会话实际模型）。', 'antigravity'),
    null,
  )
  assert.equal(parseSelfReportedModel('当前模型为 gpt-6.2-sol', 'antigravity'), null)
  assert.equal(parseSelfReportedModel('当前模型为 Gemini Neon (High)', 'codex'), null)
  assert.equal(parseSelfReportedModel('当前模型为 sk-1234567890abcdef1234567890', 'antigravity'), null)
  assert.equal(parseSelfReportedModel('当前模型为 https://example.com/gemini-4-neon', 'antigravity'), null)
  assert.equal(parseSelfReportedModel('普通任务完成，未提及任何模型。', 'antigravity'), null)
  assert.equal(safeReportedModel('Gemini Neon (High)', 'antigravity'), 'Gemini Neon (High)')
  assert.equal(safeReportedModel('Gemini Neon (High)', 'codex'), null)
})

test('inbox self-report attribution verifies sender, pane session, task, dispatch lineage and picks latest update', () => {
  const runId = 'run_demo'
  const handle = 'structworker_demo'
  const otherHandle = 'structworker_other'
  const makeMsg = (overrides: Record<string, unknown>) => ({
    id: 'msg_1', type: 'worker_done', run_id: runId, to_handle: 'run:' + runId,
    from_handle: handle, sender_pane_key: PANE + ':inst1', sequence: 10,
    created_at: '2026-12-26T12:00:00Z',
    payload: JSON.stringify({ taskId: 'task_init', dispatchId: 'ctx_init', outcome: 'succeeded' }),
    body: '当前会话可确认的实际运行模型为 Gemini Neon（High 思考级别）。',
    ...overrides,
  })
  const minimized = projectInboxWorkerDone({
    messages: [
      makeMsg({ id: 'msg_old', sequence: 10 }),
      makeMsg({
        id: 'msg_audit', sequence: 12,
        payload: JSON.stringify({ taskId: 'task_audit', dispatchId: 'ctx_audit', outcome: 'succeeded' }),
        body: '仅 orca agent models 可得主机级默认配置模型（gemini-4-neon，非单会话实际模型）。',
      }),
      makeMsg({
        id: 'msg_newer', sequence: 15,
        payload: JSON.stringify({ taskId: 'task_follow', dispatchId: 'ctx_follow', outcome: 'succeeded' }),
        body: '本会话当前可见的运行模型为 Gemini Carbon、思考级别为 Medium。',
      }),
      makeMsg({
        id: 'msg_wrong_sender', sequence: 20, from_handle: otherHandle,
        payload: JSON.stringify({ taskId: 'task_follow', dispatchId: 'ctx_follow', outcome: 'succeeded' }),
        body: '[self-report-model: Gemini Helium (Low)]',
      }),
      makeMsg({
        id: 'msg_wrong_pane', sequence: 21, sender_pane_key: 'structured-agent-session-' + OTHER + ':inst1',
        payload: JSON.stringify({ taskId: 'task_follow', dispatchId: 'ctx_follow', outcome: 'succeeded' }),
        body: '[self-report-model: Gemini Helium (Low)]',
      }),
      makeMsg({
        id: 'msg_wrong_task', sequence: 22,
        payload: JSON.stringify({ taskId: 'task_forged', dispatchId: 'ctx_follow', outcome: 'succeeded' }),
        body: '[self-report-model: Gemini Helium (Low)]',
      }),
      makeMsg({
        id: 'msg_failed', sequence: 23,
        payload: JSON.stringify({ taskId: 'task_follow', dispatchId: 'ctx_follow', outcome: 'failed' }),
        body: '[self-report-model: Gemini Helium (Low)]',
      }),
    ],
  })
  // Raw message bodies are never retained in minimized inbox records.
  assert.ok(!JSON.stringify(minimized).includes('当前会话可确认'))

  const lineage = new Map([['ctx_init', 'task_init'], ['ctx_audit', 'task_audit'], ['ctx_follow', 'task_follow'], ['ctx_cur', 'task_cur']])
  assert.equal(
    selectSelfReportedModel(minimized, { runId, terminalHandle: handle, session: ID, kind: 'antigravity', lineage }),
    'Gemini Carbon (Medium)',
  )
  // Older initial dispatch only lineage resolves the initial self-report.
  assert.equal(
    selectSelfReportedModel(minimized, {
      runId, terminalHandle: handle, session: ID, kind: 'antigravity',
      lineage: new Map([['ctx_init', 'task_init'], ['ctx_cur', 'task_cur']]),
    }),
    'Gemini Neon (High)',
  )
  // No matching self-report falls back to null (never hardcodes Gemini Neon).
  assert.equal(
    selectSelfReportedModel(minimized, {
      runId, terminalHandle: handle, session: ID, kind: 'antigravity',
      lineage: new Map([['ctx_audit', 'task_audit'], ['ctx_cur', 'task_cur']]),
    }),
    null,
  )
})

test('self-reported display preserves provenance and keeps structured Codex rows and old session titles intact', () => {
  const agyAgent: LiveAgent = {
    session: ID, pane: PANE + ':new', state: 'working', kind: 'antigravity',
    title: '初始化 orca-worker-tree Antigravity worker', at: 60, chat: true,
  }
  const codexAgent: LiveAgent = {
    session: OTHER, pane: 'structured-agent-session-' + OTHER + ':live', state: 'done', kind: 'codex',
    title: 'todolist-codex', at: 50, chat: true,
  }
  const ws: LocalWorkspace = {
    ...workspace, agents: [agyAgent, codexAgent],
  }
  const rows = snapshotRows([ws], [], [
    { id: 'ctx_agy_cur', workspace: ws.id, kind: 'antigravity', pane: PANE + ':old', model: 'Gemini Neon (High)', modelSource: 'self-reported' },
    { id: 'ctx_codex_cur', workspace: ws.id, kind: 'codex', pane: 'structured-agent-session-' + OTHER + ':old', model: 'gpt-6.2-sol' },
  ]).groups
  const agyRow = rows[0].workers.find((row) => row.dispatchId === 'ctx_agy_cur')!
  const codexRow = rows[0].workers.find((row) => row.dispatchId === 'ctx_codex_cur')!
  assert.equal(agyRow.title, '初始化 orca-worker-tree Antigravity worker')
  assert.equal(agyRow.model, 'Gemini Neon (High)')
  assert.equal(agyRow.modelSource, 'self-reported')
  assert.equal(workerModelDetail(agyRow), 'Gemini Neon (High) · 自报')
  assert.equal(codexRow.model, 'gpt-6.2-sol')
  assert.equal(codexRow.modelSource, undefined)
  assert.equal(workerModelDetail(codexRow), 'gpt-6.2-sol')
  assert.equal(workerModelDetail({ agent: 'Antigravity', model: null }), 'Antigravity · 模型未知')
  assert.equal(
    workerReference(rows[0], agyRow),
    '[Worker] 开发 / 初始化 orca-worker-tree Antigravity worker（Antigravity · Gemini Neon 〔High〕 · 自报 · 工作中 · dispatch:ctx_agy_cur）',
  )
  assert.equal(treeItems(rows, { ...filters, query: '自报' })[0]?.children?.length, 1)
  assert.equal(treeItems(rows, { ...filters, query: 'Gemini Neon' })[0]?.children?.[0]?.description, '工作中 · Gemini Neon (High) · 自报')

  // Verify projectDispatchDetails captures lineage from terminalResource for same-session follow-ups.
  const details = projectDispatchDetails({
    dispatch: { id: 'ctx_cur', runId: 'run_1', taskId: 'task_cur', status: 'dispatched', hostScope: { hostId: 'local' }, assigneePaneKey: PANE },
    worker: { worktreeId: ws.id, agentTerminalHandle: 'structworker_1', startOptions: { launch: { effective: { agent: 'antigravity', model: null } } } },
    projection: { host: { id: 'local' }, workspace: { id: ws.id }, provider: { id: 'antigravity', model: null } },
    terminalResource: { ownerDispatchId: 'ctx_cur', originDispatchId: 'ctx_init', priorOwnerDispatchIds: ['ctx_init', 'ctx_mid'], releaseState: 'retained' },
  }, { id: 'ctx_cur', workspace: ws.id, kind: 'antigravity' })
  assert.ok(details)
  assert.equal(details.dispatch.model, null)
  assert.equal(details.runId, 'run_1')
  assert.equal(details.taskId, 'task_cur')
  assert.equal(details.terminalHandle, 'structworker_1')
  assert.deepEqual(details.lineageIds, ['ctx_cur', 'ctx_init', 'ctx_mid'])
})

test('working spinner is enabled only for working state and panel styles cover reduced motion and theme tokens', async () => {
  const { readFile } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  assert.equal(showWorkingSpinner('working'), true)
  for (const state of ['waiting', 'blocked', 'done', 'idle', 'unknown'] as const) {
    assert.equal(showWorkingSpinner(state), false)
  }
  const source = await readFile(fileURLToPath(new URL('./panel.ts', import.meta.url)), 'utf8')
  assert.ok(source.includes('.worker-row[data-state="working"] .worker-spinner'))
  assert.ok(source.includes('visibility:hidden'))
  assert.ok(source.includes('prefers-reduced-motion:reduce'))
  assert.ok(source.includes('var(--orca-border)'))
  assert.ok(source.includes('var(--orca-primary,var(--orca-foreground))'))
})


