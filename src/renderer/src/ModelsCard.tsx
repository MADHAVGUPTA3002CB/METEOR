import { useEffect, useState } from 'react'
import type { ModelServer } from '../../preload'
import { cleanError } from './lib'

// "Your AI models": self-hosted or company models that Claude can hand smaller jobs to.
export default function ModelsCard() {
  const [servers, setServers] = useState<ModelServer[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  const load = () => window.cc.listModels().then(setServers)
  useEffect(() => {
    load()
    return window.cc.onModelsChanged(load)
  }, [])

  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      const s = await window.cc.addModelServer({ name, url, key })
      setName('')
      setUrl('')
      setKey('')
      setAdding(false)
      setOpen(s.id)
      load()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const checkAll = async () => {
    setBusy(true)
    setServers(await window.cc.checkModels())
    setBusy(false)
  }

  return (
    <div className="card">
      <h2>Your AI models</h2>
      <p className="small muted" style={{ margin: '0 0 6px' }}>
        Models you host yourself or your company provides: vLLM, Ollama, LM Studio, or any server with an
        OpenAI-compatible API. Claude stays in charge and hands them smaller jobs, like tests, docs and summaries,
        then checks their work. A server is used only while it can be reached, so an office-only server is
        simply skipped elsewhere.
      </p>

      {servers?.map((s) => {
        const offered = s.models.filter((m) => !s.hidden.includes(m)).length
        return (
          <div key={s.id} className="row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'center' }}>
              <button className="plain" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id} style={{ textAlign: 'left', minWidth: 0 }}>
                <div className="label">{s.name}</div>
                <div className="detail" style={{ overflowWrap: 'anywhere' }}>{s.baseUrl}{s.hasKey ? ' · key saved' : ''}</div>
              </button>
              {s.status === 'ok' ? (
                <span className="state ok" style={{ whiteSpace: 'nowrap' }}>
                  <span className="dot" aria-hidden="true" />
                  {offered} of {s.models.length} model{s.models.length === 1 ? '' : 's'} in use
                </span>
              ) : (
                <span className="state" style={{ whiteSpace: 'nowrap', color: 'var(--muted)' }}>
                  <span className="dot" aria-hidden="true" style={{ background: '#C9C3B8' }} />
                  {s.status === 'unknown' ? 'Checking…' : 'Not in use here'}
                </span>
              )}
            </div>
            {s.status === 'unreachable' && (
              <p className="small muted" style={{ margin: 0 }}>{s.error}. Agents skip it until it can be reached; it is checked every 5 minutes.</p>
            )}
            {open === s.id && (
              <div style={{ display: 'grid', gap: 6 }}>
                {s.models.length > 0 && <span className="small muted">Offer these models to agents:</span>}
                {s.models.map((m) => (
                  <label key={m} className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                    <input type="checkbox" checked={!s.hidden.includes(m)} onChange={(e) => window.cc.setModelHidden(s.id, m, !e.target.checked)} />
                    <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{m}</span>
                  </label>
                ))}
                <span>
                  <button className="link" onClick={() => window.cc.removeModelServer(s.id)}>Remove server</button>
                </span>
              </div>
            )}
          </div>
        )
      })}

      {adding ? (
        <div className="form" style={{ marginTop: 12 }}>
          <label>
            Address
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://models.example.com or http://localhost:11434" autoFocus />
          </label>
          <label>
            Name (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Office models" />
          </label>
          <label>
            Key (if the server needs one)
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" placeholder="Stored encrypted on this Mac" />
          </label>
          {error && <p className="err">{error}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="primary" onClick={add} disabled={busy || !url.trim()}>{busy ? 'Connecting…' : 'Add server'}</button>
            <button className="link" onClick={() => { setAdding(false); setError(null) }}>Cancel</button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="link" onClick={() => setAdding(true)}>Add a model server</button>
          {servers && servers.length > 0 && <button className="link" onClick={checkAll} disabled={busy}>{busy ? 'Checking…' : 'Check again'}</button>}
        </div>
      )}
    </div>
  )
}
