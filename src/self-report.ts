import type { AgentKind } from './types.ts'
import { paneId, safeModel } from './tree.ts'

const MAX_BODY_SCAN = 2048

const EFFORTS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  extra: 'Extra',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
}

const HUMAN_MODEL = /^(?:Gemini\s+(?:Neon|Carbon|Helium|Hydrogen|Argon)|Orchestrator\s*\((?:Neon|Carbon)\)|Claude\s+(?:Opus|Sonnet|Haiku)(?:\s+\d+(?:\.\d+)*)?|GPT-\d+(?:\.\d+)*(?:-[A-Za-z0-9]+)?|Codex(?:[- ][A-Za-z0-9.]+)?)$/i
const SECRET_OR_PATH = /(?:token|secret|password|passwd|credential|api.?key|bearer|sk-[a-z0-9]|eyJ[a-z0-9_-]{8}|https?:\/\/|[a-z]:\\|\/[a-z0-9_.-]+\/)/i
const FORMAL_TAG = /\[self-report-model:\s*([^\r\n\[\]]{1,64})\]|(?:^|[\n；;。])\s*(?:self_reported_model|self-report-model|模型自报)\s*[:：]\s*([^\r\n。；;，,]{1,64})/i
const NATURAL_PREFIX = /(?:(?:本会话|当前会话|当前|本次)(?:当前)?(?:可确认的?|可见的?)?(?:实际)?(?:运行)?模型|实际(?:运行)?模型|当前(?:运行)?模型|(?:current|running|self[- ]reported)\s+model)\s*(?:为|是|[:：])\s*/ig
const MODEL_ATOM = /^(Gemini\s+(?:Neon|Carbon|Helium|Hydrogen|Argon)|Orchestrator\s*\((?:Neon|Carbon)\)|Claude\s+(?:Opus|Sonnet|Haiku)(?:\s+\d+(?:\.\d+)*)?|GPT-\d+(?:\.\d+)*(?:-[A-Za-z0-9]+)?|(?:[a-z][a-z0-9-]{0,30}\/)?(?:gpt|codex|claude|gemini|deepseek|qwen|o[134])(?:[.-][a-z0-9]+)+)/i
const EFFORT_TAIL = /^(?:\s*[（(]\s*(low|medium|high|extra|xhigh|max|ultra)(?:\s*(?:思考级别|推理强度|thinking(?:\s+level)?|effort))?\s*[)）]|[、,，]\s*(?:思考级别|推理强度|thinking(?:\s+level)?|effort)\s*(?:为|是|[:：])\s*(low|medium|high|extra|xhigh|max|ultra)(?![a-z0-9]))/i

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const dispatchId = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{1,99}$/i.test(value)
  ? value : null
const text = (value: unknown, limit = 256): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f]/.test(value)
    ? value : null

function matchesAgentFamily(base: string, kind: AgentKind): boolean {
  const lower = base.toLowerCase()
  const bare = lower.includes('/') ? lower.slice(lower.indexOf('/') + 1) : lower
  if (kind === 'codex') return /^(?:gpt|codex|o[134])/.test(bare)
  return /^(?:gemini|orchestrator|claude)/.test(bare)
}

function normalizeEffort(value: string | undefined): string | null {
  if (!value) return null
  return EFFORTS[value.trim().toLowerCase()] ?? null
}

function normalizeBase(value: string): string | null {
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (!trimmed || trimmed.length > 48 || SECRET_OR_PATH.test(trimmed)) return null
  if (safeModel(trimmed)) return trimmed
  if (!HUMAN_MODEL.test(trimmed)) return null
  return trimmed
}

export function safeReportedModel(value: unknown, kind?: AgentKind | null): string | null {
  if (typeof value !== 'string' || /[\x00-\x1f]/.test(value)) return null
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (!trimmed || trimmed.length > 64 || SECRET_OR_PATH.test(trimmed)) return null
  const parens = /^(.+?)\s*[（(]\s*(low|medium|high|extra|xhigh|max|ultra)(?:\s*(?:思考级别|推理强度|thinking(?:\s+level)?|effort))?\s*[)）]$/i.exec(trimmed)
  const base = normalizeBase(parens ? parens[1] : trimmed)
  if (!base) return null
  if (kind && !matchesAgentFamily(base, kind)) return null
  const effort = normalizeEffort(parens?.[2])
  return effort ? base + ' (' + effort + ')' : base
}

function parseCandidateTail(slice: string, kind: AgentKind): string | null {
  const modelMatch = MODEL_ATOM.exec(slice)
  if (!modelMatch) return null
  const base = modelMatch[1]
  const rest = slice.slice(modelMatch[0].length)
  const effortMatch = EFFORT_TAIL.exec(rest)
  const effort = normalizeEffort(effortMatch?.[1] ?? effortMatch?.[2])
  return safeReportedModel(effort ? base + ' (' + effort + ')' : base, kind)
}

export function parseSelfReportedModel(body: unknown, kind: AgentKind): string | null {
  if (typeof body !== 'string' || !body) return null
  const sample = body.slice(0, MAX_BODY_SCAN).replace(/\r/g, '')
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(sample)) return null

  const formal = FORMAL_TAG.exec(sample)
  const formalRaw = (formal?.[1] ?? formal?.[2])?.trim()
  if (formalRaw) {
    const direct = safeReportedModel(formalRaw, kind) ?? parseCandidateTail(formalRaw, kind)
    if (direct) return direct
  }

  NATURAL_PREFIX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = NATURAL_PREFIX.exec(sample)) !== null) {
    const slice = sample.slice(match.index + match[0].length, match.index + match[0].length + 96)
    const parsed = parseCandidateTail(slice, kind)
    if (parsed) return parsed
  }
  return null
}

export type MinimizedWorkerDone = {
  runId: string
  toHandle: string
  fromHandle: string
  senderSession: string
  dispatchId: string
  taskId: string
  outcome: 'succeeded'
  sequence: number
  at: number
  models: Partial<Record<AgentKind, string>>
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    if (raw.length > 16_384) return {}
    try { return record(JSON.parse(raw)) } catch { return {} }
  }
  return record(raw)
}

// Minimize untrusted inbox messages immediately so raw bodies are never retained in memory.
export function projectInboxWorkerDone(raw: unknown): MinimizedWorkerDone[] {
  const list = Array.isArray(record(raw).messages) ? record(raw).messages as unknown[] : []
  const items: MinimizedWorkerDone[] = []
  for (const entry of list) {
    const m = record(entry)
    if (m.type !== 'worker_done') continue
    const runId = dispatchId(m.run_id)
    const toHandle = text(m.to_handle)
    const fromHandle = text(m.from_handle)
    const senderSession = paneId(text(m.sender_pane_key) ?? '')
    const payload = parsePayload(m.payload)
    const msgDispatch = dispatchId(payload.dispatchId)
    const msgTask = dispatchId(payload.taskId)
    if (!runId || toHandle !== 'run:' + runId || !fromHandle || !senderSession ||
      !msgDispatch || !msgTask || payload.outcome !== 'succeeded') continue
    const models: Partial<Record<AgentKind, string>> = {}
    for (const kind of ['antigravity', 'codex'] as const) {
      const parsed = parseSelfReportedModel(m.body, kind)
      if (parsed) models[kind] = parsed
    }
    if (!models.antigravity && !models.codex) continue
    const sequence = typeof m.sequence === 'number' && Number.isFinite(m.sequence) ? m.sequence : -1
    const at = typeof m.created_at === 'string' ? Date.parse(m.created_at) || 0 : 0
    items.push({
      runId, toHandle, fromHandle, senderSession,
      dispatchId: msgDispatch, taskId: msgTask, outcome: 'succeeded',
      sequence, at, models,
    })
  }
  return items.sort((a, b) => b.sequence - a.sequence || b.at - a.at)
}

export type SelfReportTarget = {
  runId: string
  terminalHandle: string
  session: string
  kind: AgentKind
  lineage: ReadonlyMap<string, string>
}

export function selectSelfReportedModel(
  messages: readonly MinimizedWorkerDone[], target: SelfReportTarget,
): string | null {
  for (const message of messages) {
    if (message.runId !== target.runId || message.toHandle !== 'run:' + target.runId) continue
    if (message.fromHandle !== target.terminalHandle || message.senderSession !== target.session) continue
    if (target.lineage.get(message.dispatchId) !== message.taskId) continue
    const model = message.models[target.kind]
    if (model) return model
  }
  return null
}
