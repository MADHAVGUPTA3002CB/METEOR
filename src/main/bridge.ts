// A private local socket between the app and the per-task tool server (cc-mcp).
// Keys for helper models stay in the app; cc-mcp only asks the app to run a job.
// The socket file is readable by this macOS user only, and each request carries a random token.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Models } from './models'
import type { Store } from './store'

const MAX_FILE = 80_000
const MAX_TOTAL = 240_000

const WORKER_SYSTEM = `You are a helper engineer working for a lead engineer, who will review everything you return.
Do exactly the job you are given, nothing more.
- Base your work only on the files and context provided. If something you need is missing, say what is missing instead of guessing.
- For code, return complete code in fenced blocks, each preceded by its file path.
- Be concise. No preamble.`

export interface Bridge {
  socket: string
  token: string
  close: () => void
}

export function startBridge(opts: { socketPath: string; models: Models; store: Store }): Promise<Bridge> {
  const token = randomBytes(24).toString('hex')
  const { models, store } = opts

  const server: Server = createServer(async (req, res) => {
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers['x-cc-token'] !== token) return reply(403, { error: 'forbidden' })
    try {
      if (req.method === 'GET' && req.url === '/models') return reply(200, { models: models.available() })
      if (req.method === 'POST' && req.url === '/delegate') {
        const body = JSON.parse(await readBody(req)) as { taskId: string; model: string; job: string; files?: string[]; context?: string }
        const task = store.getTask(body.taskId)
        if (!task) return reply(404, { error: 'Unknown task' })
        const filesText = task.worktree ? readFiles(task.worktree, body.files ?? []) : ''
        const prompt = [`Job:\n${body.job}`, body.context ? `Context:\n${body.context}` : '', filesText].filter(Boolean).join('\n\n')
        const started = Date.now()
        const out = await models.run(body.model, WORKER_SYSTEM, prompt)
        store.logEvent(
          task.id,
          JSON.stringify({ type: 'cc_helper', model: body.model, server: out.server, job: body.job.slice(0, 300), ms: Date.now() - started, tokens: out.tokens })
        )
        return reply(200, { text: out.text, model: body.model, server: out.server })
      }
      reply(404, { error: 'not found' })
    } catch (err) {
      reply(500, { error: String(err instanceof Error ? err.message : err).slice(0, 500) })
    }
  })

  if (existsSync(opts.socketPath)) unlinkSync(opts.socketPath)
  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(opts.socketPath, () => {
      chmodSync(opts.socketPath, 0o600)
      ok({
        socket: opts.socketPath,
        token,
        close: () => {
          server.close()
          if (existsSync(opts.socketPath)) unlinkSync(opts.socketPath)
        }
      })
    })
  })
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let s = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      s += c
      if (s.length > 1_000_000) req.destroy()
    })
    req.on('end', () => ok(s))
    req.on('error', fail)
  })
}

// Files are read from the task's own folder only; paths that escape it are refused.
function readFiles(root: string, files: string[]): string {
  const realRoot = realpathSync(root)
  let total = 0
  const parts: string[] = []
  for (const f of files.slice(0, 20)) {
    const abs = resolve(realRoot, f)
    let real: string
    try {
      real = realpathSync(abs)
    } catch {
      parts.push(`File ${f}: not found`)
      continue
    }
    const rel = relative(realRoot, real)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      parts.push(`File ${f}: outside the project, not shared`)
      continue
    }
    if (!statSync(real).isFile()) continue
    let content = readFileSync(real, 'utf8')
    if (content.length > MAX_FILE) content = content.slice(0, MAX_FILE) + '\n… (cut)'
    if (total + content.length > MAX_TOTAL) {
      parts.push(`File ${rel}: skipped (too much text in one job)`)
      continue
    }
    total += content.length
    parts.push(`File ${rel}:\n\`\`\`\n${content}\n\`\`\``)
  }
  return parts.length ? `Files:\n\n${parts.join('\n\n')}` : ''
}

export const bridgeSocketPath = (tmp: string) => join(tmp, `cc-bridge-${process.pid}.sock`)
