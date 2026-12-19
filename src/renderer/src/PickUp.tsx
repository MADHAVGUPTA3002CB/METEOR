import { useEffect, useState } from 'react'
import type { ExistingSession } from '../../preload'
import { cleanError } from './lib'

// Past Claude Code sessions on this Mac that can be brought into Command Center and resumed.
export default function PickUp({ onClose, onImported }: { onClose: () => void; onImported: (taskId: string) => void }) {
  const [sessions, setSessions] = useState<ExistingSession[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = () => {
    setError(null)
    window.cc.listSessions().then(setSessions).catch((e) => setError(cleanError(e)))
  }
  useEffect(load, [])

  const pick = async (id: string) => {
    setBusy(id)
    setError(null)
    try {
      const t = await window.cc.importSession(id)
      onImported(t.id)
      load()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(null)
    }
  }

  const when = (ms: number) => {
    const d = new Date(ms)
    const days = Math.round((Date.now() - ms) / 86400000)
    if (days < 1) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    if (days < 7) return d.toLocaleDateString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
  }

  return (
    <div className="form">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <h2 className="serif" style={{ margin: 0, fontSize: 24 }}>Pick up existing work</h2>
        <button className="link" onClick={onClose}>Close</button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Your recent Claude Code sessions on this Mac. Picking one adds it to its project here, so you can resume it,
        see its activity and get its decisions as cards. It keeps working in its own folder and branch. Close it in
        your terminal before resuming it here.
      </p>
      {error && <p className="err">{error}</p>}
      {!sessions && !error && <p className="small muted">Looking for sessions…</p>}
      {sessions && sessions.length === 0 && <p className="small muted">No Claude Code sessions found on this Mac.</p>}
      {sessions && sessions.length > 0 && (
        <div>
          {sessions.map((s) => (
            <div key={s.sessionId} className="task" style={{ display: 'flex', gap: 16, alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{s.title}</span>
                <span className="small muted" style={{ overflowWrap: 'anywhere' }}>
                  {s.cwd ? s.cwd.replace(/^\/Users\/[^/]+/, '~') : 'Unknown folder'}
                  {s.gitBranch ? ` · ${s.gitBranch}` : ''} · {when(s.lastModified)}
                </span>
              </span>
              {s.imported ? (
                <span className="small muted" style={{ whiteSpace: 'nowrap' }}>Added</span>
              ) : (
                <button className="link" onClick={() => pick(s.sessionId)} disabled={busy !== null} style={{ whiteSpace: 'nowrap' }}>
                  {busy === s.sessionId ? 'Adding…' : 'Pick up'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
