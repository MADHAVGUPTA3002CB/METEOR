// Command Center tools for agents, served over MCP (JSON-RPC on stdio).
// Claude Code starts this per task via --mcp-config, with ELECTRON_RUN_AS_NODE=1,
// CC_DB (the app's SQLite file) and CC_TASK_ID. It writes to the database; the app
// notices through the agent's stream and refreshes.
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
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
          result = { tools: models.length ? [...TOOLS, delegateTool(models)] : TOOLS }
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
