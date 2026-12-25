import type { AgentKind } from './types.ts'

export type WorkspaceIconKind = AgentKind | 'neutral'

export type WorkspaceIconSpec = {
  kind: WorkspaceIconKind
  label: string
  viewBox: string
  path: string
  mode: 'fill' | 'stroke'
}

const SVG_NS = 'http://www.w3.org/2000/svg'

const SPECS: Record<WorkspaceIconKind, WorkspaceIconSpec> = {
  antigravity: {
    kind: 'antigravity',
    label: '主会话：Antigravity',
    viewBox: '0 0 24 24',
    mode: 'fill',
    path: 'M12 3.2C13.6 3.2 14.8 4.4 15.8 6.4L20.6 16.4C21.4 18 20.6 20.2 18.8 20.6C17.5 20.9 16.3 20.2 15.6 18.9C14.5 16.9 13.4 13.4 12 13.4C10.6 13.4 9.5 16.9 8.4 18.9C7.7 20.2 6.5 20.9 5.2 20.6C3.4 20.2 2.6 18 3.4 16.4L8.2 6.4C9.2 4.4 10.4 3.2 12 3.2Z',
  },
  codex: {
    kind: 'codex',
    label: '主会话：Codex',
    viewBox: '0 0 24 24',
    mode: 'fill',
    path: 'M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.896zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z',
  },
  neutral: {
    kind: 'neutral',
    label: '工作区（无唯一可确认主会话）',
    viewBox: '0 0 16 16',
    mode: 'stroke',
    path: 'M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.9c.36 0 .7.16.93.44l.72.86c.23.28.57.45.93.45h3.52a1.25 1.25 0 0 1 1.25 1.25v5.75A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25V4.25Z',
  },
}

export function workspaceIconSpec(agent: AgentKind | null | undefined): WorkspaceIconSpec {
  return agent === 'antigravity' || agent === 'codex' ? SPECS[agent] : SPECS.neutral
}

export function setWorkspaceIcon(host: HTMLElement, agent: AgentKind | null | undefined) {
  const spec = workspaceIconSpec(agent)
  if (host.dataset.agent === spec.kind && host.firstElementChild) return
  host.dataset.agent = spec.kind
  host.title = spec.label
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', spec.viewBox)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', spec.path)
  if (spec.mode === 'fill') {
    svg.setAttribute('fill', 'currentColor')
  } else {
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.4')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
  }
  svg.append(path)
  host.replaceChildren(svg)
}
