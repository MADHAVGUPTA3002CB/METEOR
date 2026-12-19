import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Engine, EngineEvent } from './engine/types'
import type { Store, Task } from './store'

const run = promisify(execFile)

type QueueItem = { taskId: string; kind: 'start' } | { taskId: string; kind: 'resume'; message: string }

export interface OrchestratorOptions {
  workRoot: string // where worktrees and scratch workspaces live
  maxAgents: () => number
  onActivityChange: (running: number) => void
  // Runs after the workspace is ready and before the agent starts (repo index, briefing).
  beforeLaunch?: (task: Task) => Promise<void>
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
    const lines = answers.map((d) => `- ${d.question}\n  Answer: ${d.options[d.choice!].label}`)
    const message =
      `The person answered your question${answers.length > 1 ? 's' : ''}:\n${lines.join('\n')}\n\n` +
      'Continue the task with these decisions.'
    this.store.markDelivered(answers.map((d) => d.id))
    this.resumeTask(taskId, message)
  }

  stopTask(taskId: string): void {
    const queued = this.queue.findIndex((q) => q.taskId === taskId)
    if (queued >= 0) {
      this.queue.splice(queued, 1)
      this.store.updateTask(taskId, { status: 'stopped', note: 'Stopped before it started.' })
      return
    }
    if (this.running.has(taskId)) {
      this.stopRequested.add(taskId)
      this.engine.stop(taskId)
    }
  }

  stopAll(): void {
    this.queue = []
    for (const id of this.running) this.stopRequested.add(id)
    this.engine.stopAll()
  }

  private enqueue(item: QueueItem): void {
    if (this.running.has(item.taskId) || this.queue.some((q) => q.taskId === item.taskId)) return
    this.queue.push(item)
    this.store.updateTask(item.taskId, {
      status: 'queued',
      note: this.running.size >= this.opts.maxAgents() ? 'Queued: waiting for a free agent slot' : 'Starting…'
    })
    this.pump()
  }

  pump(): void {
    while (this.running.size < this.opts.maxAgents() && this.queue.length) {
      const item = this.queue.shift()!
      this.launch(item).catch((err) => {
        this.running.delete(item.taskId)
        this.store.updateTask(item.taskId, { status: 'failed', note: `Could not start: ${String(err).slice(0, 180)}` })
        this.opts.onActivityChange(this.running.size)
        this.pump()
      })
    }
  }

  private async launch(item: QueueItem): Promise<void> {
    const task = this.store.getTask(item.taskId)
    if (!task) return
    this.running.add(task.id)
    this.opts.onActivityChange(this.running.size)
    const cwd = await this.prepareWorkspace(task)
    if (this.opts.beforeLaunch) {
      this.store.updateTask(task.id, { status: 'running', note: 'Reading the repo…' })
      await this.opts.beforeLaunch(this.store.getTask(task.id) ?? task).catch((err) => console.error('beforeLaunch failed:', err))
    }
    this.store.updateTask(task.id, { status: 'running', note: item.kind === 'resume' ? 'Resuming…' : 'Starting…' })
    if (item.kind === 'start') {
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
    this.store.updateTask(task.id, { worktree: dir, branch })
    return dir
  }

  private onEngineEvent(e: EngineEvent): void {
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

  private finalize(taskId: string, code: number | null): void {
    this.running.delete(taskId)
    const result = this.lastResult.get(taskId)
    this.lastResult.delete(taskId)
    const summary = result?.text?.replace(/\s+/g, ' ').trim().slice(0, 220)

    if (this.stopRequested.delete(taskId)) {
      this.store.updateTask(taskId, { status: 'stopped', note: 'Stopped by you. Resume to continue.' })
    } else if (this.store.openDecisionsFor(taskId).length) {
      this.store.updateTask(taskId, { status: 'waiting' })
    } else if (this.store.undeliveredAnswers(taskId).length) {
      // Answered while the agent was still finishing its turn: send the answers now.
      this.opts.onActivityChange(this.running.size)
      this.deliverAnswers(taskId)
      this.pump()
      return
    } else if (!result || result.isError || code !== 0) {
      this.store.updateTask(taskId, { status: 'failed', note: summary || `Agent exited with code ${code}` })
    } else {
      this.store.updateTask(taskId, { status: 'done', percent: 100, note: summary || 'Finished' })
    }
    this.opts.onActivityChange(this.running.size)
    this.pump()
  }
}
