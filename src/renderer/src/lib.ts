import type { Task } from '../../preload'

export const STATUS: Record<Task['status'], { label: string; fg: string; dot: string; seg: string }> = {
  running: { label: 'Working', fg: '#1E5A4C', dot: '#2F8A5E', seg: '' },
  waiting: { label: 'Waiting on you', fg: '#8A5A12', dot: '#D9A35B', seg: '#D9A35B' },
  queued: { label: 'Queued', fg: '#6B6862', dot: '#CFCAC0', seg: '#E2DFD8' },
  done: { label: 'Done', fg: '#6B6862', dot: '#B8B4AB', seg: '' },
  failed: { label: 'Needs a look', fg: '#9B3A33', dot: '#C4574F', seg: '#E8B4AE' },
  stopped: { label: 'Stopped', fg: '#6B6862', dot: '#B8B4AB', seg: '#E2DFD8' }
}

// SQLite datetime('now') is UTC without a zone.
export function parseDbTime(s: string): Date {
  return new Date(s.replace(' ', 'T') + 'Z')
}

export function ago(s: string): string {
  const mins = Math.round((Date.now() - parseDbTime(s).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.round(mins / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export function greeting(): string {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.'
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
export const countWord = (n: number) => WORDS[n] ?? String(n)

export const isToday = (s: string | null) => !!s && parseDbTime(s).toDateString() === new Date().toDateString()

// "Error invoking remote method 'x': Error: message" -> "message"
export const cleanError = (e: unknown) =>
  String(e).replace(/^Error: /, '').replace(/^Error invoking remote method '[^']+': /, '').replace(/^Error: /, '')
