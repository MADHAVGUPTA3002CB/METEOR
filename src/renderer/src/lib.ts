import type { Decision, Project, Task } from '../../preload'

export const STATUS: Record<Task['status'], { label: string; fg: string; dot: string; seg: string }> = {
  running: { label: 'Working', fg: '#1E5A4C', dot: '#2F8A5E', seg: '' },
  waiting: { label: 'Waiting on you', fg: '#8A5A12', dot: '#D9A35B', seg: '#D9A35B' },
  queued: { label: 'Queued', fg: '#6B6862', dot: '#CFCAC0', seg: '#E2DFD8' },
  done: { label: 'Done', fg: '#6B6862', dot: '#B8B4AB', seg: '' },
  failed: { label: 'Needs a look', fg: '#9B3A33', dot: '#C4574F', seg: '#E8B4AE' },
  stopped: { label: 'Stopped', fg: '#6B6862', dot: '#B8B4AB', seg: '#E2DFD8' }
}

// SQLite datetime('now') is UTC without a zone.
export function parseDbTime(s: string): Date {
  return new Date(s.replace(' ', 'T') + 'Z')
}

export function ago(s: string): string {
  const mins = Math.round((Date.now() - parseDbTime(s).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.round(mins / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export function greeting(): string {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.'
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
export const countWord = (n: number) => WORDS[n] ?? String(n)

export const isToday = (s: string | null) => !!s && parseDbTime(s).toDateString() === new Date().toDateString()

// "Error invoking remote method 'x': Error: message" -> "message"
export const cleanError = (e: unknown) =>
  String(e).replace(/^Error: /, '').replace(/^Error invoking remote method '[^']+': /, '').replace(/^Error: /, '')

// ---- The routine every task follows: plan, build, checks, review, ship ----


export type StepState = 'done' | 'cur' | 'todo' | 'bad'
export interface Step { key: string; label: string; sub: string; state: StepState; live: boolean }
export interface Routine { steps: Step[]; status: { label: string; color: string }; needsYou: boolean; running: boolean; ready: boolean }

const STEP_LABEL = ['Plan', 'Build', 'Checks', 'Review', 'Ship']

export function routineOf(t: Task, decisions: Decision[]): Routine {
  const open = decisions.find((d) => d.taskId === t.id && d.status === 'open')
  const needsYou = !!open
  const ready = t.status === 'done'
  const shipped = t.shipped?.state === 'shipped'
  const kept = t.shipped?.state === 'kept'
  const shippable = ready && !!t.branch?.startsWith('cc/') && !t.shipped
  let i: number
  if (ready) i = 4
  else if (t.stage === 'checking') i = 2
  else if (t.stage === 'reviewing') i = 3
  else if (t.stage === 'fixing') i = 1
  else if (open?.kind === 'plan') i = 0
  else if (t.plan || t.handover) i = 1
  else i = t.status === 'running' && !t.percent ? 0 : 1

  const halted = t.status === 'failed' || t.status === 'stopped'
  const running = t.status === 'running' || t.status === 'queued'
  const checksFailed = (t.checks ?? []).filter((c) => !c.ok).length

  const doneSub = [
    t.plan ? (t.plan.autoApproved ? 'Went ahead · low risk' : 'Approved by you') : 'No plan needed',
    t.handover ? 'Handed over' : 'Done',
    t.checks?.length ? (checksFailed ? `${checksFailed} failed` : 'Passed') : 'No checks found',
    t.review ? (t.review.verdict === 'approve' ? 'Approved' : 'Changes requested') : 'Not needed',
    shipped ? (t.shipped?.prUrl ? 'Pull request open' : 'Pushed') : kept ? 'Kept local' : 'Done'
  ]
  const curSub = [
    open?.kind === 'plan' ? 'Waiting for you' : 'Writing the plan',
    t.stage === 'fixing' ? 'Fixing what was found' : open ? 'Waiting for your answer' : t.note ?? 'Working',
    'Running the checks',
    'Second engineer reviewing',
    shippable ? 'Ready for you to ship' : 'Finished'
  ]

  const steps: Step[] = STEP_LABEL.map((label, k) => {
    let state: StepState = k < i ? 'done' : k === i ? 'cur' : 'todo'
    if (ready && k === 4) state = shippable ? 'cur' : 'done'
    if (k === i && halted) state = 'bad'
    const sub =
      state === 'done' ? doneSub[k]
      : state === 'cur' ? (t.status === 'queued' ? 'Waiting for a free agent' : curSub[k])
      : state === 'bad' ? (t.status === 'failed' ? 'Stopped with a problem' : 'Stopped')
      : k === 3 ? 'Only if risky or large' : 'Not yet'
    return { key: label.toLowerCase(), label, sub, state, live: state === 'cur' && t.status === 'running' && !needsYou }
  })

  let status: Routine['status']
  if (needsYou) status = { label: 'Needs you', color: 'var(--amber)' }
  else if (t.status === 'failed') status = { label: 'Needs a look', color: 'var(--red)' }
  else if (t.status === 'stopped') status = { label: 'Stopped', color: 'var(--muted)' }
  else if (t.status === 'queued') status = { label: 'Queued', color: 'var(--muted)' }
  else if (ready) status = shippable ? { label: 'Ready to ship', color: 'var(--accent)' } : shipped ? { label: 'Shipped', color: 'var(--muted)' } : { label: 'Done', color: 'var(--muted)' }
  else status = { label: ['Planning', t.stage === 'fixing' ? 'Fixing' : 'Building', 'Checking', 'In review', ''][i], color: 'var(--ink)' }

  return { steps, status, needsYou, running: running && !needsYou, ready: shippable }
}

export const projectOf = (projects: Project[], t: Task) => projects.find((p) => p.id === t.projectId)

export const byRecent = (a: Task, b: Task) => b.updatedAt.localeCompare(a.updatedAt)
