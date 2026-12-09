import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, screen, act } from '@testing-library/react'
import { NoteEditorCore } from './NoteEditorCore'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import { ToastProvider } from '@/components/ui/Toast'
import { useImageStore } from '@/stores/imageStore'
import { processImage } from '@/services/imageProcessor'
import type { Note } from '@/types'

vi.mock('@/services/supabase', async () => {
  const { fakeSupabase } = await import('@/test/fakeSupabase')
  return { supabase: fakeSupabase }
})
vi.mock('@/services/imageProcessor', () => ({ processImage: vi.fn(async () => ({})) }))

const note = (note_type: Note['note_type']): Note => ({
  id: 'n1',
  owner_id: 'u1',
  title: 'Note',
  content: '<p>hello</p>',
  note_type,
  is_pinned: false,
  is_archived: false,
  is_deleted: false,
  deleted_at: null,
  folder_id: null,
  sort_order: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  version: 1,
} as Note)

// jsdom has no layout; ProseMirror needs this to locate a drop
document.elementFromPoint ??= () => null

describe('NoteEditorCore image drop overlay', () => {
  const uploadImage = vi.fn(async () => null)
  const file = new File(['x'], 'a.png', { type: 'image/png' })
  const dataTransfer = { types: ['Files'], files: [file], items: [], getData: () => '' }
  const overlays = () => screen.queryAllByText('Drop images here')

  beforeEach(() => {
    uploadImage.mockClear()
    vi.mocked(processImage).mockClear()
    useImageStore.setState({ uploadImage, fetchImagesForNote: vi.fn(async () => {}) } as never)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function renderNote(type: Note['note_type']) {
    const { container } = render(
      <ToastProvider>
        <ConfirmProvider>
          <NoteEditorCore note={note(type)} />
        </ConfirmProvider>
      </ToastProvider>
    )
    return container.querySelector('.tiptap')!
  }

  it.each(['markdown', 'text'] as const)(
    'goes away after dropping an image dragged over the %s editor',
    async (type) => {
      const editor = renderNote(type)
      fireEvent.dragEnter(editor, { dataTransfer })
      fireEvent.dragOver(editor, { dataTransfer })
      expect(overlays()).toHaveLength(1)

      await act(async () => {
        fireEvent.drop(overlays()[0], { dataTransfer })
      })

      expect(overlays()).toHaveLength(0)
      expect(uploadImage).toHaveBeenCalledTimes(1)
    }
  )

  it('uploads once when dropped directly on the editor', async () => {
    const editor = renderNote('markdown')
    let notPrevented = true
    await act(async () => {
      notPrevented = fireEvent.drop(editor, { dataTransfer })
    })

    expect(notPrevented).toBe(false) // the browser must not open the file
    expect(uploadImage).toHaveBeenCalledTimes(1)
    expect(overlays()).toHaveLength(0)
  })

  it('goes away when the drag ends without a drop or a usable dragleave', () => {
    const editor = renderNote('markdown')
    vi.useFakeTimers()
    fireEvent.dragOver(editor, { dataTransfer })
    act(() => vi.advanceTimersByTime(700))
    fireEvent.dragOver(editor, { dataTransfer }) // still dragging
    act(() => vi.advanceTimersByTime(700))
    expect(overlays()).toHaveLength(1)

    act(() => vi.advanceTimersByTime(1000)) // e.g. cancelled with Escape
    expect(overlays()).toHaveLength(0)
  })
})

describe('NoteEditorCore list undo', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('drops the undo toast when another note is opened in the same editor', () => {
    vi.useFakeTimers()
    const listNote = (id: string, text: string): Note => ({
      ...note('list'),
      id,
      content: JSON.stringify({ items: [{ id: `${id}-1`, text, checked: false, indent: 0 }] }),
    })
    const tree = (n: Note) => (
      <ToastProvider>
        <ConfirmProvider>
          <NoteEditorCore note={n} />
        </ConfirmProvider>
      </ToastProvider>
    )
    const { rerender } = render(tree(listNote('a', 'from a')))
    const row = (screen.getByDisplayValue('from a') as HTMLElement).parentElement!
    const buttons = row.querySelectorAll('button')
    fireEvent.click(buttons[buttons.length - 1])
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()

    rerender(tree(listNote('b', 'from b')))
    act(() => vi.advanceTimersByTime(300))

    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
