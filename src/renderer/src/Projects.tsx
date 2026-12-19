import { useEffect, useState } from 'react'
import type { ActivityItem, AppState, Settings, Task } from '../../preload'
import { ago, STATUS } from './lib'

interface Props {
  state: AppState
  openProjectId: string | null
  setOpenProjectId: (id: string | null) => void
  openTaskId: string | null
  setOpenTaskId: (id: string | null) => void
  showNewProject: boolean
  setShowNewProject: (v: boolean) => void
}

export default function Projects(props: Props) {
  const { state, openProjectId, setOpenProjectId, openTaskId, setOpenTaskId, showNewProject, setShowNewProject } = props
  const [settings, setSettings] = useState<Settings | null>(null)
  useEffect(() => {
    window.cc.getSettings().then(setSettings)
  }, [])
  const hasSample = state.projects.some((p) => p.isSample)

  return (
    <section aria-label="Projects" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <h1 className="serif" style={{ margin: 0, fontSize: 40 }}>Projects</h1>
        {!showNewProject && <button className="primary" onClick={() => setShowNewProject(true)}>New project</button>}
      </div>

      {showNewProject && <NewProject onDone={(id) => { setShowNewProject(false); if (id) setOpenProjectId(id) }} />}

      {state.projects.length === 0 && !showNewProject && (
        <p className="muted">No projects yet. Add one for each repo or area of work you want agents on.</p>
      )}

      <div style={{ borderTop: '1px solid var(--line)' }}>
        {state.projects.map((p) => {
          const tasks = state.tasks.filter((t) => t.projectId === p.id)
          const done = tasks.filter((t) => t.status === 'done').length
          const waiting = tasks.filter((t) => t.status === 'waiting').length
          const next = tasks.find((t) => t.status !== 'done')
          const expanded = openProjectId === p.id
          return (
            <div className="proj" key={p.id}>
              <button className="proj-head" aria-expanded={expanded} onClick={() => setOpenProjectId(expanded ? null : p.id)}>
                <span style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <span className="proj-name"><span className="pdot" style={{ width: 10, height: 10, background: p.color }} />{p.name}</span>
                  <span className="small muted">
                    {tasks.length ? `${done} of ${tasks.length} done` : 'No tasks yet'}
                    {waiting ? ` · ${waiting} waiting on you` : ''}
                    {p.repoPath ? ` · ${p.repoPath.replace(/^\/Users\/[^/]+/, '~')}` : ''}
                  </span>
                </span>
                <span style={{ flex: '1 1 280px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span className="bar">
                    {tasks.length ? tasks.map((t) => <span key={t.id} style={{ background: segColor(t, p.color) }} />) : <span style={{ background: '#EFEDE8' }} />}
                  </span>
                  <span className="small muted">{next ? `Next: ${next.title}` : tasks.length ? 'All done' : ' '}</span>
                </span>
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: 'none', transform: `rotate(${expanded ? 180 : 0}deg)` }}>
                  <path d="M4.5 7l4.5 4.5L13.5 7" fill="none" stroke="#45433F" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              {expanded && (
                <div className="tasks">
                  {p.goal && <p className="small muted" style={{ margin: '0 0 8px' }}>Goal: {p.goal}</p>}
                  {tasks.length === 0 && <p className="small muted">Use the bar on Today to start this project's first task.</p>}
                  {tasks.map((t) => (
                    <TaskRow key={t.id} task={t} open={openTaskId === t.id} onToggle={() => setOpenTaskId(openTaskId === t.id ? null : t.id)} />
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="footer-tools">
        <span>
          <label>
            Agents at once{' '}
            <select
              value={settings?.maxAgents ?? 1}
              onChange={async (e) => setSettings(await window.cc.setSettings({ maxAgents: Number(e.target.value) }))}
            >
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>{' '}
          · On the Pro plan, 1 is the safe choice; more agents use your limit faster.
        </span>
        {hasSample ? (
          <button className="link" onClick={() => window.cc.clearSample()}>Remove sample data</button>
        ) : (
          <button className="link" onClick={() => window.cc.loadSample()}>Load sample data</button>
        )}
      </div>
    </section>
  )
}

function segColor(t: Task, color: string): string {
  if (t.status === 'done') return color
  if (t.status === 'running') return color + '80'
  return STATUS[t.status].seg
}

function TaskRow({ task, open, onToggle }: { task: Task; open: boolean; onToggle: () => void }) {
  const s = STATUS[task.status]
  const sample = task.id.startsWith('sample-')
  return (
    <div className="task" id={`task-${task.id}`}>
      <div className="task-top">
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: '1 1 260px' }}>
          <span style={{ fontWeight: 500 }}>{task.title}</span>
          {task.note && <span className="small muted" style={{ overflowWrap: 'anywhere' }}>{task.note}</span>}
          <span className="small muted">
            {task.branch ? `Branch ${task.branch} · ` : ''}updated {ago(task.updatedAt)}
          </span>
        </span>
        <span className="status" style={{ color: s.fg }}>
          <span className="pdot" style={{ width: 7, height: 7, background: s.dot }} />
          {s.label}
          {task.status === 'running' && task.percent != null ? ` · ${task.percent}%` : ''}
        </span>
      </div>
      {!sample && (
        <div className="actions">
          <button className="link" onClick={onToggle} aria-expanded={open}>{open ? 'Hide activity' : 'Activity'}</button>
          {(task.status === 'running' || task.status === 'queued') && (
            <button className="link" onClick={() => window.cc.stopTask(task.id)}>Stop</button>
          )}
          {(task.status === 'stopped' || task.status === 'failed') && (
            <button className="link" onClick={() => window.cc.resumeTask(task.id)}>Resume</button>
          )}
          {task.worktree && <button className="link" onClick={() => window.cc.openFolder(task.id)}>Open folder</button>}
        </div>
      )}
      {open && <Activity task={task} />}
    </div>
  )
}

const KIND_LABEL: Record<ActivityItem['kind'], string> = {
  say: 'Claude',
  tool: 'Action',
  decision: 'Asked',
  progress: 'Progress',
  result: 'Summary',
  error: 'Problem',
  info: 'Info'
}

function Activity({ task }: { task: Task }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null)
  useEffect(() => {
    window.cc.activity(task.id).then(setItems)
  }, [task.id, task.updatedAt, task.status])
  if (!items) return <div className="activity muted">Loading…</div>
  if (!items.length) return <div className="activity muted">No activity yet.</div>
  return (
    <div className="activity">
      <ul>
        {items.map((a, i) => (
          <li key={i}>
            <span className="kind" style={{ color: a.kind === 'error' ? '#9B3A33' : undefined }}>{KIND_LABEL[a.kind]}</span>
            <span style={{ overflowWrap: 'anywhere' }}>{a.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function NewProject({ onDone }: { onDone: (id: string | null) => void }) {
  const [name, setName] = useState('')
  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [goal, setGoal] = useState('')
  const [error, setError] = useState<string | null>(null)
  const create = async () => {
    try {
      const p = await window.cc.createProject({ name, repoPath, goal })
      onDone(p.id)
    } catch (e) {
      setError(String(e))
    }
  }
  return (
    <div className="form">
      <h2 className="serif" style={{ margin: 0, fontSize: 24 }}>New project</h2>
      <label>
        Folder (a local repo, or leave empty for research-only work)
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="link" onClick={async () => { const f = await window.cc.pickFolder(); if (f) { setRepoPath(f); if (!name) setName(f.split('/').pop() ?? '') } }}>
            Choose folder…
          </button>
          <span className="small muted">{repoPath ?? 'No folder'}</span>
        </span>
      </label>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. SaaS MVP" />
      </label>
      <label>
        Goal (optional, shared with every agent on this project)
        <input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Launch a first paid version by March" />
      </label>
      {error && <p className="err">{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="primary" onClick={create} disabled={!name.trim() && !repoPath}>Create project</button>
        <button className="link" onClick={() => onDone(null)}>Cancel</button>
      </div>
    </div>
  )
}
