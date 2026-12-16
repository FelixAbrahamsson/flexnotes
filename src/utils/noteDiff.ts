import { diffComm } from 'node-diff3'
import { htmlToPlainText } from './noteContentConverter'
import type { ListItem, Note } from '@/types'

/**
 * Differences between two versions of a note, for showing a sync conflict:
 * the parts that differ, with a little unchanged context around them.
 */

/** A line of a note as shown in the diff: a list item or a line of text. */
export interface DiffLine {
  text: string
  /** List items only */
  checked?: boolean
  indent?: number
}

/** Which side changed a block, relative to the version both started from. */
export type ChangedBy = 'local' | 'server' | 'both'

export type DiffBlock =
  | { type: 'same'; lines: DiffLine[] }
  /** Unchanged lines left out between changes */
  | { type: 'skipped'; count: number }
  | { type: 'change'; local: DiffLine[]; server: DiffLine[]; changedBy?: ChangedBy }

export interface NoteDiff {
  title?: { local: string; server: string }
  /** Short descriptions of other differences (type, archived, trash...) */
  other: string[]
  content: DiffBlock[]
  /** Number of change blocks in `content` */
  changeCount: number
}

type Version = Pick<Note, 'title' | 'content' | 'note_type' | 'is_archived' | 'is_deleted'>

/** Unchanged lines kept on each side of a change. */
const CONTEXT = 1

export function diffNotes(local: Version, server: Version, base?: Version): NoteDiff {
  const other: string[] = []
  if (local.note_type !== server.note_type) {
    other.push(`Note type: ${local.note_type} here, ${server.note_type} on the server`)
  }
  if (!!local.is_deleted !== !!server.is_deleted) {
    other.push(local.is_deleted ? 'In the trash on this device' : 'In the trash on the server')
  }
  if (!!local.is_archived !== !!server.is_archived) {
    other.push(local.is_archived ? 'Archived on this device' : 'Archived on the server')
  }

  const titleL = local.title ?? ''
  const titleS = server.title ?? ''

  const raw =
    local.note_type === 'list' && server.note_type === 'list'
      ? diffLists(
          parseList(local.content),
          parseList(server.content),
          base?.note_type === 'list' ? parseList(base.content) : undefined
        )
      : diffText(toLines(local), toLines(server))

  const content = withContext(raw)
  return {
    title: titleL !== titleS ? { local: titleL, server: titleS } : undefined,
    other,
    content,
    changeCount: content.filter((b) => b.type === 'change').length,
  }
}

function parseList(content: string): ListItem[] {
  try {
    const items = JSON.parse(content || '{"items":[]}').items
    return Array.isArray(items) ? items : []
  } catch {
    return []
  }
}

function toLines(v: Pick<Version, 'content' | 'note_type'>): DiffLine[] {
  const text = v.note_type === 'list'
    ? parseList(v.content).map((i) => i.text).join('\n')
    : htmlToPlainText(v.content ?? '')
  return text === '' ? [] : text.split('\n').map((t) => ({ text: t }))
}

/** The whole note as lines: list items (with tick and indent) or lines of text. */
export function noteLines(v: Pick<Version, 'content' | 'note_type'>): DiffLine[] {
  return v.note_type === 'list' ? parseList(v.content).map(toLine) : toLines(v)
}

function toLine(item: ListItem): DiffLine {
  return { text: item.text, checked: item.checked, indent: item.indent ?? 0 }
}

function sameItem(a: ListItem, b: ListItem): boolean {
  return a.text === b.text && a.checked === b.checked && (a.indent ?? 0) === (b.indent ?? 0)
}

/** Unchanged runs and changes, before context is trimmed. */
type RawBlock =
  | { type: 'same'; lines: DiffLine[] }
  | { type: 'change'; local: DiffLine[]; server: DiffLine[]; changedBy?: ChangedBy }

function diffText(local: DiffLine[], server: DiffLine[]): RawBlock[] {
  return diffComm(
    local.map((l) => l.text),
    server.map((l) => l.text)
  ).map((part) =>
    'common' in part
      ? { type: 'same' as const, lines: part.common!.map((text) => ({ text })) }
      : {
          type: 'change' as const,
          local: part.buffer1.map((text) => ({ text })),
          server: part.buffer2.map((text) => ({ text })),
        }
  )
}

/**
 * List items have stable ids: line them up by id, so an item edited on one
 * side shows as that item changed rather than as one removed and one added.
 */
function diffLists(local: ListItem[], server: ListItem[], base?: ListItem[]): RawBlock[] {
  const localById = new Map(local.map((i) => [i.id, i]))
  const serverById = new Map(server.map((i) => [i.id, i]))
  const baseById = base && new Map(base.map((i) => [i.id, i]))

  // Who changed an item: compared with the base where there is one
  const changedBy = (id: string): ChangedBy | undefined => {
    if (!baseById) return undefined
    const b = baseById.get(id)
    const l = localById.get(id)
    const s = serverById.get(id)
    const lChanged = !b ? !!l : !l || !sameItem(l, b)
    const sChanged = !b ? !!s : !s || !sameItem(s, b)
    return lChanged && sChanged ? 'both' : lChanged ? 'local' : sChanged ? 'server' : undefined
  }
  const combine = (ids: string[]): ChangedBy | undefined => {
    const all = new Set(ids.map(changedBy).filter((c) => c !== undefined))
    return all.size === 0 ? undefined : all.size === 1 ? [...all][0] : 'both'
  }

  const out: RawBlock[] = []
  // Ids of the items in each change block, to work out who changed it
  const blockIds = new Map<RawBlock, string[]>()
  const pushSame = (line: DiffLine) => {
    const last = out.at(-1)
    if (last?.type === 'same') last.lines.push(line)
    else out.push({ type: 'same', lines: [line] })
  }
  const pushChange = (l: ListItem[], s: ListItem[]) => {
    const last = out.at(-1)
    const ids = [...l, ...s].map((i) => i.id)
    if (last?.type === 'change') {
      // Merge adjacent changes into one block
      last.local.push(...l.map(toLine))
      last.server.push(...s.map(toLine))
      const allIds = [...(blockIds.get(last) ?? []), ...ids]
      blockIds.set(last, allIds)
      last.changedBy = combine(allIds)
    } else {
      const block: RawBlock = { type: 'change', local: l.map(toLine), server: s.map(toLine), changedBy: combine(ids) }
      blockIds.set(block, ids)
      out.push(block)
    }
  }
  for (const part of diffComm(local.map((i) => i.id), server.map((i) => i.id))) {
    if ('common' in part) {
      for (const id of part.common!) {
        const l = localById.get(id)!
        const s = serverById.get(id)!
        if (sameItem(l, s)) pushSame(toLine(l))
        else pushChange([l], [s])
      }
    } else {
      pushChange(
        part.buffer1.map((id) => localById.get(id)!),
        part.buffer2.map((id) => serverById.get(id)!)
      )
    }
  }
  return out
}

/** Keep a little unchanged context around changes and collapse the rest. */
function withContext(raw: RawBlock[]): DiffBlock[] {
  const out: DiffBlock[] = []
  raw.forEach((block, i) => {
    if (block.type === 'change') {
      out.push(block)
      return
    }
    const before = i > 0 ? CONTEXT : 0 // context after the previous change
    const after = i < raw.length - 1 ? CONTEXT : 0 // context before the next one
    const { lines } = block
    if (lines.length <= before + after + 1) {
      out.push(block)
      return
    }
    if (before > 0) out.push({ type: 'same', lines: lines.slice(0, before) })
    out.push({ type: 'skipped', count: lines.length - before - after })
    if (after > 0) out.push({ type: 'same', lines: lines.slice(lines.length - after) })
  })
  return out
}
