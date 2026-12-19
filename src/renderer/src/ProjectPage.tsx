import { useState } from 'react'
import type { AppState } from '../../preload'
import { TaskRow } from './Bits'
import Extensions from './Extensions'
import RepoContext from './RepoContext'
import { byRecent, routineOf } from './lib'

// One project: what agents know about its repo, and its tasks grouped by where they stand.
export default function ProjectPage({ state, projectId, onOpenTask, onNewTask }: {
  state: AppState
  projectId: string
  onOpenTask: (id: string) => void
  onNewTask: (projectId: string) => void
}) {
  const [extOpen, setExtOpen] = useState(false)
  const p = state.projects.find((x) => x.id === projectId)
  if (!p) return <div className="page"><p className="muted">This project no longer exists.</p></div>
  const tasks = state.tasks.filter((t) => t.projectId === p.id).sort(byRecent)
  const r = (t: (typeof tasks)[number]) => routineOf(t, state.decisions)
  const groups = [
    { title: 'Needs you', items: tasks.filter((t) => r(t).needsYou) },
    { title: 'In progress', items: tasks.filter((t) => r(t).running) },
    { title: 'Needs a look', items: tasks.filter((t) => t.status === 'failed' || t.status === 'stopped') },
    { title: 'Finished', items: tasks.filter((t) => t.status === 'done') }
  ].filter((g) => g.items.length)

  return (
    <div className="page">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 20 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="pdot" style={{ width: 10, height: 10, background: p.color }} />
            <span className="mono muted" style={{ overflowWrap: 'anywhere' }}>{p.repoPath ? p.repoPath.replace(/^\/Users\/[^/]+/, '~') : 'No folder · research only'}</span>
          </div>
          <h1 className="h1" style={{ marginTop: 6 }}>{p.name}</h1>
          {p.goal && <p className="lede">Goal: {p.goal}</p>}
        </div>
        {!p.isSample && <button className="btn pri" onClick={() => onNewTask(p.id)}>New task in {p.name}</button>}
      </div>
      {p.repoPath && !p.isSample && (
        <div style={{ marginTop: 18, padding: '10px 16px', borderRadius: 11, background: 'var(--soft)' }}>
          <RepoContext projectId={p.id} />
        </div>
      )}
      {groups.map((g) => (
        <section key={g.title} style={{ marginTop: 30 }}>
          <h2 className="eyebrow" style={{ marginBottom: 10 }}>{g.title}</h2>
          <div className="list">
            {g.items.map((t) => <TaskRow key={t.id} task={t} project={p} decisions={state.decisions} onOpen={onOpenTask} showProject={false} />)}
          </div>
        </section>
      ))}
      {tasks.length === 0 && <p className="muted" style={{ marginTop: 30 }}>No tasks yet. Describe one and an agent starts on it.</p>}
      {!p.isSample && (
        <section style={{ marginTop: 34 }}>
          <button className="sec-head" style={{ padding: '8px 0', background: 'transparent' }} onClick={() => setExtOpen(!extOpen)} aria-expanded={extOpen}>
            <span className="eyebrow">Extensions for this project</span>
            <span className="small muted" style={{ marginLeft: 'auto' }}>{p.extensions.length ? `${p.extensions.length} on` : 'None on'} · {extOpen ? 'Hide' : 'Show'}</span>
          </button>
          {extOpen && <div style={{ display: 'grid', gap: 16, marginTop: 12 }}><Extensions project={p} /></div>}
        </section>
      )}
    </div>
  )
}
