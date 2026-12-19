// Command Center tools for agents, served over MCP (JSON-RPC on stdio).
// Claude Code starts this per task via --mcp-config, with ELECTRON_RUN_AS_NODE=1,
// CC_DB (the app's SQLite file) and CC_TASK_ID. It writes to the database; the app
// notices through the agent's stream and refreshes.
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { findSymbols, renderMap, type RepoIndex } from '../context/shared'
import { createInterface } from 'node:readline'

const DB_FILE = process.env.CC_DB
const TASK_ID = process.env.CC_TASK_ID
if (!DB_FILE || !TASK_ID) {
  process.stderr.write('cc-mcp: CC_DB and CC_TASK_ID are required\n')
  process.exit(1)
}

const db = new Database(DB_FILE)
db.pragma('busy_timeout = 5000')
db.pragma('foreign_keys = ON')

const TOOLS = [
  {
    name: 'request_decision',
    description:
      'Ask the person for a business decision you should not make yourself (pricing, vendors, scope, ' +
      'anything sent outside the company, shipping or pushing code, spending money, irreversible actions). ' +
      'Give 2-4 concrete options with their tradeoffs and say which you recommend. After calling this, ' +
      'do not do work that depends on the answer: finish any independent step, then end your turn with a ' +
      'short summary. You will be resumed with the answer.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'One clear question, in plain business language.' },
        context: { type: 'string', description: 'Why this matters now, in 1-2 sentences.' },
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Short name of the option.' },
              tradeoff: { type: 'string', description: 'Its main upside and downside, in one line.' }
            },
            required: ['label', 'tradeoff'],
            additionalProperties: false
          }
        },
        recommended: { type: 'integer', minimum: 0, description: 'Index of the option you recommend.' },
        unblocks: { type: 'string', description: 'What work continues once this is decided.' }
      },
      required: ['question', 'context', 'options', 'recommended', 'unblocks'],
      additionalProperties: false
    }
  },
  {
    name: 'report_progress',
    description:
      'Update the progress the person sees for this task. Call it when you start, at meaningful milestones, ' +
      'and before you finish. Keep the note short and specific.',
    inputSchema: {
      type: 'object',
      properties: {
        percent: { type: 'integer', minimum: 0, maximum: 100, description: 'Rough completion estimate.' },
        note: { type: 'string', description: 'What is happening now, under 80 characters.' }
      },
      required: ['percent', 'note'],
      additionalProperties: false
    }
  }
]

type Json = Record<string, unknown>

// 'worker' does the task; 'reviewer' only reviews it (separate session, cannot edit).
const ROLE = process.env.CC_ROLE === 'reviewer' ? 'reviewer' : 'worker'

const RISK = { type: 'string', enum: ['low', 'medium', 'high'] }
const ROUTINE_TOOLS = [
  {
    name: 'submit_plan',
    description:
      'Before changing any file, submit your plan. Small, low-risk plans go ahead at once; others go to the person ' +
      'for approval, and then you must end your turn without changing files. Be honest about size and risk.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'What you will do and why, in 1-3 plain sentences.' },
        steps: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 12, description: 'The approach, step by step.' },
        files: { type: 'array', items: { type: 'string' }, maxItems: 40, description: 'Files you expect to change or add.' },
        risks: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'What could go wrong or break, and how you will guard against it.' },
        test_plan: { type: 'string', description: 'How you will prove it works: which tests you add or run.' },
        size: { type: 'string', enum: ['small', 'medium', 'large'], description: 'small: a few lines in 1-2 files. large: many files or a new subsystem.' },
        risk: { ...RISK, description: 'low: easy to undo, no data, money or security impact. high: data, money, security, or public API impact.' },
        areas: {
          type: 'array',
          items: { type: 'string', enum: ['api', 'database', 'payments', 'security', 'performance', 'concurrency', 'config', 'ui', 'docs', 'tests', 'other'] },
          description: 'Which sensitive areas this touches.'
        }
      },
      required: ['summary', 'steps', 'files', 'risks', 'test_plan', 'size', 'risk', 'areas'],
      additionalProperties: false
    }
  },
  {
    name: 'finish_task',
    description:
      'Call this last, when the work is done and committed, to hand it over. Command Center then runs the ' +
      "project's checks itself and may send a reviewer; you may be resumed with their findings. Write for a " +
      'person who did not watch you work.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'What changed and why, in plain language, 2-4 sentences.' },
        changes: {
          type: 'array',
          items: { type: 'object', properties: { file: { type: 'string' }, why: { type: 'string' } }, required: ['file', 'why'], additionalProperties: false },
          maxItems: 40
        },
        how_to_test: { type: 'string', description: 'Steps a person can follow to check it themselves.' },
        risk: { ...RISK, description: 'Risk of this change now that it is done.' },
        risks_remaining: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Anything not covered, follow-ups, assumptions.' },
        pr_title: { type: 'string' },
        pr_description: { type: 'string', description: 'A ready pull request description (markdown).' }
      },
      required: ['summary', 'changes', 'how_to_test', 'risk', 'risks_remaining', 'pr_title', 'pr_description'],
      additionalProperties: false
    }
  }
]

const REVIEW_TOOL = {
  name: 'report_review',
  description: 'Report your review. Call it exactly once, at the end.',
  inputSchema: {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['approve', 'changes'], description: 'changes only if there is at least one must-fix finding.' },
      summary: { type: 'string', description: 'Your overall view in 1-3 sentences.' },
      findings: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            severity: { type: 'string', enum: ['must-fix', 'should-fix', 'nit'], description: 'must-fix: a bug, broken behaviour, missing required change, or security/data risk.' },
            file: { type: 'string' },
            issue: { type: 'string' },
            suggestion: { type: 'string' }
          },
          required: ['severity', 'issue'],
          additionalProperties: false
        }
      }
    },
    required: ['verdict', 'summary', 'findings'],
    additionalProperties: false
  }
}

const SENSITIVE = ['database', 'payments', 'security']
const strArr = (v: unknown, max = 40) => (Array.isArray(v) ? v.map((x) => String(x)).slice(0, max) : [])

function callRoutineTool(name: string, args: Json): Json | null {
  if (name === 'submit_plan') {
    const plan = {
      summary: String(args.summary ?? ''),
      steps: strArr(args.steps, 12),
      files: strArr(args.files),
      risks: strArr(args.risks, 10),
      testPlan: String(args.test_plan ?? ''),
      size: ['small', 'medium', 'large'].includes(String(args.size)) ? String(args.size) : 'medium',
      risk: ['low', 'medium', 'high'].includes(String(args.risk)) ? String(args.risk) : 'medium',
      areas: strArr(args.areas, 11),
      autoApproved: false
    }
    plan.autoApproved = process.env.CC_PLAN_APPROVAL !== 'all' && plan.size === 'small' && plan.risk === 'low' && !plan.areas.some((a) => SENSITIVE.includes(a))
    db.prepare("UPDATE tasks SET plan = ?, risk = ?, note = ?, updated_at = datetime('now') WHERE id = ?").run(
      JSON.stringify(plan),
      plan.risk,
      plan.autoApproved ? `Plan: ${plan.summary.slice(0, 150)}` : 'Waiting on you: approve the plan',
      TASK_ID
    )
    if (plan.autoApproved) return text('Plan recorded. It is small and low-risk, so it is approved: go ahead.')
    // Replace any older plan card still open for this task.
    db.prepare("UPDATE decisions SET status = 'cancelled' WHERE task_id = ? AND kind = 'plan' AND status = 'open'").run(TASK_ID)
    db.prepare(
      "INSERT INTO decisions (id, task_id, question, context, options, recommended, unblocks, kind) VALUES (?, ?, ?, ?, ?, 0, ?, 'plan')"
    ).run(
      randomUUID(),
      TASK_ID,
      'Approve the plan?',
      plan.summary,
      JSON.stringify([
        { label: 'Approve plan', tradeoff: 'The agent goes ahead as planned.' },
        { label: 'Change the plan', tradeoff: 'Tell the agent what to do differently.' }
      ]),
      'All the work on this task'
    )
    return text(
      'Plan sent to the person for approval. Do not change any files yet. End your turn now with a one-sentence ' +
        'summary. You will be resumed with their answer.'
    )
  }
  if (name === 'finish_task') {
    const handover = {
      summary: String(args.summary ?? ''),
      changes: Array.isArray(args.changes) ? (args.changes as Json[]).slice(0, 40).map((c) => ({ file: String(c.file ?? ''), why: String(c.why ?? '') })) : [],
      howToTest: String(args.how_to_test ?? ''),
      risk: ['low', 'medium', 'high'].includes(String(args.risk)) ? String(args.risk) : 'medium',
      risksRemaining: strArr(args.risks_remaining, 10),
      prTitle: String(args.pr_title ?? ''),
      prDescription: String(args.pr_description ?? '').slice(0, 20000)
    }
    // The task's risk is the higher of the plan's and the handover's.
    const levels = ['low', 'medium', 'high']
    const planRow = db.prepare('SELECT plan FROM tasks WHERE id = ?').get(TASK_ID) as { plan?: string } | undefined
    const planRisk = planRow?.plan ? (JSON.parse(planRow.plan).risk as string) : 'low'
    const taskRisk = levels[Math.max(levels.indexOf(planRisk), levels.indexOf(handover.risk))] ?? handover.risk
    db.prepare("UPDATE tasks SET handover = ?, risk = ?, percent = 95, note = ?, updated_at = datetime('now') WHERE id = ?").run(
      JSON.stringify(handover),
      taskRisk,
      'Handed over; checking the work',
      TASK_ID
    )
    return text(
      "Handover recorded. Command Center will now run the project's checks and may ask a reviewer to look. " +
        'End your turn now with a one-sentence summary.'
    )
  }
  if (name === 'report_review') {
    const findings = Array.isArray(args.findings)
      ? (args.findings as Json[]).slice(0, 20).map((f) => ({
          severity: ['must-fix', 'should-fix', 'nit'].includes(String(f.severity)) ? String(f.severity) : 'should-fix',
          file: f.file ? String(f.file) : undefined,
          issue: String(f.issue ?? ''),
          suggestion: f.suggestion ? String(f.suggestion) : undefined
        }))
      : []
    const verdict = findings.some((f) => f.severity === 'must-fix') ? 'changes' : 'approve'
    db.prepare("UPDATE tasks SET review = ?, updated_at = datetime('now') WHERE id = ?").run(
      JSON.stringify({ verdict, summary: String(args.summary ?? ''), findings }),
      TASK_ID
    )
    return text('Review recorded. End your turn now.')
  }
  return null
}

// ---- Helper models, through the app (CC_BRIDGE socket + CC_BRIDGE_TOKEN) ----
const BRIDGE = process.env.CC_BRIDGE
const BRIDGE_TOKEN = process.env.CC_BRIDGE_TOKEN ?? ''

function bridge(method: 'GET' | 'POST', path: string, body?: Json, timeoutMs = 10000): Promise<Json> {
  return new Promise((ok, fail) => {
    if (!BRIDGE) return fail(new Error('Command Center is not connected.'))
    const data = body ? JSON.stringify(body) : undefined
    const req = request(
      { socketPath: BRIDGE, path, method, headers: { 'x-cc-token': BRIDGE_TOKEN, 'content-type': 'application/json' }, timeout: timeoutMs },
      (res) => {
        let s = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (s += c))
        res.on('end', () => {
          try {
            const j = JSON.parse(s)
            if ((res.statusCode ?? 500) >= 400) fail(new Error(String(j.error ?? res.statusCode)))
            else ok(j)
          } catch (e) {
            fail(e)
          }
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('Command Center did not answer in time.')))
    req.on('error', fail)
    if (data) req.write(data)
    req.end()
  })
}

// ---- Repo tools (index built by Command Center; git runs in the task's folder) ----
const CONTEXT_FILE = process.env.CC_CONTEXT ?? ''
const TASK_CWD = process.env.CC_TASK_CWD || process.cwd()
let cachedIndex: { mtime: number; ix: RepoIndex } | null = null

function loadIndex(): RepoIndex | null {
  if (!CONTEXT_FILE || !existsSync(CONTEXT_FILE)) return null
  const mtime = statSync(CONTEXT_FILE).mtimeMs
  if (cachedIndex?.mtime !== mtime) cachedIndex = { mtime, ix: JSON.parse(readFileSync(CONTEXT_FILE, 'utf8')) }
  return cachedIndex.ix
}

function git(args: string[]): Promise<string> {
  return new Promise((ok) =>
    execFile('git', ['-C', TASK_CWD, ...args], { maxBuffer: 16 * 1024 * 1024, timeout: 20000 }, (err, out) => ok(err ? '' : out))
  )
}

const cleanPath = (p: unknown) => String(p ?? '').replace(/^\.\//, '').replace(/^\/+/, '')

async function relatedFiles(path: string): Promise<string> {
  const out: string[] = []
  const ix = loadIndex()
  if (ix) {
    const i = ix.files.findIndex((f) => f.path === path)
    if (i >= 0) {
      const uses = ix.files.filter((f) => f.importedBy.includes(i)).map((f) => f.path)
      const usedBy = ix.files[i].importedBy.map((j) => ix.files[j].path)
      out.push(uses.length ? `It imports:\n${uses.slice(0, 25).map((p) => `- ${p}`).join('\n')}` : 'It imports no other indexed files.')
      out.push(usedBy.length ? `Imported by (${usedBy.length}):\n${usedBy.slice(0, 40).map((p) => `- ${p}`).join('\n')}` : 'No indexed file imports it.')
    } else out.push('(Not in the index: new file, or not a source file.)')
  }
  // Files that changed in the same commits: the hidden coupling a senior engineer checks.
  const hashes = (await git(['log', '-n', '150', '--format=%H', '--', path])).split('\n').filter(Boolean)
  if (hashes.length) {
    const shown = await git(['show', '--name-only', '--format=@@', ...hashes.slice(0, 150)])
    const counts = new Map<string, number>()
    for (const block of shown.split('@@')) {
      const files = block.split('\n').map((l) => l.trim()).filter(Boolean)
      if (files.length > 40) continue // ignore huge sweeping commits
      for (const f of files) if (f !== path) counts.set(f, (counts.get(f) ?? 0) + 1)
    }
    const top = [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 15)
    out.push(
      top.length
        ? `Usually changed together with it (out of its last ${hashes.length} commits):\n${top.map(([f, n]) => `- ${f} (${n}×)`).join('\n')}`
        : `No files regularly change together with it (last ${hashes.length} commits).`
    )
  } else out.push('No git history for this file.')
  return out.join('\n\n')
}

const REPO_TOOLS = [
  {
    name: 'repo_map',
    description:
      'The most central source files of the repository (most imported and most changed) with their key symbols. ' +
      'Optionally only under one folder. Use it to orient yourself before reading or changing unfamiliar code.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Only files under this folder, relative to the project root.' },
        limit: { type: 'integer', minimum: 5, maximum: 200, description: 'How many files (default 60).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'find_symbol',
    description: 'Where a function, type, class or module is defined (file and line), from the repo index. Faster than searching by hand.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'The name, or part of it.' } },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'related_files',
    description:
      'For one file: what it imports, which files import it, and which files usually change in the same commits. ' +
      'Check this before finishing a change, so you update everything that should change with it.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'File path relative to the project root.' } },
      required: ['path'],
      additionalProperties: false
    }
  },
  {
    name: 'recent_changes',
    description: 'Recent commits (optionally for one file or folder) with the files they touched, to learn how the team works on this code.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional file or folder.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many commits (default 15).' }
      },
      additionalProperties: false
    }
  }
]

async function callRepoTool(name: string, args: Json): Promise<Json | null> {
  if (name === 'repo_map') {
    const ix = loadIndex()
    if (!ix) return text('The repo index is not available. Explore with ls and grep instead.', true)
    const limit = Math.min(200, Math.max(5, Number(args.limit) || 60))
    return text(renderMap(ix, { prefix: args.folder ? cleanPath(args.folder) : undefined, limit, maxChars: 20000 }))
  }
  if (name === 'find_symbol') {
    const ix = loadIndex()
    if (!ix) return text('The repo index is not available. Use grep instead.', true)
    return text(findSymbols(ix, String(args.name ?? '')))
  }
  if (name === 'related_files') return text(await relatedFiles(cleanPath(args.path)))
  if (name === 'recent_changes') {
    const limit = Math.min(50, Math.max(1, Number(args.limit) || 15))
    const pathArgs = args.path ? ['--', cleanPath(args.path)] : []
    const log = await git(['log', '-n', String(limit), '--date=short', '--format=%n%h %ad %an: %s', '--name-status', ...pathArgs])
    return text(log.trim() ? log.trim().slice(0, 12000) : 'No commits found.')
  }
  return null
}

async function availableModels(): Promise<{ model: string; server: string }[]> {
  try {
    const r = await bridge('GET', '/models')
    return (r.models as { model: string; server: string }[]) ?? []
  } catch {
    return []
  }
}

function delegateTool(models: { model: string; server: string }[]) {
  const list = models.map((m) => `${m.model} (on ${m.server})`).join(', ')
  return {
    name: 'delegate_to_model',
    description:
      `Hand a bounded, well-specified job to one of the person's own AI models, to save your effort for ` +
      `planning, judgement and review. Available now: ${list}. Good jobs: write tests for a given file, ` +
      `draft docs or comments, summarise a module, a mechanical refactor of given code, boilerplate. ` +
      `Not for: design decisions, security-sensitive logic, or anything needing the whole repo. ` +
      `Give the exact job, the relevant file paths (relative to the project folder; their contents are ` +
      `sent with the job) and any context. The model cannot see anything else and cannot edit files: ` +
      `it returns text. Always review its answer critically before using any of it; you stay responsible.`,
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string', enum: models.map((m) => m.model), description: 'Which model to use.' },
        job: { type: 'string', description: 'The exact job, with the expected output format.' },
        files: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Project-relative paths to include.' },
        context: { type: 'string', description: 'Anything else the model needs: conventions, interfaces, constraints.' }
      },
      required: ['model', 'job'],
      additionalProperties: false
    }
  }
}

function text(t: string, isError = false): Json {
  return { content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) }
}

async function callTool(name: string, args: Json): Promise<Json> {
  const allowed = new Set(ROLE === 'reviewer' ? ['report_review', ...REPO_TOOLS.map((t) => t.name)] : null)
  if (ROLE === 'reviewer' && !allowed.has(name)) return text('Not available to reviewers.', true)
  const routine = callRoutineTool(name, args)
  if (routine) return routine
  const repo = await callRepoTool(name, args)
  if (repo) return repo
  if (name === 'delegate_to_model') {
    try {
      const r = await bridge('POST', '/delegate', { taskId: TASK_ID, model: args.model, job: args.job, files: args.files, context: args.context }, 300000)
      return text(`Answer from ${r.model} (on ${r.server}). Review it before using it:\n\n${r.text}`)
    } catch (err) {
      return text(`The helper model could not do this job: ${err instanceof Error ? err.message : err}. Do it yourself instead.`, true)
    }
  }
  if (name === 'request_decision') {
    const options = args.options as { label: string; tradeoff: string }[]
    if (!Array.isArray(options) || options.length < 2) return text('Give at least two options.', true)
    const rec = Number(args.recommended)
    if (!Number.isInteger(rec) || rec < 0 || rec >= options.length) return text('recommended must be an option index.', true)
    const id = randomUUID()
    db.prepare(
      'INSERT INTO decisions (id, task_id, question, context, options, recommended, unblocks) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, TASK_ID, String(args.question), String(args.context ?? ''), JSON.stringify(options), rec, String(args.unblocks ?? ''))
    db.prepare("UPDATE tasks SET note = ?, updated_at = datetime('now') WHERE id = ?").run(
      `Waiting on you: ${String(args.question).slice(0, 120)}`,
      TASK_ID
    )
    return text(
      `Decision recorded (${id.slice(0, 8)}). The person will answer it later in Command Center. ` +
        'Do not do work that depends on this answer. Finish any independent step you are in the middle of, ' +
        'then end your turn with a 2-3 sentence summary of where things stand. You will be resumed with their answer.'
    )
  }
  if (name === 'report_progress') {
    const pct = Math.max(0, Math.min(100, Math.round(Number(args.percent) || 0)))
    db.prepare("UPDATE tasks SET percent = ?, note = ?, updated_at = datetime('now') WHERE id = ?").run(
      pct,
      String(args.note ?? '').slice(0, 200),
      TASK_ID
    )
    return text('Progress updated.')
  }
  return text(`Unknown tool: ${name}`, true)
}

async function handle(msg: Json): Promise<Json | undefined> {
  const { id, method, params } = msg as { id?: number | string; method: string; params?: Json }
  const isRequest = id !== undefined && id !== null
  let result: Json | undefined
  let error: { code: number; message: string } | undefined
  try {
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: (params?.protocolVersion as string) ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'command-center', version: '0.1.0' }
        }
        break
      case 'ping':
        result = {}
        break
      case 'tools/list':
        {
          const models = await availableModels()
          const repoTools = CONTEXT_FILE && existsSync(CONTEXT_FILE) ? REPO_TOOLS : REPO_TOOLS.filter((t) => t.name === 'related_files' || t.name === 'recent_changes')
          result = {
            tools:
              ROLE === 'reviewer'
                ? [REVIEW_TOOL, ...repoTools]
                : [...TOOLS, ...ROUTINE_TOOLS, ...repoTools, ...(models.length ? [delegateTool(models)] : [])]
          }
        }
        break
      case 'tools/call':
        result = await callTool(String(params?.name), (params?.arguments as Json) ?? {})
        break
      default:
        if (!isRequest) return undefined // notifications such as notifications/initialized
        error = { code: -32601, message: `Method not found: ${method}` }
    }
  } catch (err) {
    error = { code: -32603, message: String(err) }
  }
  if (!isRequest) return undefined
  return error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg: Json
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  pending++
  handle(msg)
    .then((reply) => {
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    })
    .finally(() => {
      pending--
      if (closed && pending === 0) shutdown()
    })
})
let pending = 0
let closed = false
const shutdown = () => {
  db.close()
  process.exit(0)
}
rl.on('close', () => {
  closed = true
  if (pending === 0) shutdown()
})
