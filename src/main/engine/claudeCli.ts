import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Engine, EngineEvent, EngineStatus, ResumeTaskInput, StartTaskInput } from './types'

const run = promisify(execFile)

// An app opened from Finder does not get the terminal's PATH, so look in the
// usual install locations first, then ask a login shell.
export async function findClaude(): Promise<string | undefined> {
  const candidates = [
    join(homedir(), '.local/bin/claude'),
    join(homedir(), '.claude/local/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ]
  for (const c of candidates) if (existsSync(c)) return c
  try {
    const { stdout } = await run('/bin/zsh', ['-lc', 'command -v claude'], { timeout: 5000 })
    const p = stdout.trim()
    return p && existsSync(p) ? p : undefined
  } catch {
    return undefined
  }
}

export async function checkClaude(): Promise<EngineStatus> {
  const binary = await findClaude()
  if (!binary) return { ok: false, error: 'Claude Code not found. Install it, then sign in with `claude`.' }
  try {
    const { stdout } = await run(binary, ['--version'], { timeout: 10000 })
    return { ok: true, binary, version: stdout.trim() }
  } catch (err) {
    return { ok: false, binary, error: String(err) }
  }
}

// The PATH a login shell would have, so agents can run npm, git, python and the like.
export async function loginShellPath(): Promise<string> {
  try {
    const { stdout } = await run('/bin/zsh', ['-lc', 'printf %s "$PATH"'], { timeout: 5000 })
    if (stdout.trim()) return stdout.trim()
  } catch {
    /* fall through */
  }
  return process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'
}

export interface ClaudeCliOptions {
  binary: string
  path: string
  promptFileFor: (taskId: string) => string // rules + project briefing for this task
  // Inline JSON for --mcp-config, built per task so the tools know which task they belong to.
  mcpConfigFor: (taskId: string) => string
  allowedToolsFor: (taskId: string) => string[]
  disallowedToolsFor: (taskId: string) => string[]
  // Inline JSON for --settings (e.g. extensions switched on for this run), or null.
  settingsFor?: (taskId: string) => string | null
  // Final say over the child's environment, e.g. adding or removing ANTHROPIC_API_KEY.
  buildEnv: (base: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
}

// One `claude -p` process per running task. Never --bare: bare mode ignores the claude.ai login.
export class ClaudeCliEngine implements Engine {
  readonly name = 'Claude Code CLI'
  private procs = new Map<string, ChildProcess>()
  private listeners = new Set<(e: EngineEvent) => void>()

  constructor(private opts: ClaudeCliOptions) {}

  check(): Promise<EngineStatus> {
    return checkClaude()
  }

  onEvent(listener: (e: EngineEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  isRunning(taskId: string): boolean {
    return this.procs.has(taskId)
  }

  start({ taskId, prompt, cwd }: StartTaskInput): void {
    this.spawn(taskId, cwd, ['-p', prompt])
  }

  resume({ taskId, sessionId, message, cwd }: ResumeTaskInput & { cwd: string }): void {
    this.spawn(taskId, cwd, ['-p', message, '--resume', sessionId])
  }

  stop(taskId: string): void {
    // SIGINT ends the turn cleanly; SIGTERM would leave it unfinished.
    this.procs.get(taskId)?.kill('SIGINT')
  }

  stopAll(): void {
    for (const id of this.procs.keys()) this.stop(id)
  }

  private emit(e: EngineEvent): void {
    for (const fn of this.listeners) fn(e)
  }

  private spawn(taskId: string, cwd: string, head: string[]): void {
    if (this.procs.has(taskId)) throw new Error('Task is already running')
    const args = [
      ...head,
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      '--append-system-prompt-file', this.opts.promptFileFor(taskId),
      '--mcp-config', this.opts.mcpConfigFor(taskId),
      '--allowedTools', this.opts.allowedToolsFor(taskId).join(','),
      '--disallowedTools', this.opts.disallowedToolsFor(taskId).join(',')
    ]
    const extra = this.opts.settingsFor?.(taskId)
    if (extra) args.push('--settings', extra)
    const child = spawn(this.opts.binary, args, {
      cwd,
      env: this.opts.buildEnv({ ...process.env, PATH: this.opts.path }),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.procs.set(taskId, child)

    let buf = ''
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line) this.handleLine(taskId, line)
      }
    })
    let stderr = ''
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', (c: string) => {
      stderr = (stderr + c).slice(-4000)
    })
    child.on('error', (err) => {
      this.emit({ type: 'raw', taskId, line: JSON.stringify({ type: 'cc_error', message: String(err) }) })
    })
    child.on('close', (code) => {
      if (buf.trim()) this.handleLine(taskId, buf.trim())
      this.procs.delete(taskId)
      if (code !== 0 && stderr.trim()) {
        this.emit({ type: 'raw', taskId, line: JSON.stringify({ type: 'cc_stderr', text: stderr.trim() }) })
      }
      this.emit({ type: 'exited', taskId, code })
    })
  }

  private handleLine(taskId: string, line: string): void {
    this.emit({ type: 'raw', taskId, line })
    let e: Record<string, unknown>
    try {
      e = JSON.parse(line)
    } catch {
      return
    }
    if (e.type === 'system' && e.subtype === 'init') {
      this.emit({ type: 'started', taskId, sessionId: String(e.session_id), model: e.model as string | undefined })
    } else if (e.type === 'system' && e.subtype === 'api_retry') {
      const ul = e.usage_limit as { resets_at?: number } | undefined
      if (ul || e.error === 'rate_limit') this.emit({ type: 'rate_limited', taskId, resetsAt: ul?.resets_at })
    } else if (e.type === 'result') {
      this.emit({
        type: 'finished',
        taskId,
        sessionId: String(e.session_id),
        isError: Boolean(e.is_error),
        result: typeof e.result === 'string' ? e.result : undefined
      })
    }
  }
}
