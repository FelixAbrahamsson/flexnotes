import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ConflictResolver } from './ConflictResolver'
import { useSyncStore } from '@/stores/syncStore'
import type { LocalNote } from '@/services/db'

vi.mock('@/services/supabase', async () => {
  const { fakeSupabase } = await import('@/test/fakeSupabase')
  return { supabase: fakeSupabase }
})

const items = Array.from({ length: 20 }, (_, i) => ({
  id: `i${i}`,
  text: `task ${i}`,
  checked: false,
  indent: 0,
}))
const content = (edit: string) =>
  JSON.stringify({ items: items.map((i) => (i.id === 'i15' ? { ...i, text: edit } : i)) })

vi.mock('@/services/sync', async (orig) => ({
  ...(await orig<object>()),
  fetchServerNote: vi.fn(async () => ({
    id: 'n1',
    title: 'Work',
    note_type: 'list',
    content: content('task 15 on server'),
    updated_at: new Date().toISOString(),
  })),
}))

describe('ConflictResolver', () => {
  it('shows the items that differ, even far down a long list', async () => {
    useSyncStore.setState({
      conflicts: [
        {
          id: 'n1',
          title: 'Work',
          note_type: 'list',
          content: content('task 15 here'),
          _localUpdatedAt: new Date().toISOString(),
          _conflictBase: { title: 'Work', note_type: 'list', content: content('task 15') },
        } as unknown as LocalNote,
      ],
    })
    render(<ConflictResolver onClose={() => {}} />)

    expect(await screen.findByText('task 15 here')).toBeInTheDocument()
    expect(screen.getByText('task 15 on server')).toBeInTheDocument()
    expect(screen.getByText('Changed on both')).toBeInTheDocument()
    expect(screen.getByText('1 difference')).toBeInTheDocument()
    expect(screen.queryByText('task 3')).toBeNull()

    fireEvent.click(screen.getByText('Show full versions'))
    expect(screen.getAllByText('task 3')).toHaveLength(2)
  })
})
