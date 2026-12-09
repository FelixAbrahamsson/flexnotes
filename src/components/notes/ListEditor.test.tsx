import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, screen, act } from '@testing-library/react'
import { ListEditor } from './ListEditor'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import { ToastProvider } from '@/components/ui/Toast'
import type { ListItem } from '@/types'

/**
 * Behavioral safety net for ListEditor's keyboard interactions, written before
 * extracting the keyboard-handling logic into a hook. These assert the
 * observable contract: given items + a keypress at a cursor position, what
 * content does the editor emit via onChange?
 */

function makeContent(items: Partial<ListItem>[]): string {
  return JSON.stringify({
    items: items.map((it, i) => ({
      id: it.id ?? `item-${i}`,
      text: it.text ?? '',
      checked: it.checked ?? false,
      indent: it.indent ?? 0,
    })),
  })
}

function renderEditor(items: Partial<ListItem>[]) {
  const onChange = vi.fn()
  render(
    <ToastProvider>
      <ConfirmProvider>
        <ListEditor content={makeContent(items)} onChange={onChange} />
      </ConfirmProvider>
    </ToastProvider>
  )
  return { onChange }
}

// Parse the items from the most recent onChange call.
function lastItems(onChange: ReturnType<typeof vi.fn>): ListItem[] {
  const call = onChange.mock.calls.at(-1)
  if (!call) throw new Error('onChange was not called')
  return JSON.parse(call[0]).items
}

function textareas(): HTMLTextAreaElement[] {
  return screen.getAllByPlaceholderText('List item') as HTMLTextAreaElement[]
}

describe('ListEditor keyboard behavior', () => {
  it('renders one textarea per item with its text', () => {
    renderEditor([{ text: 'alpha' }, { text: 'beta' }])
    const tas = textareas()
    expect(tas).toHaveLength(2)
    expect(tas[0].value).toBe('alpha')
    expect(tas[1].value).toBe('beta')
  })

  it('Enter at the cursor splits the item in two', () => {
    const { onChange } = renderEditor([{ text: 'helloworld' }])
    const ta = textareas()[0]
    ta.focus()
    ta.setSelectionRange(5, 5) // cursor between "hello" and "world"
    fireEvent.keyDown(ta, { key: 'Enter' })

    const items = lastItems(onChange)
    expect(items.map((i) => i.text)).toEqual(['hello', 'world'])
  })

  it('Enter at the end creates a new empty item after the current one', () => {
    const { onChange } = renderEditor([{ text: 'done' }])
    const ta = textareas()[0]
    ta.focus()
    ta.setSelectionRange(4, 4)
    fireEvent.keyDown(ta, { key: 'Enter' })

    const items = lastItems(onChange)
    expect(items).toHaveLength(2)
    expect(items[0].text).toBe('done')
    expect(items[1].text).toBe('')
  })

  it('Enter on a parent with children adds the new item as its first child', () => {
    const { onChange } = renderEditor([
      { text: 'parent', indent: 0 },
      { text: 'child', indent: 1 },
      { text: 'next', indent: 0 },
    ])
    const ta = textareas()[0]
    ta.focus()
    ta.setSelectionRange(6, 6)
    fireEvent.keyDown(ta, { key: 'Enter' })

    const items = lastItems(onChange)
    expect(items.map((i) => [i.text, i.indent])).toEqual([
      ['parent', 0],
      ['', 1],
      ['child', 1],
      ['next', 0],
    ])
  })

  it('Enter at the start of a parent inserts an empty sibling above and keeps the parent intact', () => {
    const { onChange } = renderEditor([
      { id: 'a', text: 'a', indent: 0 },
      { id: 'b', text: 'b', indent: 1 },
    ])
    const ta = textareas()[0]
    ta.focus()
    ta.setSelectionRange(0, 0)
    fireEvent.keyDown(ta, { key: 'Enter' })

    const items = lastItems(onChange)
    expect(items.map((i) => [i.text, i.indent])).toEqual([
      ['', 0],
      ['a', 0],
      ['b', 1],
    ])
    expect(items[1].id).toBe('a') // same item, not a copy
  })

  it('Enter on an item without children keeps the new item a sibling', () => {
    const { onChange } = renderEditor([
      { text: 'child', indent: 1 },
      { text: 'next', indent: 0 },
    ])
    const ta = textareas()[0]
    ta.focus()
    ta.setSelectionRange(5, 5)
    fireEvent.keyDown(ta, { key: 'Enter' })

    expect(lastItems(onChange).map((i) => i.indent)).toEqual([1, 1, 0])
  })

  it('Backspace at the start of an item merges it into the previous one', () => {
    const { onChange } = renderEditor([{ text: 'foo' }, { text: 'bar' }])
    const second = textareas()[1]
    second.focus()
    second.setSelectionRange(0, 0)
    fireEvent.keyDown(second, { key: 'Backspace' })

    const items = lastItems(onChange)
    expect(items).toHaveLength(1)
    expect(items[0].text).toBe('foobar')
  })

  it('Tab indents the current item and Shift+Tab outdents it', () => {
    const { onChange } = renderEditor([{ text: 'a' }, { text: 'b' }])
    const second = textareas()[1]
    second.focus()

    fireEvent.keyDown(second, { key: 'Tab' })
    expect(lastItems(onChange)[1].indent).toBe(1)

    fireEvent.keyDown(second, { key: 'Tab', shiftKey: true })
    expect(lastItems(onChange)[1].indent).toBe(0)
  })
})

describe('ListEditor checkbox hierarchy', () => {
  it('checking a parent also checks its indented children', () => {
    const { onChange } = renderEditor([
      { text: 'parent', indent: 0 },
      { text: 'child', indent: 1 },
      { text: 'sibling', indent: 0 },
    ])
    // The checkbox is the button immediately preceding each textarea's row.
    const parentCheckbox = screen.getAllByRole('button').find((b) =>
      b.className.includes('rounded border-2')
    )
    expect(parentCheckbox).toBeTruthy()
    fireEvent.click(parentCheckbox!)

    const items = lastItems(onChange)
    const byText = Object.fromEntries(items.map((i) => [i.text, i.checked]))
    expect(byText.parent).toBe(true)
    expect(byText.child).toBe(true)
    expect(byText.sibling).toBe(false)
  })
})

describe('ListEditor focus and scroll when removing items', () => {
  const scrollIntoView = vi.fn()
  const original = Element.prototype.scrollIntoView

  beforeEach(() => {
    vi.useFakeTimers()
    scrollIntoView.mockClear()
    Element.prototype.scrollIntoView = scrollIntoView
  })

  afterEach(() => {
    vi.useRealTimers()
    Element.prototype.scrollIntoView = original
  })

  const rowButtons = (text: string) => {
    const ta = textareas().find((t) => t.value === text)!
    const buttons = ta.parentElement!.querySelectorAll('button')
    return { checkbox: buttons[0], remove: buttons[buttons.length - 1] }
  }

  it('clicking x after ticking the item above does not jump to the completed section', () => {
    const { onChange } = renderEditor([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    textareas()[0].focus()
    fireEvent.click(rowButtons('a').checkbox)
    fireEvent.click(rowButtons('b').remove)
    act(() => vi.advanceTimersByTime(1000))

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['a', 'c'])
    expect(textareas()).not.toContain(document.activeElement)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('clicking x leaves the cursor in the item being edited', () => {
    renderEditor([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    const c = textareas()[2]
    c.focus()
    fireEvent.click(rowButtons('b').remove)
    act(() => vi.advanceTimersByTime(1000))

    expect(document.activeElement).toBe(c)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('Backspace on an empty first item focuses the next unticked item, not a ticked one', () => {
    renderEditor([{ text: '' }, { text: 'done', checked: true }, { text: 'todo' }])
    const first = textareas()[0]
    first.focus()
    fireEvent.keyDown(first, { key: 'Backspace' })

    expect((document.activeElement as HTMLTextAreaElement).value).toBe('todo')
  })
})

describe('ListEditor Backspace with ticked items in between', () => {
  const backspaceAtStart = (ta: HTMLTextAreaElement) => {
    ta.focus()
    ta.setSelectionRange(0, 0)
    fireEvent.keyDown(ta, { key: 'Backspace' })
  }
  const byValue = (text: string) => textareas().find((t) => t.value === text)!
  const focusedText = () => (document.activeElement as HTMLTextAreaElement).value

  it('merges into the previous unticked item, skipping ticked ones', () => {
    const { onChange } = renderEditor([
      { text: 'foo' },
      { text: 'done', checked: true },
      { text: 'bar' },
    ])
    backspaceAtStart(byValue('bar'))

    expect(lastItems(onChange).map((i) => [i.text, i.checked])).toEqual([
      ['foobar', false],
      ['done', true],
    ])
    expect(focusedText()).toBe('foobar')
  })

  it('removes an empty item and moves to the previous unticked item', () => {
    const { onChange } = renderEditor([
      { text: 'foo' },
      { text: 'done', checked: true },
      { text: '' },
    ])
    backspaceAtStart(byValue(''))

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['foo', 'done'])
    expect(focusedText()).toBe('foo')
  })

  it('removes an empty first visible item that has ticked items before it', () => {
    const { onChange } = renderEditor([
      { text: 'done', checked: true },
      { text: '' },
      { text: 'todo' },
    ])
    backspaceAtStart(byValue(''))

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['done', 'todo'])
    expect(focusedText()).toBe('todo')
  })

  it('removes an empty first item when nothing is ticked', () => {
    const { onChange } = renderEditor([{ text: '' }, { text: 'todo' }])
    backspaceAtStart(byValue(''))

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['todo'])
    expect(focusedText()).toBe('todo')
  })

  it('leaves a non-empty first visible item alone', () => {
    const { onChange } = renderEditor([{ text: 'done', checked: true }, { text: 'todo' }])
    backspaceAtStart(byValue('todo'))

    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not merge a ticked item into an unticked one', () => {
    const { onChange } = renderEditor([{ text: 'todo' }, { text: 'done', checked: true }])
    backspaceAtStart(byValue('done'))

    expect(onChange).not.toHaveBeenCalled()
  })

  it('moves the cursor even if the target was the last item focused by the editor', () => {
    const { onChange } = renderEditor([{ text: 'a' }])
    // Enter at the start adds an empty item above; the editor focuses "a"
    const a = byValue('a')
    a.focus()
    a.setSelectionRange(0, 0)
    fireEvent.keyDown(a, { key: 'Enter' })
    // The user then clicks into the empty item and deletes it
    backspaceAtStart(byValue(''))

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['a'])
    expect(focusedText()).toBe('a')
  })
})

describe('ListEditor x button and undo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const rowButtons = (text: string) => {
    const ta = textareas().find((t) => t.value === text)!
    const buttons = ta.parentElement!.querySelectorAll('button')
    return { checkbox: buttons[0], remove: buttons[buttons.length - 1] }
  }
  const undo = () => fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  const state = (onChange: ReturnType<typeof vi.fn>) =>
    lastItems(onChange).map((i) => [i.text, i.checked, i.indent])

  it('removes the children shown under the item', () => {
    const { onChange } = renderEditor([
      { text: 'parent' },
      { text: 'child', indent: 1 },
      { text: 'grandchild', indent: 2 },
      { text: 'sibling' },
    ])
    fireEvent.click(rowButtons('parent').remove)

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['sibling'])
  })

  it('leaves a ticked child, which is shown in the completed section', () => {
    const { onChange } = renderEditor([
      { text: 'parent' },
      { text: 'done child', indent: 1, checked: true },
      { text: 'child', indent: 1 },
    ])
    fireEvent.click(rowButtons('parent').remove)

    expect(lastItems(onChange).map((i) => i.text)).toEqual(['done child'])
  })

  it('blurs the item being removed rather than removing it while focused', () => {
    renderEditor([{ text: 'a' }, { text: 'b' }])
    const b = textareas()[1]
    b.focus()
    const blur = vi.spyOn(b, 'blur')
    fireEvent.click(rowButtons('b').remove)

    expect(blur).toHaveBeenCalled()
    expect(textareas()).not.toContain(document.activeElement)
  })

  it('undoes a removal, putting the item and its children back in place', () => {
    const items = [
      { text: 'a' },
      { text: 'parent' },
      { text: 'child', indent: 1 },
      { text: 'b' },
    ]
    const { onChange } = renderEditor(items)
    fireEvent.click(rowButtons('parent').remove)
    expect(screen.getByText('2 items removed')).toBeTruthy()
    undo()

    expect(state(onChange)).toEqual([
      ['a', false, 0],
      ['parent', false, 0],
      ['child', false, 1],
      ['b', false, 0],
    ])
  })

  it('undoes a tick, leaving children that were already ticked', () => {
    const { onChange } = renderEditor([
      { text: 'parent' },
      { text: 'done', indent: 1, checked: true },
      { text: 'child', indent: 1 },
    ])
    fireEvent.click(rowButtons('parent').checkbox)
    expect(screen.getByText('2 items ticked')).toBeTruthy()
    undo()

    expect(state(onChange)).toEqual([
      ['parent', false, 0],
      ['done', true, 1],
      ['child', false, 1],
    ])
  })

  it('shows one toast for several actions and undoes them latest first', () => {
    const { onChange } = renderEditor([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    fireEvent.click(rowButtons('a').checkbox)
    fireEvent.click(rowButtons('b').remove)

    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1)
    expect(screen.getByText('Item removed')).toBeTruthy()

    undo()
    expect(state(onChange)).toEqual([
      ['a', true, 0],
      ['b', false, 0],
      ['c', false, 0],
    ])
    expect(screen.getByText('Item ticked')).toBeTruthy()

    undo()
    expect(state(onChange)).toEqual([
      ['a', false, 0],
      ['b', false, 0],
      ['c', false, 0],
    ])
  })

  it('forgets the actions once the toast has gone', () => {
    const { onChange } = renderEditor([{ text: 'a' }, { text: 'b' }])
    fireEvent.click(rowButtons('a').remove)
    act(() => vi.advanceTimersByTime(6000))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

    fireEvent.click(rowButtons('b').remove)
    undo()
    act(() => vi.advanceTimersByTime(300))
    expect(lastItems(onChange).map((i) => i.text)).toEqual(['b'])
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
