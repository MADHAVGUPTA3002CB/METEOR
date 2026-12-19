// "Your AI models": any server with an OpenAI-compatible API (vLLM, Ollama, LM Studio,
// llama.cpp, a company gateway…). Agents get them as helpers only while they are reachable.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { safeStorage } from 'electron'

export interface ModelServer {
  id: string
  name: string
  baseUrl: string // normalised, ends in /v1 (or whatever the server answered on)
  hasKey: boolean
  hidden: string[] // model ids the person chose not to offer to agents
  status: 'unknown' | 'ok' | 'unreachable'
  models: string[] // discovered from GET /models
  error?: string
  checkedAt?: number
}

interface Saved {
  id: string
  name: string
  baseUrl: string
  key?: string // base64 of safeStorage-encrypted bytes
  hidden?: string[]
}

export interface AvailableModel {
  model: string
  server: string // server name, for the person to read
  serverId: string
}

const TIMEOUT_CHECK_MS = 6000
const TIMEOUT_JOB_MS = 240000

export class Models {
  private saved: Saved[] = []
  private live = new Map<string, Pick<ModelServer, 'status' | 'models' | 'error' | 'checkedAt'>>()
  private listeners = new Set<() => void>()

  constructor(private file: string) {
    if (existsSync(file)) {
      try {
        this.saved = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        this.saved = []
      }
    }
  }

  onChange(fn: () => void) {
    this.listeners.add(fn)
  }
  private changed() {
    for (const fn of this.listeners) fn()
  }
  private save() {
    writeFileSync(this.file, JSON.stringify(this.saved, null, 2), { mode: 0o600 })
  }

  list(): ModelServer[] {
    return this.saved.map((s) => ({
      id: s.id,
      name: s.name,
      baseUrl: s.baseUrl,
      hasKey: Boolean(s.key),
      hidden: s.hidden ?? [],
      status: 'unknown',
      models: [],
      ...this.live.get(s.id)
    }))
  }

  // Models an agent may use right now: reachable servers only, minus hidden ones.
  available(): AvailableModel[] {
    return this.list()
      .filter((s) => s.status === 'ok')
      .flatMap((s) => s.models.filter((m) => !s.hidden.includes(m)).map((m) => ({ model: m, server: s.name, serverId: s.id })))
  }

  private keyOf(s: Saved): string | null {
    if (!s.key) return null
    try {
      return safeStorage.decryptString(Buffer.from(s.key, 'base64'))
    } catch {
      return null
    }
  }

  async add(input: { name?: string; url: string; key?: string }): Promise<ModelServer> {
    const url = input.url.trim()
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('Enter the server address, starting with http:// or https://')
    const key = input.key?.trim() || undefined
    if (key && !safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this Mac.')
    // Find the address that answers /models: as typed, or with /v1 added.
    const base = url.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '')
    const candidates = /\/v\d+$/.test(base) ? [base] : [base + '/v1', base]
    let chosen = candidates[0]
    for (const c of candidates) {
      const r = await probe(c, key ?? null)
      if (r.ok) {
        chosen = c
        break
      }
    }
    const saved: Saved = {
      id: randomUUID(),
      name: input.name?.trim() || new URL(chosen).hostname,
      baseUrl: chosen,
      key: key ? safeStorage.encryptString(key).toString('base64') : undefined,
      hidden: []
    }
    this.saved.push(saved)
    this.save()
    await this.check(saved.id)
    return this.list().find((s) => s.id === saved.id)!
  }

  remove(id: string) {
    this.saved = this.saved.filter((s) => s.id !== id)
    this.live.delete(id)
    this.save()
    this.changed()
  }

  setHidden(id: string, model: string, hidden: boolean) {
    const s = this.saved.find((x) => x.id === id)
    if (!s) return
    const set = new Set(s.hidden ?? [])
    if (hidden) set.add(model)
    else set.delete(model)
    s.hidden = [...set]
    this.save()
    this.changed()
  }

  async check(id: string): Promise<void> {
    const s = this.saved.find((x) => x.id === id)
    if (!s) return
    const r = await probe(s.baseUrl, this.keyOf(s))
    this.live.set(id, r.ok
      ? { status: 'ok', models: r.models, checkedAt: Date.now() }
      : { status: 'unreachable', models: [], error: r.error, checkedAt: Date.now() })
    this.changed()
  }

  async checkAll(): Promise<void> {
    await Promise.all(this.saved.map((s) => this.check(s.id)))
  }

  // One bounded job for a helper model. Returns its answer as text.
  async run(model: string, system: string, prompt: string): Promise<{ text: string; server: string; tokens?: number }> {
    const target = this.available().find((m) => m.model === model)
    if (!target) {
      const names = this.available().map((m) => m.model)
      throw new Error(names.length ? `Model "${model}" is not available. Available: ${names.join(', ')}` : 'No helper models are reachable right now.')
    }
    const s = this.saved.find((x) => x.id === target.serverId)!
    const key = this.keyOf(s)
    const res = await fetch(s.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt }
        ],
        temperature: 0.2,
        stream: false
      }),
      signal: AbortSignal.timeout(TIMEOUT_JOB_MS)
    })
    const body = await res.text()
    if (!res.ok) {
      // A failure may mean the server went away: re-check so agents stop seeing it.
      this.check(s.id)
      throw new Error(`${s.name} answered ${res.status}: ${body.slice(0, 300)}`)
    }
    const json = JSON.parse(body)
    const text = json?.choices?.[0]?.message?.content
    if (typeof text !== 'string' || !text.trim()) throw new Error(`${s.name} returned an empty answer.`)
    return { text, server: s.name, tokens: json?.usage?.total_tokens }
  }
}

async function probe(baseUrl: string, key: string | null): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  try {
    const res = await fetch(baseUrl + '/models', {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(TIMEOUT_CHECK_MS)
    })
    if (res.status === 401 || res.status === 403) {
      const t = await res.text()
      // An HTML 403 page usually means a network block (office-only server), not a bad key.
      return { ok: false, error: /<html|<!doctype/i.test(t) ? 'Not reachable from this network' : 'The key was not accepted' }
    }
    if (!res.ok) return { ok: false, error: `Server answered ${res.status}` }
    const json = await res.json()
    const models = Array.isArray(json?.data) ? json.data.map((m: { id: string }) => String(m.id)) : []
    if (!models.length) return { ok: false, error: 'Server has no models listed' }
    return { ok: true, models }
  } catch (err) {
    const msg = `${String(err)} ${String((err as { cause?: { code?: string } })?.cause?.code ?? '')}`
    return { ok: false, error: /timeout|abort/i.test(msg) ? 'Not reachable (timed out)' : /ENOTFOUND|getaddrinfo/i.test(msg) ? 'Address not found from this network' : 'Not reachable' }
  }
}
