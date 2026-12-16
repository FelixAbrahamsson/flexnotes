import { describe, it, expect } from 'vitest'
import { diffNotes, type DiffBlock } from './noteDiff'

type Item = { id: string; text: string; checked?: boolean; indent?: number }

const list = (items: Item[], title = 'T') => ({
  title,
  note_type: 'list' as const,
  is_archived: false,
  is_deleted: false,
  content: JSON.stringify({
    items: items.map((i) => ({ checked: false, indent: 0, ...i })),
  }),
})

const text = (html: string, title = 'T') => ({
  title,
  note_type: 'text' as const,
  is_archived: false,
  is_deleted: false,
  content: html,
})

const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `i${i}`, text: `item ${i}` }))

/** Compact rendering of the blocks, for readable expectations. */
const show = (blocks: DiffBlock[]) =>
  blocks.map((b) =>
    b.type === 'same'
      ? `= ${b.lines.map((l) => l.text).join(', ')}`
      : b.type === 'skipped'
        ? `… ${b.count}`
        : `~ [${b.local.map((l) => l.text).join(', ')}] / [${b.server.map((l) => l.text).join(', ')}]` +
          (b.changedBy ? ` (${b.changedBy})` : '')
  )

describe('diffNotes for lists', () => {
  it('shows only the changed item with context, beyond the first few items', () => {
    const base = items(20)
    const local = base.map((i) => (i.id === 'i10' ? { ...i, text: 'ten here' } : i))
    const server = base.map((i) => (i.id === 'i10' ? { ...i, text: 'ten there' } : i))
    const diff = diffNotes(list(local), list(server), list(base))

    expect(diff.changeCount).toBe(1)
    expect(show(diff.content)).toEqual([
      '… 9',
      '= item 9',
      '~ [ten here] / [ten there] (both)',
      '= item 11',
      '… 8',
    ])
  })

  it('reports ticks and indent changes, which have the same text', () => {
    const base = items(3)
    const local = base.map((i) => (i.id === 'i0' ? { ...i, checked: true } : i))
    const server = base.map((i) => (i.id === 'i2' ? { ...i, indent: 1 } : i))
    const diff = diffNotes(list(local), list(server), list(base))

    expect(show(diff.content)).toEqual([
      '~ [item 0] / [item 0] (local)',
      '= item 1',
      '~ [item 2] / [item 2] (server)',
    ])
    const first = diff.content[0] as Extract<DiffBlock, { type: 'change' }>
    expect(first.local[0].checked).toBe(true)
    expect(first.server[0].checked).toBe(false)
  })

  it('says which side added or removed items', () => {
    const base = items(3)
    const local = [...base, { id: 'new', text: 'added here' }]
    const server = base.filter((i) => i.id !== 'i1')
    const diff = diffNotes(list(local), list(server), list(base))

    expect(show(diff.content)).toEqual([
      '= item 0',
      '~ [item 1] / [] (server)',
      '= item 2',
      '~ [added here] / [] (local)',
    ])
  })

  it('works without a base, just not saying who changed what', () => {
    const diff = diffNotes(list([{ id: 'a', text: 'x' }]), list([{ id: 'a', text: 'y' }]))
    expect(show(diff.content)).toEqual(['~ [x] / [y]'])
  })

  it('has no changes for identical content', () => {
    const diff = diffNotes(list(items(5)), list(items(5)))
    expect(diff.changeCount).toBe(0)
    expect(show(diff.content)).toEqual(['… 5'])
  })
})

describe('diffNotes for text', () => {
  it('diffs lines of the plain text', () => {
    const diff = diffNotes(
      text('<p>one</p><p>two</p><p>three</p>'),
      text('<p>one</p><p>TWO</p><p>three</p>')
    )
    expect(show(diff.content)).toEqual(['= one', '~ [two] / [TWO]', '= three'])
  })
})

describe('diffNotes metadata', () => {
  it('reports title, trash and type differences', () => {
    const diff = diffNotes(
      { ...text('<p>a</p>', 'Mine'), is_deleted: true },
      list([{ id: 'a', text: 'a' }], 'Theirs')
    )
    expect(diff.title).toEqual({ local: 'Mine', server: 'Theirs' })
    expect(diff.other).toEqual([
      'Note type: text here, list on the server',
      'In the trash on this device',
    ])
  })
})
