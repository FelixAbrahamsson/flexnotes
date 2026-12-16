import { describe, it, expect } from 'vitest'
import { diffNotes, noteLines, type DiffBlock } from './noteDiff'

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
        : `${b.moved ? 'moved ' : ''}~ [${b.local.map((l) => l.text).join(', ')}] / [${b.server.map((l) => l.text).join(', ')}]` +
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

describe('diffNotes list attribution', () => {
  const abcd = ['a', 'b', 'c', 'd'].map((id) => ({ id, text: id }))
  const order = (ids: string) => ids.split('').map((id) => ({ id, text: id }))

  it('shows a moved item once, as moved, by the side that moved it', () => {
    const diff = diffNotes(list(abcd), list(order('bcda')), list(abcd))
    expect(diff.changeCount).toBe(1)
    expect(show(diff.content)).toEqual(['moved ~ [a] / [a] (server)', '= b', '… 2'])
  })

  it('handles neighbours swapped on this device', () => {
    const diff = diffNotes(list(order('bacd')), list(abcd), list(abcd))
    expect(diff.changeCount).toBe(1)
    const block = diff.content.find((b) => b.type === 'change')!
    expect(block).toMatchObject({ moved: true, changedBy: 'local' })
  })

  it('shows a move combined with an edit on the other side', () => {
    const server = abcd.map((i) => (i.id === 'a' ? { ...i, text: 'A!' } : i))
    const diff = diffNotes(list(order('bcda')), list(server), list(abcd))
    const block = diff.content.find((b) => b.type === 'change')!
    expect(block).toMatchObject({ moved: true, changedBy: 'both' })
    expect(show([block])).toEqual(['moved ~ [a] / [A!] (both)'])
  })

  it('attributes a parent dragged with its children to the side that moved them', () => {
    const base = order('PCdef')
    const local = base.map((i) => (i.id === 'C' ? { ...i, text: 'C edited' } : i))
    const diff = diffNotes(list(local), list(order('defPC')), list(base))
    const moved = diff.content.filter((b) => b.type === 'change')
    expect(moved).toHaveLength(2)
    expect(moved[0]).toMatchObject({ moved: true, changedBy: 'server' })
    // C: moved on the server, edited here
    expect(moved[1]).toMatchObject({ moved: true, changedBy: 'both' })
  })

  it('does not count an item added next to a moved one as moving it', () => {
    const diff = diffNotes(
      list([...order('ab'), { id: 'x', text: 'x' }, ...order('cde')]),
      list(order('abdec')),
      list(order('abcde'))
    )
    const moved = diff.content.find((b) => b.type === 'change' && b.moved)
    expect(moved).toMatchObject({ changedBy: 'server' })
  })

  it('keeps neighbouring edits by different sides apart', () => {
    const local = abcd.map((i) => (i.id === 'b' ? { ...i, text: 'b here' } : i))
    const server = abcd.map((i) => (i.id === 'c' ? { ...i, text: 'c there' } : i))
    const diff = diffNotes(list(local), list(server), list(abcd))
    expect(show(diff.content)).toEqual([
      '= a',
      '~ [b here] / [b] (local)',
      '~ [c] / [c there] (server)',
      '= d',
    ])
  })

  it('keeps items appended on each side apart', () => {
    const diff = diffNotes(
      list([...abcd, { id: 'x', text: 'mine' }]),
      list([...abcd, { id: 'y', text: 'theirs' }]),
      list(abcd)
    )
    expect(show(diff.content).slice(-2)).toEqual(['~ [mine] / [] (local)', '~ [] / [theirs] (server)'])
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

describe('diffNotes for markdown', () => {
  const md = (html: string) => ({ ...text(html), note_type: 'markdown' as const })

  it('never calls versions that differ only in formatting the same', () => {
    const diff = diffNotes(md('<p><strong>hi</strong></p>'), md('<p><em>hi</em></p>'))
    expect(diff.changeCount).toBe(0)
    expect(diff.other).toEqual(['Formatting, links, images or blank lines differ'])
  })

  it('reports formatting differences next to text differences', () => {
    const diff = diffNotes(
      md('<p><a href="https://a">link</a></p><p>same</p><p>one</p>'),
      md('<p><a href="https://b">link</a></p><p>same</p><p>two</p>')
    )
    expect(diff.changeCount).toBe(1)
    expect(diff.other).toEqual(['Formatting, links, images or blank lines differ'])
  })

  it('reports a replaced image, which has no text', () => {
    const diff = diffNotes(md('<p>hi</p><img src="a.png">'), md('<p>hi</p><img src="b.png">'))
    expect(diff.other).toEqual(['Formatting, links, images or blank lines differ'])
  })

  it('never calls versions differing only in empty lines or dividers the same', () => {
    expect(diffNotes(md('<p>a</p><p></p><p>b</p>'), md('<p>a</p><p>b</p>')).other).toEqual([
      'Formatting, links, images or blank lines differ',
    ])
    expect(diffNotes(md('<p>a</p><hr><p>b</p>'), md('<p>a</p><p>b</p>')).other).toEqual([
      'Formatting, links, images or blank lines differ',
    ])
  })

  it('does not report formatting when an item is added at the top of a list', () => {
    const diff = diffNotes(
      md('<ul><li><p>new</p></li><li><p>one</p></li><li><p>two</p></li></ul>'),
      md('<ul><li><p>one</p></li><li><p>two</p></li></ul>')
    )
    expect(diff.changeCount).toBe(1)
    expect(diff.other).toEqual([])
  })

  it('does not report formatting for plain text changes', () => {
    const diff = diffNotes(md('<p>same</p><p>one</p>'), md('<p>same</p><p>two</p>'))
    expect(diff.other).toEqual([])
  })

  it('reports inline code formatting next to a text change', () => {
    const diff = diffNotes(
      md('<p><code>x</code></p><p>one</p>'),
      md('<p>x</p><p>two</p>')
    )
    expect(diff.other).toEqual(['Formatting, links, images or blank lines differ'])
  })

  it('does not tick the line after an empty task item', () => {
    const lines = noteLines(
      md('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label></label><div><p></p></div></li></ul><p>after</p>')
    )
    expect(lines).toEqual([expect.objectContaining({ text: 'after' })])
    expect(lines[0].checked).toBeUndefined()
  })

  it('shows task item ticks', () => {
    const task = (checked: boolean) =>
      `<ul data-type="taskList"><li data-type="taskItem" data-checked="${checked}"><label><input type="checkbox"></label><div><p>ship it</p></div></li></ul>`
    const diff = diffNotes(md(task(true)), md(task(false)))
    const block = diff.content.find((b) => b.type === 'change')!
    expect(block).toMatchObject({
      local: [{ text: 'ship it', checked: true }],
      server: [{ text: 'ship it', checked: false }],
    })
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
