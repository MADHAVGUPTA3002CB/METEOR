import { useEffect, useState } from 'react'
import type { Project } from '../../preload'

// "Start something": pick a project, describe the task, and an agent starts on it.
export default function AskBar({ projects, onNeedProject }: { projects: Project[]; onNeedProject: () => void }) {
  const real = projects.filter((p) => !p.isSample)
  const [projectId, setProjectId] = useState<string>('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!real.find((p) => p.id === projectId)) setProjectId(real[0]?.id ?? '')
  }, [real, projectId])

  if (!real.length) {
    return (
      <div className="ask" style={{ padding: '14px 18px', justifyContent: 'space-between' }}>
        <span className="muted">Add a project (a local repo or folder) to start giving agents work.</span>
        <button className="primary" onClick={onNeedProject}>Add a project</button>
      </div>
    )
  }

  const submit = async () => {
    if (!text.trim() || !projectId || busy) return
    setBusy(true)
    setError(null)
    try {
      await window.cc.createTask({ projectId, text })
      setText('')
    } catch (e) {
      setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div className="ask">
        <label htmlFor="ask-project" className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
          Project
        </label>
        <select id="ask-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {real.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <label htmlFor="ask-text" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
          Describe a task
        </label>
        <input
          id="ask-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder="Describe a task, and an agent starts on it…"
        />
        <button className="send" onClick={submit} disabled={!text.trim() || busy} aria-label="Start task">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M9 14V4M4.5 8.5L9 4l4.5 4.5" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {error && <p className="err">{error}</p>}
    </div>
  )
}
