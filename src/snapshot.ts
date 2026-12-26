import type { Snapshot, WorkerRow, WorkspaceRow } from './types.ts'

function equalRows<T>(a: readonly T[], b: readonly T[], same: (left: T, right: T) => boolean) {
  return a.length === b.length && a.every((row, index) => same(row, b[index]))
}

function sameWorker(a: WorkerRow, b: WorkerRow) {
  return a.key === b.key && a.title === b.title && a.state === b.state && a.agent === b.agent &&
    a.model === b.model && a.modelSource === b.modelSource && a.dispatched === b.dispatched &&
    a.dispatchId === b.dispatchId && a.canOpen === b.canOpen
}

function sameGroup(a: WorkspaceRow, b: WorkspaceRow) {
  return a.key === b.key && a.title === b.title && a.current === b.current && a.agent === b.agent &&
    a.canOpen === b.canOpen && equalRows(a.workers, b.workers, sameWorker)
}

export function snapshotChange(a: Snapshot, b: Snapshot): 'tree' | 'read' | 'none' {
  if (a.phase !== b.phase || a.context !== b.context || a.scopeKey !== b.scopeKey || a.all !== b.all ||
    !equalRows(a.notices, b.notices, (left, right) => left === right) ||
    !equalRows(a.groups, b.groups, sameGroup)) return 'tree'
  return a.updated === b.updated ? 'none' : 'read'
}
