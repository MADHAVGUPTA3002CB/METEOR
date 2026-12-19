// Phase 6, the senior-engineer routine: Command Center checks the work itself, and a fresh
// reviewer looks at riskier changes. Nothing here trusts the agent's own claims.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CheckResult, Project, Task } from './store'

const run = promisify(execFile)
const CHECK_TIMEOUT_MS = 15 * 60 * 1000
const OUTPUT_TAIL = 6000

function runCommand(cmd: string, cwd: string, path: string): Promise<{ ok: boolean; ms: number; output: string }> {
  return new Promise((resolve) => {
    const started = Date.now()
    // A login-like shell so the project's tools (cargo, cabal, nvm…) are found; own process group so a
    // timeout can stop everything the command started.
    const child = spawn('/bin/zsh', ['-c', cmd], {
      cwd,
      env: { ...process.env, PATH: path, CI: '1', FORCE_COLOR: '0', ELECTRON_RUN_AS_NODE: undefined },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let out = ''
    const take = (c: Buffer) => {
      out += c.toString('utf8')
      if (out.length > OUTPUT_TAIL * 4) out = out.slice(-OUTPUT_TAIL * 2)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }, CHECK_TIMEOUT_MS)
    child.on('close', (code) => {
      clearTimeout(timer)
      const tail = out.slice(-OUTPUT_TAIL).trim()
      resolve({ ok: code === 0 && !timedOut, ms: Date.now() - started, output: timedOut ? `${tail}\n(stopped after 15 minutes)` : tail })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, ms: Date.now() - started, output: String(err) })
    })
  })
}

// Runs the project's typecheck, lint and tests (or build, if there is nothing else) in the task's folder.
export async function runChecks(task: Task, commands: Partial<Record<string, string>>, path: string): Promise<CheckResult[]> {
  const cwd = task.worktree
  if (!cwd || !existsSync(cwd)) return []
  const plan: { name: string; command: string }[] = []
  const pick = (k: string, name: string) => commands[k] && plan.push({ name, command: commands[k]! })
  pick('typecheck', 'Typecheck')
  pick('lint', 'Lint')
  pick('test', 'Tests')
  if (!plan.length) pick('build', 'Build')
  if (!plan.length) return []

  const results: CheckResult[] = []
  // A fresh worktree has no installed JavaScript packages; install them first, or every check fails.
  if (commands.install && existsSync(join(cwd, 'package.json')) && !existsSync(join(cwd, 'node_modules'))) {
    // Install without touching lockfiles, so checking never leaves changes behind.
    const pm = commands.install.split(' ')[0]
    const install =
      pm === 'npm'
        ? existsSync(join(cwd, 'package-lock.json')) ? 'npm ci' : 'npm install --no-package-lock'
        : `${pm} install --frozen-lockfile`
    const r = await runCommand(install, cwd, path)
    if (!r.ok) return [{ name: 'Install dependencies', command: install, ...r }]
  }
  for (const c of plan) results.push({ ...c, ...(await runCommand(c.command, cwd, path)) })
  return results
}

async function git(cwd: string, args: string[]): Promise<string> {
  const r = await run('git', ['-C', cwd, ...args], { maxBuffer: 64 * 1024 * 1024 })
  return r.stdout
}

// What the change is measured against: where the task branch started, or HEAD for work in place.
async function baseOf(task: Task): Promise<string | null> {
  if (!task.worktree || !existsSync(task.worktree)) return null
  try {
    await git(task.worktree, ['rev-parse', '--git-dir'])
  } catch {
    return null
  }
  if (task.baseCommit) return task.baseCommit
  if (task.branch?.startsWith('cc/')) {
    for (const main of ['main', 'master', 'develop']) {
      const mb = await git(task.worktree, ['merge-base', 'HEAD', main]).catch(() => '')
      if (mb.trim()) return mb.trim()
    }
  }
  return 'HEAD'
}

export async function changedLines(task: Task): Promise<number> {
  const base = await baseOf(task)
  if (!base) return 0
  const num = await git(task.worktree!, ['diff', '--numstat', base]).catch(() => '')
  return num.split('\n').reduce((n, l) => {
    const [a, d] = l.split('\t')
    return n + (Number(a) || 0) + (Number(d) || 0)
  }, 0)
}

export async function readDiff(task: Task): Promise<{ base: string; stat: string; diff: string; untracked: string[]; truncated: boolean } | null> {
  const base = await baseOf(task)
  if (!base) return null
  const cwd = task.worktree!
  const [stat, diff, untracked] = await Promise.all([
    git(cwd, ['diff', '--stat', base]).catch(() => ''),
    git(cwd, ['diff', '--no-color', base]).catch(() => ''),
    git(cwd, ['ls-files', '--others', '--exclude-standard']).catch(() => '')
  ])
  const max = 400_000
  return { base: base.slice(0, 10), stat: stat.replace(/\s+$/, ''), diff: diff.slice(0, max), untracked: untracked.split('\n').filter(Boolean), truncated: diff.length > max }
}

export async function reviewPrompt(task: Task, project: Project | null): Promise<string | null> {
  const base = await baseOf(task)
  if (!base) return null
  const stat = (await git(task.worktree!, ['diff', '--stat', base]).catch(() => '')).trim()
  if (!stat) return null
  const plan = task.plan
  const h = task.handover
  return [
    `Review this change${project ? ` in the project "${project.name}"` : ''}.`,
    `The task the engineer was given:\n${task.prompt ?? task.title}`,
    plan ? `Their plan (${plan.size}, ${plan.risk} risk; areas: ${plan.areas.join(', ') || 'none'}):\n${plan.summary}\nRisks they named: ${plan.risks.join('; ') || 'none'}\nTest plan: ${plan.testPlan}` : '',
    h ? `Their handover:\n${h.summary}\nRisks they say remain: ${h.risksRemaining.join('; ') || 'none'}` : '',
    task.checks?.length ? `Command Center ran: ${task.checks.map((c) => `${c.name} ${c.ok ? 'passed' : 'FAILED'}`).join(', ')}.` : '',
    `The change is everything since ${base === 'HEAD' ? 'the last commit (uncommitted work)' : `commit ${base.slice(0, 10)}`}. See it with:\n  git diff ${base}\nFiles changed:\n${stat}`,
    'Review it as described in your instructions, then call report_review once.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

export const REVIEWER_RULES = `# Reviewing inside Command Center

You are a senior engineer doing an independent code review of another engineer's change. You did
not write it. You cannot edit files or commit: you read, run checks if useful, and report.

Check, in this order:
1. Correctness: does it do what the task asked, including edge cases and error paths?
2. Completeness: run related_files on each changed file. Were callers, tests, types, docs, config
   or migrations that must change with it left out?
3. Tests: do the tests really prove the new behaviour, or only pass? Is anything important untested?
4. Risk areas: public APIs (backward compatibility), database (migration, rollback, locking),
   money (no floats, idempotency, retries, audit, no card data or secrets in logs), security
   (input validation, authorisation, secrets), performance and concurrency.
5. Fit: does it follow the patterns and style already used in this codebase? Any leftover debug code?

Severity:
- must-fix: a real bug, broken or missing behaviour, a required change left out, or a security,
  data or money risk. Only these block the work.
- should-fix: clearly better, low effort, but not wrong as it is.
- nit: taste. Use sparingly.
Be specific: name the file and what to change. Do not invent problems; an approval with no findings is
a good outcome when the change is sound. Finish by calling report_review exactly once.
`
