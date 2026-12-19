// The engine layer: the rest of the app talks only to this interface.
// v1 implementation: the Claude Code CLI (`claude -p`) on the user's own login.
// Later: Agent SDK + API key, or company-provided Claude access, behind the same interface.

export interface StartTaskInput {
  taskId: string
  prompt: string
  cwd: string // the task's git worktree
}

export interface ResumeTaskInput {
  taskId: string
  sessionId: string
  message: string // e.g. "Decision: Flat monthly plan. Continue."
}

export type EngineEvent =
  | { type: 'started'; taskId: string; sessionId: string; model?: string }
  | { type: 'raw'; taskId: string; line: string } // every stream-json line, for the log
  | { type: 'rate_limited'; taskId: string; resetsAt?: number }
  | { type: 'finished'; taskId: string; sessionId: string; isError: boolean; result?: string }
  | { type: 'exited'; taskId: string; code: number | null }

export interface Engine {
  readonly name: string
  check(): Promise<EngineStatus>
  start(input: StartTaskInput): void
  resume(input: ResumeTaskInput & { cwd: string }): void
  stop(taskId: string): void
  stopAll(): void
  isRunning(taskId: string): boolean
  onEvent(listener: (e: EngineEvent) => void): () => void
}

export interface EngineStatus {
  ok: boolean
  binary?: string
  version?: string
  error?: string
}
