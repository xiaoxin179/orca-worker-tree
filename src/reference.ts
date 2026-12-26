import type { WorkerRow, WorkspaceRow } from './types.ts'
import { safeModel, sessionId, statusLabels } from './tree.ts'
import { safeReportedModel } from './self-report.ts'

// Keep the reference on one line and keep delimiters in display names unambiguous.
function label(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()
    .replace(/[\[\]/()（）|·:]/gu, (mark) => ({
      '[': '［', ']': '］', '/': '／', '(': '〔', ')': '〕', '（': '〔',
      '）': '〕', '|': '｜', '·': '・', ':': '：',
    })[mark] ?? mark)
}

export function workerReference(group: WorkspaceRow, worker: WorkerRow): string | null {
  const prefix = group.key + ':'
  const session = worker.key.startsWith(prefix) ? sessionId(worker.key.slice(prefix.length)) : null
  if (!session) return null
  const dispatch = worker.dispatched && /^ctx_[a-z0-9_-]{1,96}$/i.test(worker.dispatchId ?? '') ? worker.dispatchId : null
  const identity = dispatch ? 'dispatch:' + dispatch : 'session:' + session
  const model = worker.modelSource === 'self-reported'
    ? (safeReportedModel(worker.model) ? label(worker.model!) + ' · 自报' : '模型未知')
    : (safeModel(worker.model) ?? '模型未知')
  return '[Worker] ' + label(group.title) + ' / ' + label(worker.title) + '（' + label(worker.agent) +
    ' · ' + model + ' · ' + statusLabels[worker.state] + ' · ' + identity + '）'
}

export async function copyReference(text: string, browser: (text: string) => Promise<void>,
  fallback: () => Promise<{ copied: boolean }>): Promise<boolean> {
  try { await browser(text); return true } catch {
    try { return (await fallback()).copied } catch { return false }
  }
}
