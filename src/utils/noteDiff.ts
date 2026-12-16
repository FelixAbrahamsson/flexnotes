import { diffComm } from 'node-diff3'
import { htmlToPlainText } from './noteContentConverter'
import { tokenizeHtmlBlocks } from '@/services/noteMerge'
import type { ListItem, Note } from '@/types'

/**
 * Differences between two versions of a note, for showing a sync conflict:
 * the parts that differ, with a little unchanged context around them.
 */

/** A line of a note as shown in the diff: a list item or a line of text. */
export interface DiffLine {
  text: string
  /** List items and task items only */
  checked?: boolean
  indent?: number
  /** Text notes: the HTML block the line comes from (not shown) */
  html?: string
}

/** Which side changed a block, relative to the version both started from. */
export type ChangedBy = 'local' | 'server' | 'both'

export interface ChangeBlock {
  type: 'change'
  local: DiffLine[]
  server: DiffLine[]
  /** Unset when there's no common version to compare with. */
  changedBy?: ChangedBy
  /**
   * A list item that is in both versions, at different places (shown where
   * it is on this device). Its text etc. may differ too.
   */
  moved?: boolean
}

export type DiffBlock =
  | { type: 'same'; lines: DiffLine[] }
  /** Unchanged lines left out between changes */
  | { type: 'skipped'; count: number }
  | ChangeBlock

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

  let raw: RawBlock[]
  if (local.note_type === 'list' && server.note_type === 'list') {
    raw = diffLists(
      parseList(local.content),
      parseList(server.content),
      base?.note_type === 'list' ? parseList(base.content) : undefined
    )
  } else {
    const text = diffText(noteLines(local), noteLines(server))
    raw = text.blocks
    // The diff shows the text: say when the versions also differ in what it
    // leaves out (formatting, links, images, empty lines, dividers...)
    const textDiffers = raw.some((b) => b.type === 'change')
    if (
      local.note_type === server.note_type &&
      (text.markupDiffers ||
        imageSources(local.content) !== imageSources(server.content) ||
        (!textDiffers && local.content !== server.content))
    ) {
      other.push('Formatting, links, images or blank lines differ')
    }
  }

  const content = withContext(raw)
  const changeCount = content.filter((b) => b.type === 'change').length

  return {
    title: titleL !== titleS ? { local: titleL, server: titleS } : undefined,
    other,
    content,
    changeCount,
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

/**
 * Lines of an HTML note: the text of each block, with the tick of task list
 * items.
 */
function htmlLines(html: string): DiffLine[] {
  const lines: DiffLine[] = []
  for (const block of tokenizeHtmlBlocks(html ?? '')) {
    // A task item's tick is in the same block as its text (blocks end after
    // the item's paragraph), and goes on its first line only
    const check = block.match(/<li[^>]*data-checked="(true|false)"/i)
    let checked = check ? check[1] === 'true' : undefined
    const text = htmlToPlainText(block)
    for (const t of text === '' ? [] : text.split('\n')) {
      lines.push({ text: t, html: block, ...(checked === undefined ? {} : { checked }) })
      checked = undefined
    }
  }
  return lines
}

/** The whole note as lines: list items (with tick and indent) or lines of text. */
export function noteLines(v: Pick<Version, 'content' | 'note_type'>): DiffLine[] {
  return v.note_type === 'list' ? parseList(v.content).map(toLine) : htmlLines(v.content)
}

function toLine(item: ListItem): DiffLine {
  return { text: item.text, checked: item.checked, indent: item.indent ?? 0 }
}

function sameItem(a: ListItem, b: ListItem): boolean {
  return a.text === b.text && a.checked === b.checked && (a.indent ?? 0) === (b.indent ?? 0)
}

/** Unchanged runs and changes, before context is trimmed. */
type RawBlock = { type: 'same'; lines: DiffLine[] } | ChangeBlock

/**
 * A block's HTML without the list and code-block wrappers it may carry
 * (the first item of a list includes the opening <ul>, for example), which
 * change when lines are added around it.
 */
function normalizeBlock(html = ''): string {
  return html
    .replace(/<\/?(?:ul|ol)\b[^>]*>/gi, '')
    .replace(/<pre\b[^>]*>\s*<code\b[^>]*>|<\/code>\s*<\/pre>/gi, '')
    .replace(/\n+$/, '')
}

/** All image sources in an HTML note, in order. */
function imageSources(html: string): string {
  return [...(html ?? '').matchAll(/<img[^>]*\bsrc="([^"]*)"/gi)].map((m) => m[1]).join('\n')
}

/**
 * Line diff of text notes. `markupDiffers`: lines shown as unchanged come
 * from HTML that differs (formatting, links...).
 */
function diffText(local: DiffLine[], server: DiffLine[]): { blocks: RawBlock[]; markupDiffers: boolean } {
  const key = (l: DiffLine) => `${l.checked ?? ''}|${l.text}`
  const blocks: RawBlock[] = []
  let markupDiffers = false
  let i = 0
  let j = 0
  for (const part of diffComm(local.map(key), server.map(key))) {
    if (part.common) {
      const lines = part.common.map(() => {
        if (normalizeBlock(local[i].html) !== normalizeBlock(server[j].html)) markupDiffers = true
        j++
        return local[i++]
      })
      blocks.push({ type: 'same', lines })
    } else {
      const l = local.slice(i, (i += part.buffer1?.length ?? 0))
      const s = server.slice(j, (j += part.buffer2?.length ?? 0))
      blocks.push({ type: 'change', local: l, server: s })
    }
  }
  return { blocks, markupDiffers }
}

/**
 * List items have stable ids: line them up by id, so an item edited on one
 * side shows as that item changed rather than as one removed and one added,
 * and an item moved on one side shows as moved.
 */
function diffLists(local: ListItem[], server: ListItem[], base?: ListItem[]): RawBlock[] {
  const localById = new Map(local.map((i) => [i.id, i]))
  const serverById = new Map(server.map((i) => [i.id, i]))
  const baseById = base && new Map(base.map((i) => [i.id, i]))

  const parts = diffComm(local.map((i) => i.id), server.map((i) => i.id))

  // To tell which side moved an item: compare its order relative to items
  // in the same order on both sides (that are in the base too). Unlike its
  // neighbours, these don't change when items are added nearby or moved
  // along with it.
  const positions = (items: ListItem[]) => new Map(items.map((item, i) => [item.id, i]))
  const localPos = positions(local)
  const serverPos = positions(server)
  const basePos = base && positions(base)
  const anchors = basePos
    ? parts.flatMap((p) => p.common ?? []).filter((id) => basePos.has(id))
    : []
  const movedOn = (pos: Map<string, number>, id: string) =>
    anchors.some(
      (a) => a !== id && (basePos!.get(id)! < basePos!.get(a)!) !== (pos.get(id)! < pos.get(a)!)
    )

  /** Who changed (or added, removed or moved) one item, compared with the base. */
  const changedBy = (id: string, moved: boolean): ChangedBy | undefined => {
    if (!baseById || !basePos) return undefined
    const b = baseById.get(id)
    const l = localById.get(id)
    const s = serverById.get(id)
    let lChanged = !b ? !!l : !l || !sameItem(l, b)
    let sChanged = !b ? !!s : !s || !sameItem(s, b)
    if (moved && b) {
      lChanged ||= movedOn(localPos, id)
      sChanged ||= movedOn(serverPos, id)
    }
    return lChanged && sChanged ? 'both' : lChanged ? 'local' : sChanged ? 'server' : undefined
  }

  const out: RawBlock[] = []
  const pushSame = (line: DiffLine) => {
    const last = out.at(-1)
    if (last?.type === 'same') last.lines.push(line)
    else out.push({ type: 'same', lines: [line] })
  }
  // Neighbouring changes share a block when the same side made them
  const pushChange = (l: ListItem | undefined, s: ListItem | undefined, moved = false) => {
    const id = (l ?? s)!.id
    const by = changedBy(id, moved)
    const last = out.at(-1)
    if (!moved && last?.type === 'change' && !last.moved && last.changedBy === by) {
      if (l) last.local.push(toLine(l))
      if (s) last.server.push(toLine(s))
      return
    }
    out.push({
      type: 'change',
      local: l ? [toLine(l)] : [],
      server: s ? [toLine(s)] : [],
      changedBy: by,
      ...(moved ? { moved: true } : {}),
    })
  }

  for (const part of parts) {
    if (part.common) {
      for (const id of part.common) {
        const l = localById.get(id)!
        const s = serverById.get(id)!
        if (sameItem(l, s)) pushSame(toLine(l))
        else pushChange(l, s)
      }
      continue
    }
    for (const id of part.buffer1 ?? []) {
      // In both versions but elsewhere: shown once, where it is here
      const s = serverById.get(id)
      pushChange(localById.get(id), s, s !== undefined)
    }
    for (const id of part.buffer2 ?? []) {
      if (!localById.has(id)) pushChange(undefined, serverById.get(id))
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
