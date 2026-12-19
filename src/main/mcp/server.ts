// Command Center tools for agents, served over MCP (JSON-RPC on stdio).
// Claude Code starts this per task via --mcp-config, with ELECTRON_RUN_AS_NODE=1,
// CC_DB (the app's SQLite file) and CC_TASK_ID. It writes to the database; the app
// notices through the agent's stream and refreshes.
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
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

function text(t: string, isError = false): Json {
  return { content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) }
}

function callTool(name: string, args: Json): Json {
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

function handle(msg: Json): Json | undefined {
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
        result = { tools: TOOLS }
        break
      case 'tools/call':
        result = callTool(String(params?.name), (params?.arguments as Json) ?? {})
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
  const reply = handle(msg)
  if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
})
rl.on('close', () => {
  db.close()
  process.exit(0)
})
