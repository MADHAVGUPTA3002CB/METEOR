import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Engine, EngineEvent } from './engine/types'
import type { CheckResult, Store, Task } from './store'

const run = promisify(execFile)

type QueueItem =
  | { taskId: string; kind: 'start' }
  | { taskId: string; kind: 'resume'; message: string }
  | { taskId: string; kind: 'review' } // a fresh reviewer session for this task's change

const REVIEW_SUFFIX = '::review'
export const reviewEngineId = (taskId: string) => taskId + REVIEW_SUFFIX
export const realTaskId = (engineId: string) => (engineId.endsWith(REVIEW_SUFFIX) ? engineId.slice(0, -REVIEW_SUFFIX.length) : engineId)
const isReviewId = (engineId: string) => engineId.endsWith(REVIEW_SUFFIX)

const MAX_CHECK_FIX_ROUNDS = 1
const MAX_TOTAL_FIX_ROUNDS = 2

export interface OrchestratorOptions {
  workRoot: string // where worktrees and scratch workspaces live
  maxAgents: () => number
  onActivityChange: (running: number) => void
  // Runs after the workspace is ready and before the agent starts (repo index, briefing).
  beforeLaunch?: (task: Task) => Promise<void>
  // The senior routine after the agent hands over.
  runChecks?: (task: Task) => Promise<CheckResult[]>
  reviewPrompt?: (task: Task) => Promise<string | null> // null: nothing to review
  changedLines?: (task: Task) => Promise<number>
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'task'

export class Orchestrator {
  private queue: QueueItem[] = []
  private running = new Set<string>()
  private stopRequested = new Set<string>()
  private lastResult = new Map<string, { isError: boolean; text?: string }>()

  constructor(
    private store: Store,
    private engine: Engine,
    private opts: OrchestratorOptions
  ) {
    engine.onEvent((e) => this.onEngineEvent(e))
  }

  get runningCount(): number {
    return this.running.size
  }

  startTask(taskId: string): void {
    this.enqueue({ taskId, kind: 'start' })
  }

  resumeTask(taskId: string, message: string): void {
    const t = this.store.getTask(taskId)
    if (!t?.sessionId) return this.enqueue({ taskId, kind: 'start' })
    this.enqueue({ taskId, kind: 'resume', message })
  }

  // Called after the person decides. Resumes the agent once all its questions are answered.
  deliverAnswers(taskId: string): void {
    if (this.store.openDecisionsFor(taskId).length) return
    if (this.running.has(taskId) || this.queue.some((q) => q.taskId === taskId)) return
    const answers = this.store.undeliveredAnswers(taskId)
    if (!answers.length) return
    const plans = answers.filter((d) => d.kind === 'plan')
    const questions = answers.filter((d) => d.kind !== 'plan')
    const parts: string[] = []
    for (const d of plans) {
      parts.push(
        d.choice === 0
          ? `Your plan was approved.${d.note ? ` Their note: ${d.note}` : ''} Go ahead.`
          : `The person wants changes to your plan: ${d.note || '(no details given; make it smaller and safer)'}\n` +
              'Revise the plan and submit it again with submit_plan. Do not change files until it is approved.'
      )
    }
    if (questions.length) {
      const lines = questions.map((d) => `- ${d.question}\n  Answer: ${d.options[d.choice!].label}${d.note ? `\n  Their note: ${d.note}` : ''}`)
      parts.push(`The person answered your question${questions.length > 1 ? 's' : ''}:\n${lines.join('\n')}\n\nContinue the task with these decisions.`)
    }
    const message = parts.join('\n\n')
    this.store.markDelivered(answers.map((d) => d.id))
    this.resumeTask(taskId, message)
  }

  stopTask(taskId: string): void {
    const queued = this.queue.findIndex((q) => q.taskId === taskId)
    if (queued >= 0) {
      this.queue.splice(queued, 1)
      this.store.updateTask(taskId, { status: 'stopped', stage: null, note: 'Stopped before it started.' })
      return
    }
    for (const id of [taskId, reviewEngineId(taskId)]) {
      if (this.running.has(id)) {
        this.stopRequested.add(id)
        this.engine.stop(id)
      }
    }
  }

  stopAll(): void {
    this.queue = []
    for (const id of this.running) this.stopRequested.add(id)
    this.engine.stopAll()
  }

  private enqueue(item: QueueItem): void {
    const busy = this.running.has(item.taskId) || this.running.has(reviewEngineId(item.taskId))
    if (busy || this.queue.some((q) => q.taskId === item.taskId)) return
    this.queue.push(item)
    if (item.kind === 'review') {
      this.store.updateTask(item.taskId, { status: 'running', stage: 'reviewing', note: 'Waiting for a reviewer' })
    } else {
      this.store.updateTask(item.taskId, {
        status: 'queued',
        note: this.running.size >= this.opts.maxAgents() ? 'Queued: waiting for a free agent slot' : 'Starting…'
      })
    }
    this.pump()
  }

  pump(): void {
    while (this.running.size < this.opts.maxAgents() && this.queue.length) {
      const item = this.queue.shift()!
      this.launch(item).catch((err) => {
        this.running.delete(item.kind === 'review' ? reviewEngineId(item.taskId) : item.taskId)
        this.store.updateTask(item.taskId, { status: 'failed', stage: null, note: `Could not start: ${String(err).slice(0, 180)}` })
        this.opts.onActivityChange(this.running.size)
        this.pump()
      })
    }
  }

  private async launch(item: QueueItem): Promise<void> {
    const task = this.store.getTask(item.taskId)
    if (!task) return
    if (item.kind === 'review') return this.launchReview(task)
    this.running.add(task.id)
    this.opts.onActivityChange(this.running.size)
    const cwd = await this.prepareWorkspace(task)
    if (this.opts.beforeLaunch) {
      this.store.updateTask(task.id, { status: 'running', note: 'Reading the repo…' })
      await this.opts.beforeLaunch(this.store.getTask(task.id) ?? task).catch((err) => console.error('beforeLaunch failed:', err))
    }
    this.store.updateTask(task.id, { status: 'running', note: item.kind === 'resume' ? 'Resuming…' : 'Starting…' })
    if (item.kind === 'start') {
      this.store.updateTask(task.id, { stage: 'work' })
      const project = this.store.getProject(task.projectId)
      const goal = project?.goal ? `\n\nProject goal: ${project.goal}` : ''
      this.engine.start({ taskId: task.id, cwd, prompt: `${task.prompt ?? task.title}${goal}` })
    } else {
      this.engine.resume({ taskId: task.id, cwd, sessionId: task.sessionId!, message: item.message })
    }
  }

  // One git worktree + branch per task, so parallel agents never share files.
  private async prepareWorkspace(task: Task): Promise<string> {
    if (task.worktree && existsSync(task.worktree)) return task.worktree
    const project = this.store.getProject(task.projectId)
    if (!project) throw new Error('Project not found')

    if (!project.repoPath) {
      const dir = join(this.opts.workRoot, 'workspaces', project.id)
      mkdirSync(dir, { recursive: true })
      this.store.updateTask(task.id, { worktree: dir })
      return dir
    }
    if (!existsSync(project.repoPath)) throw new Error(`Folder not found: ${project.repoPath}`)

    let isGit = false
    try {
      const { stdout } = await run('git', ['-C', project.repoPath, 'rev-parse', '--is-inside-work-tree'])
      isGit = stdout.trim() === 'true'
    } catch {
      isGit = false
    }
    if (!isGit) {
      // Not a git repo: work in the folder itself.
      this.store.updateTask(task.id, { worktree: project.repoPath })
      return project.repoPath
    }

    const branch = `cc/${slug(task.title)}-${task.id.slice(0, 6)}`
    const dir = join(this.opts.workRoot, 'worktrees', project.id, task.id.slice(0, 8))
    mkdirSync(join(this.opts.workRoot, 'worktrees', project.id), { recursive: true })
    await run('git', ['-C', project.repoPath, 'worktree', 'add', '-b', branch, dir])
    const base = await run('git', ['-C', dir, 'rev-parse', 'HEAD']).then((r) => r.stdout.trim(), () => null)
    this.store.updateTask(task.id, { worktree: dir, branch, baseCommit: base })
    return dir
  }

  private onEngineEvent(e: EngineEvent): void {
    if (isReviewId(e.taskId)) return this.onReviewEvent(e)
    switch (e.type) {
      case 'raw': {
        this.store.logEvent(e.taskId, e.line)
        // Our MCP tools write to the database from another process; refresh when they run.
        if (e.line.includes('mcp__cc__') || e.line.includes('"tool_result"')) this.store.changed()
        break
      }
      case 'started':
        this.store.updateTask(e.taskId, { sessionId: e.sessionId, status: 'running' })
        break
      case 'rate_limited': {
        const when = e.resetsAt ? new Date(e.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null
        this.store.updateTask(e.taskId, { note: when ? `Paused by your plan's usage limit until ${when}` : 'Paused by a rate limit, retrying…' })
        break
      }
      case 'finished':
        this.lastResult.set(e.taskId, { isError: e.isError, text: e.result })
        this.store.updateTask(e.taskId, { sessionId: e.sessionId })
        break
      case 'exited':
        this.finalize(e.taskId, e.code)
        break
    }
  }

  private onReviewEvent(e: EngineEvent): void {
    const taskId = realTaskId(e.taskId)
    if (e.type === 'raw') {
      this.store.logEvent(taskId, e.line)
      if (e.line.includes('mcp__cc__')) this.store.changed()
    } else if (e.type === 'exited') {
      this.running.delete(e.taskId)
      const stopped = this.stopRequested.delete(e.taskId)
      this.opts.onActivityChange(this.running.size)
      if (stopped) this.store.updateTask(taskId, { status: 'stopped', stage: null, note: 'Review stopped by you.' })
      else this.afterReview(taskId).catch((err) => this.markDone(taskId, `Review failed: ${String(err).slice(0, 120)}`))
      this.pump()
    }
  }

  private async launchReview(task: Task): Promise<void> {
    const prompt = this.opts.reviewPrompt ? await this.opts.reviewPrompt(task) : null
    if (!prompt) return this.markDone(task.id)
    const id = reviewEngineId(task.id)
    this.running.add(id)
    this.opts.onActivityChange(this.running.size)
    this.store.logEvent(task.id, JSON.stringify({ type: 'cc_marker', text: 'A second engineer started reviewing the change' }))
    this.store.updateTask(task.id, { status: 'running', stage: 'reviewing', note: 'A second engineer is reviewing the change' })
    this.engine.start({ taskId: id, cwd: task.worktree!, prompt })
  }

  // After the agent hands over: run the checks, send failures back once, then review if needed.
  private async afterWork(taskId: string, summary: string | undefined): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task) return
    let checks: CheckResult[] = []
    if (this.opts.runChecks && task.worktree) {
      this.store.updateTask(taskId, { status: 'running', stage: 'checking', note: "Running the project's checks" })
      this.store.logEvent(taskId, JSON.stringify({ type: 'cc_marker', text: "Command Center is running the project's checks" }))
      checks = await this.opts.runChecks(task)
      this.store.updateTask(taskId, { checks })
      for (const c of checks) this.store.logEvent(taskId, JSON.stringify({ type: 'cc_check', name: c.name, command: c.command, ok: c.ok, ms: c.ms }))
    }
    const failed = checks.filter((c) => !c.ok)
    const fresh = this.store.getTask(taskId)!
    if (failed.length && fresh.fixRounds < MAX_CHECK_FIX_ROUNDS) {
      this.store.updateTask(taskId, { stage: 'fixing', fixRounds: fresh.fixRounds + 1 })
      const detail = failed.map((c) => `### ${c.name}: \`${c.command}\`\n\`\`\`\n${c.output.slice(-2500)}\n\`\`\``).join('\n\n')
      this.resumeTask(
        taskId,
        `Command Center ran the project's checks on your work and ${failed.length === 1 ? 'one failed' : 'some failed'}:\n\n${detail}\n\n` +
          'Fix the cause and commit. If a failure comes from the environment and not from your change (for example a ' +
          'service that is not running here), do not hide it: explain it in finish_task. Then call finish_task again.'
      )
      return
    }
    // The engineer who did the work cannot waive the review: the higher of the plan's and the handover's
    // risk counts, and sensitive areas are always reviewed.
    const levels = ['low', 'medium', 'high']
    const maxRisk = Math.max(levels.indexOf(fresh.plan?.risk ?? 'low'), levels.indexOf(fresh.handover?.risk ?? 'low'), levels.indexOf(fresh.risk ?? 'low'))
    const sensitive = (fresh.plan?.areas ?? []).some((a) => ['payments', 'database', 'security'].includes(a))
    const risky = maxRisk >= 1 || sensitive || fresh.plan?.size === 'large'
    const big = this.opts.changedLines ? (await this.opts.changedLines(fresh)) > 200 : false
    if (!fresh.review && (risky || big) && this.opts.reviewPrompt) {
      this.enqueue({ taskId, kind: 'review' })
      return
    }
    this.markDone(taskId, undefined, summary)
  }

  private async afterReview(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task) return
    const review = task.review
    if (!review) return this.markDone(taskId, 'The reviewer did not report; check the change yourself.')
    const mustFix = review.findings.filter((f) => f.severity === 'must-fix')
    const shouldFix = review.findings.filter((f) => f.severity === 'should-fix')
    if (mustFix.length && task.fixRounds < MAX_TOTAL_FIX_ROUNDS) {
      this.store.updateTask(taskId, { stage: 'fixing', fixRounds: task.fixRounds + 1 })
      const list = (fs: typeof mustFix) => fs.map((f) => `- ${f.file ? `${f.file}: ` : ''}${f.issue}${f.suggestion ? `\n  Suggestion: ${f.suggestion}` : ''}`).join('\n')
      this.resumeTask(
        taskId,
        `A second engineer reviewed your change.\n\nMust fix:\n${list(mustFix)}` +
          (shouldFix.length ? `\n\nWorth fixing if quick and safe:\n${list(shouldFix)}` : '') +
          '\n\nFix these, run the checks, commit, and call finish_task again.'
      )
      return
    }
    this.markDone(taskId, mustFix.length ? `Reviewer still has ${mustFix.length} must-fix finding${mustFix.length > 1 ? 's' : ''}; look before shipping.` : undefined)
  }

  private markDone(taskId: string, warning?: string, fallbackSummary?: string): void {
    const task = this.store.getTask(taskId)
    const failing = (task?.checks ?? []).filter((c) => !c.ok).map((c) => c.name)
    const base = task?.handover?.summary || fallbackSummary || 'Finished'
    const notes = [failing.length ? `Checks failing: ${failing.join(', ')}.` : '', warning ?? ''].filter(Boolean).join(' ')
    this.store.updateTask(taskId, { status: 'done', stage: null, percent: 100, note: (notes ? `${notes} ` : '') + base.slice(0, 200) })
    this.opts.onActivityChange(this.running.size)
  }

  private finalize(taskId: string, code: number | null): void {
    this.running.delete(taskId)
    const result = this.lastResult.get(taskId)
    this.lastResult.delete(taskId)
    const summary = result?.text?.replace(/\s+/g, ' ').trim().slice(0, 220)

    if (this.stopRequested.delete(taskId)) {
      this.store.updateTask(taskId, { status: 'stopped', stage: null, note: 'Stopped by you. Resume to continue.' })
    } else if (this.store.openDecisionsFor(taskId).length) {
      this.store.updateTask(taskId, { status: 'waiting' })
    } else if (this.store.undeliveredAnswers(taskId).length) {
      // Answered while the agent was still finishing its turn: send the answers now.
      this.opts.onActivityChange(this.running.size)
      this.deliverAnswers(taskId)
      this.pump()
      return
    } else if (!result || result.isError || code !== 0) {
      this.store.updateTask(taskId, { status: 'failed', stage: null, note: summary || `Agent exited with code ${code}` })
    } else {
      // Not done yet: Command Center checks the work first.
      this.opts.onActivityChange(this.running.size)
      this.afterWork(taskId, summary).catch((err) => this.markDone(taskId, `Checks could not run: ${String(err).slice(0, 120)}`, summary))
      this.pump()
      return
    }
    this.opts.onActivityChange(this.running.size)
    this.pump()
  }
}
