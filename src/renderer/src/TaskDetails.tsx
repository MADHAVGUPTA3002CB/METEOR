import { useEffect, useState } from 'react'
import type { ActivityItem, AppState, Task, TaskDiff } from '../../preload'
import { Icon, RiskBadge } from './Bits'
import { ago, projectOf, routineOf } from './lib'
import ShipPanel from './Ship'

type Tab = 'handover' | 'changes' | 'activity'

// A task's own page: the routine at the top, then the handover, the changes and the live activity.
export default function TaskPage({ state, taskId, onOpenProject, onAnswer, onToast }: {
  state: AppState
  taskId: string
  onOpenProject: (id: string) => void
  onAnswer: (decisionId: string) => void
  onToast: (message: string) => void
}) {
  const task = state.tasks.find((t) => t.id === taskId)
  const [tab, setTab] = useState<Tab>('handover')
  const [askOpen, setAskOpen] = useState(false)
  const [shipOpen, setShipOpen] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => { setAskOpen(false); setShipOpen(false); setNote('') }, [taskId])
  if (!task) return <div className="page"><p className="muted">This task no longer exists.</p></div>

  const p = projectOf(state.projects, task)
  const r = routineOf(task, state.decisions)
  const open = state.decisions.find((d) => d.taskId === task.id && d.status === 'open')
  const sample = task.id.startsWith('sample-')
  const canResume = task.status === 'stopped' || task.status === 'failed' || task.status === 'done'

  const sendChange = async () => {
    await window.cc.resumeTask(task.id, note)
    setAskOpen(false)
    setNote('')
  }

  return (
    <div className="page">
      <div className="crumbs">
        <button className="btn ghost small" onClick={() => p && onOpenProject(p.id)}><span className="pdot" style={{ background: p?.color }} />{p?.name}</button>
        {task.branch && <><span aria-hidden="true">/</span><span className="mono">{task.branch}</span></>}
      </div>
      <div className="task-head">
        <div style={{ flex: '1 1 420px', minWidth: 0 }}>
          <h1 className="h1" style={{ fontSize: 36 }}>{task.title}</h1>
          <div className="chips">
            {task.risk && !sample && <RiskBadge risk={task.risk} />}
            <span className="chip" style={{ color: r.status.color }}>{r.status.label}</span>
            <span className="chip">Updated {ago(task.updatedAt)}</span>
          </div>
        </div>
        {!sample && (
          <div className="actions">
            {open && <button className="btn pri" onClick={() => onAnswer(open.id)}>Answer in Inbox</button>}
            {r.ready && !shipOpen && <button className="btn pri" onClick={() => { setShipOpen(true); setAskOpen(false) }}>Ship it…</button>}
            {task.shipped?.prUrl && <button className="btn pri" onClick={() => window.cc.openPr(task.id)}>Open the pull request</button>}
            {(task.status === 'running' || task.status === 'queued') && <button className="btn" onClick={() => window.cc.stopTask(task.id)}>Stop</button>}
            {canResume && <button className="btn" onClick={() => setAskOpen(!askOpen)}>{task.status === 'done' ? 'Ask for changes' : 'Resume'}</button>}
            {task.worktree && <button className="btn" onClick={() => window.cc.openFolder(task.id)}>Open folder</button>}
          </div>
        )}
      </div>

      {shipOpen && r.ready && (
        <div className="sheet" style={{ display: 'grid', gap: 14 }}>
          <h2 className="h2" style={{ fontSize: 22 }}>Ship this change</h2>
          <ShipPanel task={task} onShipped={(m) => { setShipOpen(false); onToast(m) }} extra={<button className="btn" onClick={() => setShipOpen(false)}>Cancel</button>} />
        </div>
      )}

      {askOpen && (
        <div className="sheet" style={{ padding: '18px 20px' }}>
          <label className="small" style={{ display: 'grid', gap: 6, fontWeight: 500 }}>
            {task.status === 'done' ? 'What should the agent change?' : 'Anything the agent should know before it carries on? (optional)'}
            <textarea className="field" rows={2} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="actions" style={{ marginTop: 12 }}>
            <button className="btn pri" onClick={sendChange} disabled={task.status === 'done' && !note.trim()}>{task.status === 'done' ? 'Send to the agent' : 'Resume'}</button>
            <button className="btn ghost" onClick={() => setAskOpen(false)}>Cancel</button>
          </div>
        </div>
      )}

      <ol className="routine" aria-label="Routine">
        {r.steps.map((s) => (
          <li key={s.key} aria-current={s.state === 'cur' ? 'step' : undefined}>
            <span className={`seg ${s.state === 'todo' ? '' : s.state}`} />
            <span className="lbl" style={{ color: s.state === 'cur' ? 'var(--amber)' : s.state === 'bad' ? 'var(--red)' : s.state === 'todo' ? 'var(--muted)' : 'var(--ink)' }}>
              {s.live && <span className="pdot live" style={{ width: 7, height: 7, background: 'var(--amber)' }} />}
              {s.label}
            </span>
            <span className="sub">{s.sub}</span>
          </li>
        ))}
      </ol>

      <div className="tabs" role="tablist" aria-label="Task details" style={{ marginTop: 30 }}>
        {(['handover', 'changes', 'activity'] as Tab[]).map((k) => (
          <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{k[0].toUpperCase() + k.slice(1)}</button>
        ))}
      </div>
      <div className="sheet">
        {tab === 'handover' && <Handover task={task} waiting={open ? `“${open.question}” is in your Inbox. The agent carries on as soon as you answer.` : null} />}
        {tab === 'changes' && <Changes task={task} />}
        {tab === 'activity' && <Activity task={task} live={r.running} />}
      </div>
    </div>
  )
}

function Handover({ task, waiting }: { task: Task; waiting: string | null }) {
  const h = task.handover
  const [copied, setCopied] = useState(false)
  const hasAnything = h || task.checks?.length || task.review || task.plan
  if (!hasAnything) {
    return (
      <div>
        <h2 className="h2" style={{ fontSize: 22 }}>{waiting ? 'Waiting for your answer' : task.status === 'done' ? 'Finished' : 'The handover appears when the agent finishes'}</h2>
        <p className="muted" style={{ margin: '8px 0 0', maxWidth: '68ch' }}>
          {waiting ?? (task.status === 'done' ? task.note : `Right now: ${task.note ?? 'starting'}. You'll get a summary, the check results, the review and a pull request description here.`)}
        </p>
      </div>
    )
  }
  return (
    <div className="handover">
      {waiting && <p style={{ margin: 0, color: 'var(--amber)' }}>{waiting}</p>}
      {h ? <p style={{ margin: 0, fontSize: 16, maxWidth: '72ch' }}>{h.summary}</p>
        : task.status !== 'done' && <p className="muted" style={{ margin: 0 }}>The handover appears here when the agent finishes. Right now: {task.note ?? 'working'}.</p>}

      {(task.checks?.length || task.stage === 'checking') ? (
        <section>
          <h3 className="eyebrow">Checked by Command Center</h3>
          {task.checks?.map((c, i) => (
            <details key={i} className="check" open={!c.ok}>
              <summary>
                {c.ok ? <Icon.check /> : <Icon.cross />}
                <span style={{ fontWeight: 500 }}>{c.name}</span>
                <code style={{ background: 'var(--soft)', padding: '1px 7px', borderRadius: 5 }}>{c.command}</code>
                <span className="muted small">{c.ok ? 'passed' : 'failed'} · {Math.max(1, Math.round(c.ms / 1000))}s</span>
              </summary>
              {c.output && <pre className="output">{c.output}</pre>}
            </details>
          ))}
          {task.stage === 'checking' && <p className="small muted" style={{ margin: 0 }}>Running the project's checks…</p>}
        </section>
      ) : null}

      {(task.review || task.stage === 'reviewing') && (
        <section>
          <h3 className="eyebrow">Second review</h3>
          {task.review ? (
            <>
              <p style={{ margin: 0, maxWidth: '72ch' }}>
                <span style={{ fontWeight: 600, color: task.review.verdict === 'approve' ? 'var(--accent)' : 'var(--red)' }}>
                  {task.review.verdict === 'approve' ? 'Approved. ' : 'Changes requested. '}
                </span>
                {task.review.summary}
              </p>
              {task.review.findings.length > 0 && (
                <ul className="findings">
                  {task.review.findings.map((f, i) => (
                    <li key={i}>
                      <span className={`sev sev-${f.severity}`}>{f.severity === 'must-fix' ? 'Must fix' : f.severity === 'should-fix' ? 'Should fix' : 'Nit'}</span>
                      <span className="what">
                        {f.file && <code>{f.file}</code>} {f.issue}
                        {f.suggestion && <span className="muted"> {f.suggestion}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {task.fixRounds > 0 && task.status === 'done' && <p className="small muted" style={{ margin: 0 }}>The agent made {task.fixRounds} round{task.fixRounds > 1 ? 's' : ''} of fixes after checks or review.</p>}
            </>
          ) : (
            <p className="small muted" style={{ margin: 0 }}>A second engineer is reviewing the change…</p>
          )}
        </section>
      )}

      {h && (
        <>
          <section>
            <h3 className="eyebrow">How to check it yourself</h3>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{h.howToTest}</p>
          </section>
          {h.risksRemaining.length > 0 && (
            <section>
              <h3 className="eyebrow">Worth knowing</h3>
              <ul style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>{h.risksRemaining.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </section>
          )}
          {h.changes.length > 0 && (
            <section>
              <h3 className="eyebrow">What changed</h3>
              <ul className="changes">{h.changes.map((c, i) => <li key={i}><code>{c.file}</code><span>{c.why}</span></li>)}</ul>
            </section>
          )}
          <section style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '14px 16px', border: '1px solid var(--line)', borderRadius: 11 }}>
            <span style={{ flex: '1 1 300px' }}>
              <span className="small muted" style={{ display: 'block' }}>Pull request</span>
              <span style={{ fontWeight: 500 }}>{h.prTitle}</span>
            </span>
            <button
              className="btn"
              onClick={async () => {
                await navigator.clipboard.writeText(`${h.prTitle}\n\n${h.prDescription}`)
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
            >
              {copied ? 'Copied' : 'Copy description'}
            </button>
          </section>
        </>
      )}

      {task.plan && (
        <details>
          <summary className="eyebrow" style={{ cursor: 'pointer' }}>The plan{task.plan.autoApproved ? ' (small and low-risk, went ahead on its own)' : ''}</summary>
          <div style={{ marginTop: 8 }}>
            <p style={{ margin: '0 0 6px' }}>{task.plan.summary}</p>
            <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>{task.plan.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
            <p className="small muted" style={{ margin: '6px 0 0' }}>Testing: {task.plan.testPlan}</p>
          </div>
        </details>
      )}
    </div>
  )
}

function Changes({ task }: { task: Task }) {
  const [d, setD] = useState<TaskDiff | null | undefined>(undefined)
  useEffect(() => {
    if (!task.worktree) { setD(null); return }
    window.cc.diff(task.id).then(setD)
  }, [task.id, task.updatedAt, task.worktree])
  if (d === undefined) return <p className="small muted" style={{ margin: 0 }}>Loading…</p>
  if (!d || (!d.diff && !d.untracked.length)) return <p className="muted" style={{ margin: 0 }}>Changes show up here once the agent commits its first step.</p>
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <pre className="output stat">{d.stat}</pre>
      {d.untracked.length > 0 && <p className="small muted" style={{ margin: 0 }}>New files not yet committed: {d.untracked.join(', ')}</p>}
      <pre className="diff" aria-label="Code changes">
        {d.diff.split('\n').map((l, i) => {
          if (l.startsWith('index ') || l.startsWith('+++') || l.startsWith('---')) return null
          const cls = l.startsWith('diff --git') ? 'dh' : l.startsWith('@@') ? 'dm' : l.startsWith('+') ? 'da' : l.startsWith('-') ? 'dd' : ''
          return <span key={i} className={cls}>{cls === 'dh' ? l.replace(/^diff --git a\/(.*) b\/.*$/, '$1') : l}{'\n'}</span>
        })}
      </pre>
      {d.truncated && <p className="small muted" style={{ margin: 0 }}>The change is too large to show in full here. Open the folder to see everything.</p>}
    </div>
  )
}

const KIND: Record<ActivityItem['kind'], [string, string]> = {
  say: ['Claude', 'var(--muted)'],
  tool: ['Action', 'var(--line)'],
  decision: ['Asked', 'var(--amber)'],
  progress: ['Progress', 'var(--accent)'],
  result: ['Summary', 'var(--accent)'],
  error: ['Problem', 'var(--red)'],
  info: ['Info', 'var(--muted)']
}

// Newest first; refreshes on its own while the agent works.
function Activity({ task, live }: { task: Task; live: boolean }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null)
  useEffect(() => {
    let alive = true
    const load = () => window.cc.activity(task.id).then((x) => alive && setItems(x))
    load()
    const t = live ? setInterval(load, 3000) : null
    return () => { alive = false; if (t) clearInterval(t) }
  }, [task.id, task.updatedAt, task.status, live])
  if (!items) return <p className="small muted" style={{ margin: 0 }}>Loading…</p>
  if (!items.length) return <p className="muted" style={{ margin: 0 }}>No activity yet.</p>
  return (
    <>
      {live && (
        <p style={{ margin: '0 0 14px', display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--amber)', fontWeight: 500 }}>
          <span className="pdot live" style={{ width: 7, height: 7, background: 'var(--amber)' }} />Live. New steps appear as the agent works.
        </p>
      )}
      <ol className="activity">
        {items.slice().reverse().map((a, i) => (
          <li key={i}>
            <span className="k">{KIND[a.kind][0]}</span>
            <span className="d" style={{ background: KIND[a.kind][1] }} />
            <span style={{ overflowWrap: 'anywhere', color: a.kind === 'error' ? 'var(--red)' : undefined }}>{a.text}</span>
          </li>
        ))}
      </ol>
    </>
  )
}
