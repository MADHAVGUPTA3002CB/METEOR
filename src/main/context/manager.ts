// Keeps each project's repo index fresh and writes each task's briefing for the agent.
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Project, Store, Task } from '../store'
import { allowedForTools } from './profile'
import { renderOverview, type RepoIndex } from './shared'

const run = promisify(execFile)
const REBUILD_NON_GIT_MS = 60 * 60 * 1000

export interface ContextSummary {
  status: 'none' | 'building' | 'ready' | 'failed'
  builtAt?: number
  files?: number
  languages?: string[]
  frameworks?: string[]
  commands?: Record<string, string>
  agentDocs?: string[]
  error?: string
}

export class ContextManager {
  private building = new Map<string, Promise<RepoIndex | null>>()
  private failed = new Map<string, string>()

  constructor(
    private opts: { dir: string; promptsDir: string; indexerScript: string; rules: () => string; store: Store; onChange: () => void }
  ) {
    mkdirSync(opts.dir, { recursive: true })
    mkdirSync(opts.promptsDir, { recursive: true })
  }

  fileFor(projectId: string) {
    return join(this.opts.dir, `${projectId}.json`)
  }

  load(projectId: string): RepoIndex | null {
    const f = this.fileFor(projectId)
    if (!existsSync(f)) return null
    try {
      return JSON.parse(readFileSync(f, 'utf8'))
    } catch {
      return null
    }
  }

  summary(projectId: string): ContextSummary {
    if (this.building.has(projectId)) return { status: 'building' }
    const ix = this.load(projectId)
    if (!ix) return this.failed.has(projectId) ? { status: 'failed', error: this.failed.get(projectId) } : { status: 'none' }
    return {
      status: 'ready',
      builtAt: ix.builtAt,
      files: ix.fileCount,
      languages: ix.profile.languages.slice(0, 4).map((l) => l.name),
      frameworks: ix.profile.frameworks.slice(0, 8),
      commands: ix.profile.commands as Record<string, string>,
      agentDocs: ix.profile.agentDocs
    }
  }

  // Rebuild when the repo moved to a new commit (or hourly for folders without git).
  async ensure(project: Project, force = false): Promise<RepoIndex | null> {
    if (!project.repoPath || !existsSync(project.repoPath)) return null
    const current = this.load(project.id)
    if (!force && current && current.root === project.repoPath) {
      const head = await run('git', ['-C', project.repoPath, 'rev-parse', 'HEAD']).then((r) => r.stdout.trim(), () => null)
      if (head ? head === current.head : Date.now() - current.builtAt < REBUILD_NON_GIT_MS) return current
    }
    const pending = this.building.get(project.id)
    if (pending) return pending
    const job = this.build(project).finally(() => {
      this.building.delete(project.id)
      this.opts.onChange()
    })
    this.building.set(project.id, job)
    this.opts.onChange()
    return job
  }

  private build(project: Project): Promise<RepoIndex | null> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [this.opts.indexerScript, project.repoPath!, this.fileFor(project.id)], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let out = ''
      child.stdout.on('data', (c) => (out += c))
      const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) {
          this.failed.delete(project.id)
          resolve(this.load(project.id))
        } else {
          this.failed.set(project.id, out.trim().slice(0, 300) || `Indexer stopped (${code ?? 'timeout'})`)
          resolve(this.load(project.id)) // an older index is better than none
        }
      })
    })
  }

  // Everything an agent should know before starting: rules, the project, the repo, past decisions.
  async prepareTask(task: Task): Promise<void> {
    const project = this.opts.store.getProject(task.projectId)
    const ix = project ? await this.ensure(project).catch(() => null) : null
    const parts = [this.opts.rules()]
    if (project) {
      parts.push(`# This project: ${project.name}${project.goal ? `\nGoal: ${project.goal}` : ''}`)
      if (ix) {
        parts.push(
          `## Repository briefing (from Command Center's index of ${project.repoPath}; your working folder is a copy of it)\n\n` +
            renderOverview(ix) +
            `\n\nFor more, use the repo tools: repo_map (central files, optionally under a folder), find_symbol ` +
            `(where something is defined), related_files (what a file imports, what imports it, and files that usually ` +
            `change together with it: check those before finishing), recent_changes (git history). Use them before ` +
            `editing unfamiliar code, and follow the patterns of the code around you.`
        )
      }
      const decided = this.opts.store
        .getState()
        .decisions.filter((d) => d.status === 'decided' && d.choice !== null && this.opts.store.getTask(d.taskId)?.projectId === project.id)
        .slice(-15)
      if (decided.length) {
        parts.push(
          '## Decisions already made in this project (respect them; do not ask again)\n' +
            decided.map((d) => `- ${d.question} → ${d.options[d.choice!]?.label ?? '?'}`).join('\n')
        )
      }
    }
    writeFileSync(this.promptFileFor(task.id), parts.join('\n\n'))
  }

  promptFileFor(taskId: string) {
    return join(this.opts.promptsDir, `${taskId}.md`)
  }

  allowedToolsFor(task: Task): string[] {
    const ix = this.load(task.projectId)
    return ix ? allowedForTools(ix.profile.tools) : []
  }
}
