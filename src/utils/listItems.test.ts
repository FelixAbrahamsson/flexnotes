import { describe, it, expect } from 'vitest'
import {
  getDisplayedItemWithChildren,
  getDisplayedNeighbors,
  getItemWithChildren,
  removeItems,
  restoreItems,
} from './listItems'

const item = (id: string, indent = 0) => ({ id, indent })

describe('getItemWithChildren', () => {
  it('returns just the item when it has no children', () => {
    const list = [item('a'), item('b'), item('c')]
    expect(getItemWithChildren('b', list)).toEqual(['b'])
  })

  it('includes contiguous deeper-indented descendants', () => {
    const list = [item('a'), item('b'), item('b1', 1), item('b2', 1), item('c')]
    expect(getItemWithChildren('b', list)).toEqual(['b', 'b1', 'b2'])
  })

  it('includes nested grandchildren but stops at a shallower sibling', () => {
    const list = [
      item('a'),
      item('a1', 1),
      item('a1x', 2),
      item('b'), // back to indent 0 - not a descendant of a
    ]
    expect(getItemWithChildren('a', list)).toEqual(['a', 'a1', 'a1x'])
  })

  it('treats a missing indent as level 0', () => {
    const list = [{ id: 'a' }, { id: 'b' }]
    expect(getItemWithChildren('a', list)).toEqual(['a'])
  })

  it('returns an empty array when the item is not found', () => {
    expect(getItemWithChildren('missing', [item('a')])).toEqual([])
  })
})

describe('getDisplayedNeighbors', () => {
  const items = [
    { id: 'a', checked: false },
    { id: 'x', checked: true },
    { id: 'b', checked: false },
    { id: 'y', checked: true },
  ]
  const ids = (id: string) => {
    const { prev, next } = getDisplayedNeighbors(id, items)
    return [prev?.id, next?.id]
  }

  it('only considers items in the same section', () => {
    expect(ids('a')).toEqual([undefined, 'b'])
    expect(ids('b')).toEqual(['a', undefined])
    expect(ids('y')).toEqual(['x', undefined])
  })

  it('returns nothing for an unknown item', () => {
    expect(ids('nope')).toEqual([undefined, undefined])
  })
})

describe('getDisplayedItemWithChildren', () => {
  const li = (id: string, indent = 0, checked = false) => ({ id, indent, checked })

  it('includes only descendants in the same section as the item', () => {
    const list = [li('p'), li('c1', 1, true), li('c2', 1), li('c3', 2), li('s')]
    expect(getDisplayedItemWithChildren('p', list)).toEqual(['p', 'c2', 'c3'])
  })

  it('works for a ticked item', () => {
    const list = [li('p', 0, true), li('c1', 1), li('c2', 1, true)]
    expect(getDisplayedItemWithChildren('p', list)).toEqual(['p', 'c2'])
  })
})

describe('removeItems / restoreItems', () => {
  const ids = (list: { id: string }[]) => list.map((i) => i.id)
  const list = [item('a'), item('b'), item('c'), item('d'), item('e')]

  it('round-trips contiguous and scattered removals', () => {
    for (const toRemove of [['b', 'c'], ['a', 'e'], ['a', 'c', 'e'], ['a', 'b', 'c', 'd', 'e']]) {
      const { items, removed } = removeItems(list, toRemove)
      expect(ids(items)).toEqual(ids(list).filter((id) => !toRemove.includes(id)))
      expect(ids(restoreItems(items, removed))).toEqual(ids(list))
    }
  })

  it('keeps items added after the removal', () => {
    const { items, removed } = removeItems(list, ['c'])
    const edited = [...items.slice(0, 2), item('new'), ...items.slice(2)]
    expect(ids(restoreItems(edited, removed))).toEqual(['a', 'b', 'c', 'new', 'd', 'e'])
  })

  it('falls back to the old index when the preceding item is gone', () => {
    const { items, removed } = removeItems(list, ['c'])
    const edited = items.filter((i) => i.id !== 'b')
    expect(ids(restoreItems(edited, removed))).toEqual(['a', 'd', 'c', 'e'])
  })

  it('skips items that are back in the list already', () => {
    const { items, removed } = removeItems(list, ['c'])
    expect(ids(restoreItems([...items, item('c')], removed))).toEqual(['a', 'b', 'd', 'e', 'c'])
  })
})
