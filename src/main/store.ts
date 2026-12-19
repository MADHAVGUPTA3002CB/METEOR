import { randomUUID } from 'node:crypto'
import type { DB } from './db'

export type TaskStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

export interface Project {
  id: string
  name: string
  color: string
  repoPath: string | null
  goal: string | null
  isSample: boolean
  extensions: string[]
}

export interface Task {
  id: string
  projectId: string
  title: string
  status: TaskStatus
  note: string | null
  percent: number | null
  sessionId: string | null
  worktree: string | null
  branch: string | null
  prompt: string | null
  updatedAt: string
  stage: TaskStage | null
  risk: Risk | null
  plan: TaskPlan | null
  checks: CheckResult[] | null
  review: ReviewResult | null
  handover: Handover | null
  fixRounds: number
  baseCommit: string | null
  shipped: Shipped | null
}

// What happened when the person shipped the task (or chose to keep it local).
export interface Shipped {
  state: 'shipped' | 'kept'
  at: string
  branch?: string
  target?: string
  provider?: string
  prUrl?: string | null
  openedInBrowser?: boolean
}

export type TaskStage = 'work' | 'checking' | 'reviewing' | 'fixing'
export type Risk = 'low' | 'medium' | 'high'

export interface TaskPlan {
  summary: string
  steps: string[]
  files: string[]
  risks: string[]
  testPlan: string
  size: 'small' | 'medium' | 'large'
  risk: Risk
  areas: string[]
  autoApproved: boolean
}

export interface CheckResult {
  name: string
  command: string
  ok: boolean
  ms: number
  output: string // tail of the output
}

export interface ReviewFinding {
  severity: 'must-fix' | 'should-fix' | 'nit'
  file?: string
  issue: string
  suggestion?: string
}

export interface ReviewResult {
  verdict: 'approve' | 'changes'
  summary: string
  findings: ReviewFinding[]
}

export interface Handover {
  summary: string
  changes: { file: string; why: string }[]
  howToTest: string
  risk: Risk
  risksRemaining: string[]
  prTitle: string
  prDescription: string
}

export interface DecisionOption {
  label: string
  tradeoff: string
}

export interface Decision {
  id: string
  taskId: string
  sessionId: string | null
  question: string
  context: string | null
  options: DecisionOption[]
  recommended: number | null
  unblocks: string | null
  status: 'open' | 'decided' | 'cancelled'
  choice: number | null
  decidedAt: string | null
  delivered: boolean
  createdAt: string
  kind: 'question' | 'plan'
  note: string | null
}

export interface AppState {
  projects: Project[]
  tasks: Task[]
  decisions: Decision[]
}

export const PROJECT_COLORS = ['#3D6B8C', '#A0632B', '#4F7A52', '#7A5C8C', '#8C4A4A', '#4A6E7A']

type Row = Record<string, unknown>

const toProject = (r: Row): Project => ({
  id: r.id as string,
  name: r.name as string,
  color: r.color as string,
  repoPath: (r.repo_path as string) ?? null,
  goal: (r.goal as string) ?? null,
  isSample: (r.id as string).startsWith('sample-'),
  extensions: parseJson<string[]>(r.extensions) ?? []
})

const toTask = (r: Row): Task => ({
  id: r.id as string,
  projectId: r.project_id as string,
  title: r.title as string,
  status: r.status as TaskStatus,
  note: (r.note as string) ?? null,
  percent: (r.percent as number) ?? null,
  sessionId: (r.session_id as string) ?? null,
  worktree: (r.worktree as string) ?? null,
  branch: (r.branch as string) ?? null,
  prompt: (r.prompt as string) ?? null,
  updatedAt: r.updated_at as string,
  stage: (r.stage as TaskStage) ?? null,
  risk: (r.risk as Risk) ?? null,
  plan: parseJson(r.plan),
  checks: parseJson(r.checks),
  review: parseJson(r.review),
  handover: parseJson(r.handover),
  fixRounds: (r.fix_rounds as number) ?? 0,
  baseCommit: (r.base_commit as string) ?? null,
  shipped: parseJson<Shipped>(r.shipped)
})

function parseJson<T>(v: unknown): T | null {
  if (typeof v !== 'string' || !v) return null
  try {
    return JSON.parse(v) as T
  } catch {
    return null
  }
}

const toDecision = (r: Row): Decision => ({
  id: r.id as string,
  taskId: r.task_id as string,
  sessionId: (r.session_id as string) ?? null,
  question: r.question as string,
  context: (r.context as string) ?? null,
  options: JSON.parse(r.options as string) as DecisionOption[],
  recommended: (r.recommended as number) ?? null,
  unblocks: (r.unblocks as string) ?? null,
  status: r.status as Decision['status'],
  choice: (r.choice as number) ?? null,
  decidedAt: (r.decided_at as string) ?? null,
  delivered: Boolean(r.delivered),
  createdAt: r.created_at as string,
  kind: ((r.kind as string) === 'plan' ? 'plan' : 'question') as Decision['kind'],
  note: (r.note as string) ?? null
})

export class Store {
  private listeners = new Set<() => void>()

  constructor(private db: DB) {}

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  // Call after any write, including writes made by another process (the MCP server).
  changed(): void {
    for (const fn of this.listeners) fn()
  }

  getState(): AppState {
    return {
      projects: this.db.prepare('SELECT * FROM projects ORDER BY created_at').all().map((r) => toProject(r as Row)),
      tasks: this.db.prepare('SELECT * FROM tasks ORDER BY created_at').all().map((r) => toTask(r as Row)),
      decisions: this.db.prepare('SELECT * FROM decisions ORDER BY created_at').all().map((r) => toDecision(r as Row))
    }
  }

  getTask(id: string): Task | undefined {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return r ? toTask(r as Row) : undefined
  }

  getProject(id: string): Project | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
    return r ? toProject(r as Row) : undefined
  }

  getDecision(id: string): Decision | undefined {
    const r = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id)
    return r ? toDecision(r as Row) : undefined
  }

  openDecisionsFor(taskId: string): Decision[] {
    return this.db
      .prepare("SELECT * FROM decisions WHERE task_id = ? AND status = 'open'")
      .all(taskId)
      .map((r) => toDecision(r as Row))
  }

  createProject(input: { name: string; repoPath: string | null; goal?: string | null }): Project {
    const used = new Set(this.getState().projects.map((p) => p.color))
    const color = PROJECT_COLORS.find((c) => !used.has(c)) ?? PROJECT_COLORS[0]
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO projects (id, name, color, repo_path, goal) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.name, color, input.repoPath, input.goal ?? null)
    this.changed()
    return this.getProject(id)!
  }

  setProjectExtensions(id: string, extensions: string[]): void {
    this.db.prepare('UPDATE projects SET extensions = ? WHERE id = ?').run(JSON.stringify([...new Set(extensions)]), id)
    this.changed()
  }

  createTask(input: { projectId: string; title: string; prompt?: string }): Task {
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO tasks (id, project_id, title, prompt) VALUES (?, ?, ?, ?)')
      .run(id, input.projectId, input.title, input.prompt ?? input.title)
    this.changed()
    return this.getTask(id)!
  }

  updateTask(
    id: string,
    fields: Partial<
      Pick<Task, 'status' | 'note' | 'percent' | 'sessionId' | 'worktree' | 'branch' | 'stage' | 'risk' | 'plan' | 'checks' | 'review' | 'handover' | 'fixRounds' | 'baseCommit' | 'shipped'>
    >
  ): void {
    const cols: Record<string, string> = {
      status: 'status',
      note: 'note',
      percent: 'percent',
      sessionId: 'session_id',
      worktree: 'worktree',
      branch: 'branch',
      stage: 'stage',
      risk: 'risk',
      plan: 'plan',
      checks: 'checks',
      review: 'review',
      handover: 'handover',
      fixRounds: 'fix_rounds',
      baseCommit: 'base_commit',
      shipped: 'shipped'
    }
    const json = new Set(['plan', 'checks', 'review', 'handover', 'shipped'])
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue
      sets.push(`${cols[k]} = ?`)
      vals.push(json.has(k) && v !== null ? JSON.stringify(v) : v)
    }
    if (!sets.length) return
    this.db.prepare(`UPDATE tasks SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...vals, id)
    this.changed()
  }

  createDecision(
    input: Omit<Decision, 'id' | 'status' | 'choice' | 'decidedAt' | 'delivered' | 'createdAt' | 'kind' | 'note'> & { kind?: Decision['kind'] }
  ): Decision {
    const id = randomUUID()
    this.db
      .prepare(
        'INSERT INTO decisions (id, task_id, session_id, question, context, options, recommended, unblocks, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        id,
        input.taskId,
        input.sessionId,
        input.question,
        input.context,
        JSON.stringify(input.options),
        input.recommended,
        input.unblocks,
        input.kind ?? 'question'
      )
    this.changed()
    return this.getDecision(id)!
  }

  decide(id: string, choice: number, note?: string): Decision {
    const d = this.getDecision(id)
    if (!d) throw new Error('Decision not found')
    if (d.status !== 'open') throw new Error('Decision already closed')
    if (!Number.isInteger(choice) || choice < 0 || choice >= d.options.length) throw new Error('Invalid choice')
    this.db
      .prepare("UPDATE decisions SET status = 'decided', choice = ?, note = ?, decided_at = datetime('now') WHERE id = ?")
      .run(choice, note?.trim() ? note.trim().slice(0, 2000) : null, id)
    this.changed()
    return this.getDecision(id)!
  }

  // Decided answers the agent has not been told about yet.
  undeliveredAnswers(taskId: string): Decision[] {
    return this.db
      .prepare("SELECT * FROM decisions WHERE task_id = ? AND status = 'decided' AND delivered = 0 ORDER BY decided_at")
      .all(taskId)
      .map((r) => toDecision(r as Row))
  }

  markDelivered(ids: string[]): void {
    const st = this.db.prepare('UPDATE decisions SET delivered = 1 WHERE id = ?')
    for (const id of ids) st.run(id)
  }

  // After a crash or quit, nothing is really running any more.
  recoverInterrupted(): void {
    this.db
      .prepare(
        "UPDATE tasks SET status = 'stopped', note = 'Interrupted when the app closed. Resume to continue.' " +
          "WHERE status IN ('running','queued') AND id NOT LIKE 'sample-%'"
      )
      .run()
  }

  logEvent(taskId: string, raw: string): void {
    this.db.prepare('INSERT INTO events (task_id, raw) VALUES (?, ?)').run(taskId, raw)
  }

  recentEvents(taskId: string, limit = 200): string[] {
    return (
      this.db.prepare('SELECT raw FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?').all(taskId, limit) as { raw: string }[]
    )
      .map((r) => r.raw)
      .reverse()
  }

  hasSample(): boolean {
    return !!this.db.prepare("SELECT 1 FROM projects WHERE id LIKE 'sample-%' LIMIT 1").get()
  }

  clearSample(): void {
    this.db.prepare("DELETE FROM projects WHERE id LIKE 'sample-%'").run()
    this.changed()
  }

  loadSample(): void {
    if (this.hasSample()) return
    const tx = this.db.transaction(() => {
      const P = this.db.prepare('INSERT INTO projects (id, name, color, goal) VALUES (?, ?, ?, ?)')
      const T = this.db.prepare('INSERT INTO tasks (id, project_id, title, status, note) VALUES (?, ?, ?, ?, ?)')
      const D = this.db.prepare(
        'INSERT INTO decisions (id, task_id, question, context, options, recommended, unblocks) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      P.run('sample-saas', 'SaaS MVP (sample)', '#3D6B8C', 'Launch a first paid version')
      P.run('sample-office', 'Weekly report (sample)', '#A0632B', 'Automate the weekly office report')
      P.run('sample-research', 'Market scan (sample)', '#4F7A52', 'Understand competitors')
      T.run('sample-t1', 'sample-saas', 'Landing page', 'done', 'Deployed to preview')
      T.run('sample-t2', 'sample-saas', 'Sign-up and login', 'running', 'Building email login')
      T.run('sample-t3', 'sample-saas', 'Billing and checkout', 'waiting', 'Needs the pricing decision')
      T.run('sample-t4', 'sample-saas', 'Data model', 'waiting', 'Needs the database decision')
      T.run('sample-t5', 'sample-saas', 'Admin dashboard', 'queued', 'Starts after the data model')
      T.run('sample-o1', 'sample-office', 'Pull numbers from sources', 'done', 'Runs every Monday')
      T.run('sample-o2', 'sample-office', 'Draft and send report', 'waiting', 'Needs the delivery decision')
      T.run('sample-r1', 'sample-research', 'List competitors', 'done', 'Summary ready to read')
      T.run('sample-r2', 'sample-research', 'Deep dive', 'waiting', 'Needs a focus area')
      const opt = (a: [string, string][]) => JSON.stringify(a.map(([label, tradeoff]) => ({ label, tradeoff })))
      D.run('sample-d1', 'sample-t3', 'Which pricing model should we launch with?',
        'The billing agent built both options and needs one to wire into checkout.',
        opt([['Flat monthly plan', 'Simple to explain, ships this week'], ['Usage-based', 'Fairer at scale, needs metering first']]), 0, 'Billing and checkout')
      D.run('sample-d2', 'sample-t4', 'Managed Supabase, or self-hosted Postgres?',
        'This blocks the data model, and sign-up after it.',
        opt([['Supabase (managed)', 'Faster to start, less upkeep'], ['Self-hosted Postgres', 'More control, more to maintain']]), 0, 'Data model')
      D.run('sample-d3', 'sample-o2', 'Should the weekly report go out on its own, or wait for you?',
        'The draft is ready. This choice applies to every future week.',
        opt([['Hold for my review', 'Safer while you build trust'], ['Send automatically', 'No effort each week']]), 0, 'Draft and send report')
      D.run('sample-d4', 'sample-r2', 'Where should the research agent go deeper?',
        'The market scan is done. The option you skip is queued for later.',
        opt([['Competitor pricing pages', 'Feeds the pricing decision'], ['Onboarding flows', 'Feeds product design']]), 0, 'Deep dive')
    })
    tx()
    this.changed()
  }
}
