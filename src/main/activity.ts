// Turns raw stream-json lines into a short, readable activity log for a task.
export interface ActivityItem {
  kind: 'say' | 'tool' | 'decision' | 'progress' | 'result' | 'error' | 'info'
  text: string
}

const short = (s: unknown, n = 140) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function describeTool(name: string, input: Record<string, unknown>): ActivityItem {
  if (name === 'mcp__cc__request_decision') return { kind: 'decision', text: `Asked you: ${short(input.question)}` }
  if (name === 'mcp__cc__repo_map') return { kind: 'tool', text: input.folder ? `Mapped ${short(input.folder)}` : 'Looked at the repo map' }
  if (name === 'mcp__cc__find_symbol') return { kind: 'tool', text: `Looked up ${short(input.name)}` }
  if (name === 'mcp__cc__related_files') return { kind: 'tool', text: `Checked what's connected to ${short(input.path)}` }
  if (name === 'mcp__cc__recent_changes') return { kind: 'tool', text: input.path ? `Read history of ${short(input.path)}` : 'Read recent history' }
  if (name === 'mcp__cc__delegate_to_model') return { kind: 'tool', text: `Asked ${input.model}: ${short(input.job)}` }
  if (name === 'mcp__cc__submit_plan') return { kind: 'decision', text: `Planned (${input.size}, ${input.risk} risk): ${short(input.summary)}` }
  if (name === 'mcp__cc__finish_task') return { kind: 'progress', text: `Handed over: ${short(input.summary)}` }
  if (name === 'mcp__cc__report_review')
    return { kind: 'decision', text: `Review: ${input.verdict === 'approve' ? 'approved' : 'changes needed'}. ${short(input.summary)}` }
  if (name === 'mcp__cc__report_progress') return { kind: 'progress', text: `${input.percent}% · ${short(input.note)}` }
  switch (name) {
    case 'Bash':
      return { kind: 'tool', text: `Ran: ${short(input.command, 120)}` }
    case 'Read':
      return { kind: 'tool', text: `Read ${short(input.file_path)}` }
    case 'Edit':
    case 'MultiEdit':
      return { kind: 'tool', text: `Edited ${short(input.file_path)}` }
    case 'Write':
      return { kind: 'tool', text: `Wrote ${short(input.file_path)}` }
    case 'Glob':
    case 'Grep':
      return { kind: 'tool', text: `Searched for ${short(input.pattern, 80)}` }
    case 'WebSearch':
      return { kind: 'tool', text: `Searched the web: ${short(input.query, 100)}` }
    case 'WebFetch':
      return { kind: 'tool', text: `Read ${short(input.url, 100)}` }
    default:
      return { kind: 'tool', text: `Used ${name}` }
  }
}

export function toActivity(lines: string[], limit = 80): ActivityItem[] {
  const out: ActivityItem[] = []
  for (const line of lines) {
    let e: Record<string, any>
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e.type === 'assistant' && e.parent_tool_use_id == null) {
      for (const block of e.message?.content ?? []) {
        if (block.type === 'text' && block.text?.trim()) out.push({ kind: 'say', text: short(block.text, 400) })
        if (block.type === 'tool_use') out.push(describeTool(block.name, block.input ?? {}))
      }
    } else if (e.type === 'system' && e.subtype === 'init') {
      out.push({ kind: 'info', text: `Session started (${e.model ?? 'Claude'})` })
    } else if (e.type === 'system' && e.subtype === 'api_retry') {
      out.push({ kind: 'info', text: `Retrying after ${e.error ?? 'an error'}…` })
    } else if (e.type === 'system' && e.subtype === 'permission_denied') {
      out.push({ kind: 'error', text: 'A tool call was blocked by the safety rules' })
    } else if (e.type === 'result') {
      out.push({ kind: e.is_error ? 'error' : 'result', text: short(e.result ?? (e.is_error ? 'Failed' : 'Finished'), 400) })
      for (const d of e.permission_denials ?? []) {
        const cmd = d.tool_input?.command ? `: ${short(d.tool_input.command, 80)}` : ''
        out.push({ kind: 'error', text: `Blocked ${d.tool_name}${cmd}` })
      }
    } else if (e.type === 'cc_marker') {
      out.push({ kind: 'info', text: String(e.text) })
    } else if (e.type === 'cc_check') {
      out.push({ kind: e.ok ? 'progress' : 'error', text: `${e.ok ? 'Passed' : 'Failed'}: ${e.name} (${short(e.command, 80)}, ${Math.round((e.ms ?? 0) / 1000)}s)` })
    } else if (e.type === 'cc_helper') {
      out.push({ kind: 'info', text: `${e.model} answered in ${Math.round((e.ms ?? 0) / 1000)}s` })
    } else if (e.type === 'cc_stderr' || e.type === 'cc_error') {
      out.push({ kind: 'error', text: short(e.text ?? e.message, 300) })
    }
  }
  return out.slice(-limit)
}
