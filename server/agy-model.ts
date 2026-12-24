import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Message } from '../src/types.ts'
import { modelId } from './models.ts'

type Turn = { start: number; end?: number; model?: string }

// ACP session/resume returns the selection for the resumed session, not the
// model behind the prior answer. Keep only timestamps and the final response ID.
export function parseTurns(log: string): Turn[] {
  const turns: Turn[] = []
  for (const line of log.split('\n')) {
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      return []
    }
    if (!row || typeof row !== 'object') return []
    const at = Date.parse(row.created_at)
    if (row.type === 'USER_INPUT') {
      turns.push({ start: at })
    } else if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && row.status === 'DONE') {
      const turn = turns.at(-1)
      if (turn) {
        turn.end = at
        turn.model = modelId(row.model)
      }
    }
  }
  return turns
}

export function readTurns(session: string): Turn[] {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session)) return []
  const file = join(
    homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    session,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  )
  let fd
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    const length = Math.min(size, 4 * 1024 * 1024)
    const chunk = Buffer.alloc(length)
    if (readSync(fd, chunk, 0, length, size - length) !== length) return []
    const start = length === size ? 0 : chunk.indexOf(10) + 1
    if (length !== size && !start) return []
    return parseTurns(chunk.toString('utf8', start))
  } catch {
    return []
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function turnModel(turns: Turn[], start: number, end: number) {
  // Antigravity records whole seconds. Never borrow an answer from another turn.
  const min = Math.floor(start / 1000) * 1000
  const matches = turns.filter((t) => t.start >= min && t.start <= end)
  if (matches.length !== 1) return
  const hit = matches[0]
  if (hit.end !== undefined && hit.end >= hit.start && hit.end <= end && hit.model)
    return { id: hit.model, source: 'turn' as const }
}

export function reconcileAgyLabels(messages: Message[], session?: string) {
  const old = messages.filter(
    (m) => m.from === 'antigravity' && m.state === 'done' && m.reportedModel?.source === 'session',
  )
  if (!old.length) return
  const turns = session ? readTurns(session) : []
  const starts = new Map(messages.filter((m) => m.from === 'host').map((m) => [m.id, m.time]))
  for (const m of old) {
    const start = starts.get(m.round)
    const verified = start !== undefined && turnModel(turns, start, m.time)
    if (verified) m.reportedModel = verified
  }
}
