import { useState } from 'react'
import type { AppState } from '../../preload'
import { TaskRow } from './Bits'
import PickUp from './PickUp'
import { byRecent, projectOf, routineOf } from './lib'

type Filter = 'all' | 'needs' | 'working' | 'ready' | 'stopped'

// Every task across projects, and where each one is in the routine.
export default function ActiveWork({ state, onOpenTask }: { state: AppState; onOpenTask: (id: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [pickUp, setPickUp] = useState(false)
  const real = state.tasks.slice().sort(byRecent)
  const r = (t: (typeof real)[number]) => routineOf(t, state.decisions)
  const groups: Record<Filter, typeof real> = {
    all: real.filter((t) => t.status !== 'done' || r(t).needsYou),
    needs: real.filter((t) => r(t).needsYou),
    working: real.filter((t) => r(t).running),
    ready: real.filter((t) => t.status === 'done'),
    stopped: real.filter((t) => t.status === 'stopped' || t.status === 'failed')
  }
  const FILTERS: [Filter, string][] = [['all', 'In progress'], ['needs', 'Needs you'], ['working', 'Working'], ['ready', 'Finished'], ['stopped', 'Stopped']]
  const rows = groups[filter]

  return (
    <div className="page">
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 }}>
        <div>
          <h1 className="h1">Active work</h1>
          <p className="lede">Every task across your projects, and where it is in the routine: plan, build, checks, review, ship.</p>
        </div>
        {!pickUp && <button className="btn" onClick={() => setPickUp(true)}>Pick up work from Claude Code</button>}
      </div>
      {pickUp && <div className="card" style={{ marginTop: 20 }}><PickUp onClose={() => setPickUp(false)} onImported={onOpenTask} /></div>}
      <div className="tabs" role="tablist" aria-label="Filter" style={{ marginTop: 26 }}>
        {FILTERS.map(([k, label]) => (
          <button key={k} role="tab" className="tab" aria-selected={filter === k} onClick={() => setFilter(k)}>
            {label} <span style={{ fontWeight: 400, color: 'var(--muted)' }}>{groups[k].length}</span>
          </button>
        ))}
      </div>
      <div className="list" style={{ marginTop: 16 }}>
        {rows.map((t) => <TaskRow key={t.id} task={t} project={projectOf(state.projects, t)} decisions={state.decisions} onOpen={onOpenTask} />)}
        {rows.length === 0 && <p className="muted" style={{ margin: 0, padding: 28, textAlign: 'center' }}>Nothing here right now.</p>}
      </div>
    </div>
  )
}
