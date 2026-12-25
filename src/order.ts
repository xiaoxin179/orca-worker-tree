import type { Snapshot } from './types.ts'

export type Preferences = {
  all: boolean
  empty: boolean
  collapsed: string[]
  workspace: Record<string, string[]>
  worker: Record<string, string[]>
}

export const emptyPreferences = (): Preferences => ({
  all: false, empty: false, collapsed: [], workspace: {}, worker: {},
})

const validKey = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:w-[a-f0-9]{24}(?::[a-f0-9-]{36})?|all|independent)$/.test(value)

function keys(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter(validKey))].slice(0, 300) : []
}

function orders(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([key]) => validKey(key)).slice(-160)
    .map(([key, value]) => [key, keys(value)]))
}

export function readPreferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyPreferences()
  const source = raw as Partial<Preferences>
  return { all: source.all === true, empty: source.empty === true,
    collapsed: keys(source.collapsed), workspace: orders(source.workspace), worker: orders(source.worker) }
}

export function orderedKeys(existing: readonly string[], saved: readonly string[] = []): string[] {
  const remaining = new Set(existing)
  const result = saved.filter((key) => remaining.delete(key))
  return [...result, ...remaining]
}

export function ordered<T extends { key: string }>(rows: readonly T[], saved?: readonly string[]): T[] {
  const byKey = new Map(rows.map((row) => [row.key, row]))
  return orderedKeys([...byKey.keys()], saved).map((key) => byKey.get(key)!)
}

export type DragTarget = { key: string; group: string | null }

export function moved(keys: readonly string[], from: DragTarget, to: DragTarget, below: boolean): string[] | null {
  if (from.group !== to.group || from.key === to.key || !keys.includes(from.key) || !keys.includes(to.key)) return null
  const result = keys.filter((key) => key !== from.key)
  result.splice(result.indexOf(to.key) + Number(below), 0, from.key)
  return result
}

export function reconcile(prefs: Preferences, snapshot: Snapshot) {
  if (snapshot.phase !== 'ready' || snapshot.all !== prefs.all) return
  const key = snapshot.all ? 'all' : snapshot.scopeKey
  const groups = snapshot.groups.map((group) => group.key)
  if (key && prefs.workspace[key]) prefs.workspace[key] = orderedKeys(groups, prefs.workspace[key])
  for (const group of snapshot.groups) {
    if (prefs.worker[group.key]) prefs.worker[group.key] = orderedKeys(group.workers.map((worker) => worker.key), prefs.worker[group.key])
  }
  if (snapshot.all) {
    const existing = new Set(groups)
    prefs.collapsed = prefs.collapsed.filter((item) => existing.has(item))
    for (const group of Object.keys(prefs.worker)) if (!existing.has(group)) delete prefs.worker[group]
  }
}

