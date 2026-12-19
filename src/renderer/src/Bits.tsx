import type { Decision, Project, Risk, Task } from '../../preload'
import { ago, routineOf, type StepState } from './lib'

export const RISK_LABEL = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' } as const
export const RISK_COLOR = { low: 'var(--accent)', medium: 'var(--amber)', high: 'var(--red)' } as const

export function RiskBadge({ risk }: { risk: Risk }) {
  return (
    <span className="chip" style={{ color: RISK_COLOR[risk] }}>
      <span className="pdot" aria-hidden="true" style={{ width: 7, height: 7, background: RISK_COLOR[risk] }} />
      {RISK_LABEL[risk]}
    </span>
  )
}

export function Segs({ states }: { states: StepState[] }) {
  return (
    <span className="segs" aria-hidden="true">
      {states.map((s, i) => <span key={i} className={`seg ${s === 'todo' ? '' : s}`} />)}
    </span>
  )
}

// One task in a list: title, where it stands in the routine, and when it last moved.
export function TaskRow({ task, project, decisions, onOpen, showProject = true }: {
  task: Task
  project: Project | undefined
  decisions: Decision[]
  onOpen: (id: string) => void
  showProject?: boolean
}) {
  const r = routineOf(task, decisions)
  return (
    <button className="trow" onClick={() => onOpen(task.id)}>
      {showProject && <span className="pdot" style={{ background: project?.color }} />}
      <span className="main">
        <span className="title">{task.title}</span>
        <span className="sub">{[showProject ? project?.name : null, task.note].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="where">
        <Segs states={r.steps.map((s) => s.state)} />
        <span style={{ fontSize: 12.5, fontWeight: 500, color: r.status.color }}>{r.status.label}</span>
      </span>
      <span className="when">{ago(task.updatedAt)}</span>
    </button>
  )
}

const P = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
export const Icon = {
  plus: () => <svg {...P}><path d="M8 3v10M3 8h10" /></svg>,
  search: () => <svg {...P}><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>,
  inbox: () => <svg {...P} strokeWidth={1.5}><path d="M2 9.5 3.8 3.5h8.4L14 9.5V13H2z" /><path d="M2 9.5h3.5l1 1.5h3l1-1.5H14" /></svg>,
  pulse: () => <svg {...P} strokeWidth={1.5}><path d="M2 8h3l1.5-4 3 8L11 8h3" /></svg>,
  sliders: () => <svg {...P} strokeWidth={1.5}><path d="M3 4.5h10M3 8h10M3 11.5h10" /><circle cx="6" cy="4.5" r="1.4" fill="var(--side)" /><circle cx="10.5" cy="8" r="1.4" fill="var(--side)" /><circle cx="5" cy="11.5" r="1.4" fill="var(--side)" /></svg>,
  left: () => <svg {...P} width={14} height={14} strokeWidth={1.7}><path d="M10 3 5 8l5 5" /></svg>,
  right: () => <svg {...P} width={14} height={14} strokeWidth={1.7}><path d="m6 3 5 5-5 5" /></svg>,
  chevron: () => <svg {...P} width={12} height={12} strokeWidth={1.8}><path d="m6 3 5 5-5 5" /></svg>,
  check: () => <svg {...P} stroke="var(--accent)" strokeWidth={1.8}><path d="m3 8.5 3 3 7-7" /></svg>,
  cross: () => <svg {...P} stroke="var(--red)" strokeWidth={1.8}><path d="m4 4 8 8M12 4l-8 8" /></svg>
}
