import { useEffect, useCallback, useImperativeHandle, forwardRef, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import Table from '@tiptap/extension-table'
import TableRow from '@tiptap/extension-table-row'
import TableHeader from '@tiptap/extension-table-header'
import TableCell from '@tiptap/extension-table-cell'
import { common, createLowlight } from 'lowlight'

// Create lowlight instance with common languages (js, ts, python, css, html, json, bash, etc.)
const lowlight = createLowlight(common)

import { looksLikeMarkdown, markdownToSafeHtml } from '@/utils/markdown'

interface MarkdownEditorProps {
  content: string
  onChange: (content: string) => void
  /** Called with pasted images. Dropped ones are handled by the parent. */
  onImagePaste?: (files: FileList) => void
  placeholder?: string
}

export interface MarkdownEditorHandle {
  insertImage: (url: string) => void
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor({ content, onChange, onImagePaste, placeholder }, ref) {
  const onImagePasteRef = useRef(onImagePaste)
  // Set when Ctrl/Cmd+Shift+V is pressed so the next paste skips markdown
  // conversion and inserts raw text instead.
  const plainPasteRef = useRef(false)

  // Keep ref updated
  useEffect(() => {
    onImagePasteRef.current = onImagePaste
  }, [onImagePaste])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
        // Disable default code block in favor of CodeBlockLowlight
        codeBlock: false,
      }),
      CodeBlockLowlight.configure({
        lowlight,
        HTMLAttributes: {
          class: 'hljs',
        },
      }),
      Placeholder.configure({
        placeholder: placeholder || 'Start typing...',
      }),
      TaskList,
      TaskItem.configure({
        nested: true,
      }),
      Image.configure({
        HTMLAttributes: {
          class: 'rounded-lg max-w-full h-auto',
        },
      }),
      Table.configure({
        resizable: false,
      }),
      TableRow,
      TableHeader,
      TableCell,
      Link.configure({
        openOnClick: true,
        autolink: true,
        linkOnPaste: true,
        // Allow URLs with special characters like @ in the path
        validate: (url) => /^https?:\/\//.test(url),
        HTMLAttributes: {
          target: '_blank',
          rel: 'noopener noreferrer',
          class: 'text-primary-600 dark:text-primary-400 underline cursor-pointer',
        },
      }),
    ],
    content,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML())
    },
    editorProps: {
      attributes: {
        class: 'tiptap prose prose-sm dark:prose-invert max-w-none focus:outline-none min-h-[200px] text-gray-900 dark:text-gray-100',
      },
      handleDrop: (_view, event, _slice, moved) => {
        // Only handle if not moved (i.e., dropped from outside)
        if (moved) return false

        // Dropped files are uploaded by the note editor around us, which the
        // event bubbles up to. Returning true stops TipTap from also handling
        // them and the browser from opening the file.
        return (event.dataTransfer?.files.length ?? 0) > 0
      },
      handlePaste: (_view, event) => {
        const files = event.clipboardData?.files
        if (files && files.length > 0) {
          const imageFiles = Array.from(files).filter(f => f.type.startsWith('image/'))
          if (imageFiles.length > 0 && onImagePasteRef.current) {
            event.preventDefault()
            const dt = new DataTransfer()
            imageFiles.forEach(f => dt.items.add(f))
            onImagePasteRef.current(dt.files)
            return true // Handled
          }
        }

        // Ctrl/Cmd+Shift+V requests a raw paste: skip markdown conversion and
        // let TipTap insert the plain text as-is.
        if (plainPasteRef.current) {
          plainPasteRef.current = false
          return false
        }

        // Render pasted Markdown text instead of inserting it verbatim.
        // TipTap has no Markdown parser, so we detect Markdown in the plain
        // text payload and convert it to HTML before inserting. Rich HTML
        // sources (e.g. copying from a rendered page or another note) have
        // their Markdown syntax already stripped from the plain text, so they
        // won't match and TipTap's normal HTML paste is preserved.
        const plainText = event.clipboardData?.getData('text/plain')
        if (plainText && looksLikeMarkdown(plainText)) {
          event.preventDefault()
          editor?.chain().focus().insertContent(markdownToSafeHtml(plainText)).run()
          return true // Handled
        }

        return false // Let TipTap handle it
      },
      // Use single newlines between paragraphs when copying as plain text
      clipboardTextSerializer: (slice) => {
        const parts: string[] = []
        slice.content.forEach((node) => {
          parts.push(node.textContent)
        })
        return parts.join("\n")
      },
      handleKeyDown: (view, event) => {
        // Flag Ctrl/Cmd+Shift+V so the ensuing paste inserts raw text
        // without markdown conversion.
        if (
          (event.ctrlKey || event.metaKey) &&
          event.shiftKey &&
          (event.key === 'v' || event.key === 'V')
        ) {
          plainPasteRef.current = true
          // Fallback: if no paste consumes the flag (e.g. paste blocked),
          // clear it so a later normal paste still converts markdown.
          requestAnimationFrame(() => {
            plainPasteRef.current = false
          })
          return false
        }

        if (!editor?.isActive('codeBlock')) return false

        // Insert 2 spaces when Tab is pressed inside a code block
        if (event.key === 'Tab') {
          event.preventDefault()
          editor.commands.insertContent('  ')
          return true
        }

        // Continue with same indentation on Enter
        if (event.key === 'Enter') {
          const { state } = view
          const { $from } = state.selection

          // Get text from start of code block to cursor
          const codeBlockStart = $from.start()
          const textBeforeCursor = state.doc.textBetween(codeBlockStart, $from.pos)

          // Find the last newline to get the current line
          const lastNewline = textBeforeCursor.lastIndexOf('\n')
          const currentLine = lastNewline === -1
            ? textBeforeCursor
            : textBeforeCursor.slice(lastNewline + 1)

          // Extract leading whitespace from current line
          const match = currentLine.match(/^(\s*)/)
          const indent = match ? match[1] : ''

          if (indent) {
            event.preventDefault()
            editor.commands.insertContent('\n' + indent)
            return true
          }
        }

        return false
      },
    },
  })

  // Update content when prop changes externally
  useEffect(() => {
    if (editor && content !== editor.getHTML()) {
      editor.commands.setContent(content)
    }
  }, [editor, content])

  // Focus editor on mount
  useEffect(() => {
    if (editor) {
      editor.commands.focus('end')
    }
  }, [editor])

  // Blur editor after checkbox click to prevent mobile keyboard from appearing
  useEffect(() => {
    if (!editor) return

    const handleCheckboxClick = (e: Event) => {
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' && target.getAttribute('type') === 'checkbox') {
        requestAnimationFrame(() => {
          editor.commands.blur()
        })
      }
    }

    editor.view.dom.addEventListener('click', handleCheckboxClick)
    return () => {
      editor.view.dom.removeEventListener('click', handleCheckboxClick)
    }
  }, [editor])

  // Expose insertImage method via ref
  const insertImage = useCallback((url: string) => {
    if (editor) {
      editor.chain().focus().setImage({ src: url }).run()
    }
  }, [editor])

  useImperativeHandle(ref, () => ({
    insertImage,
  }), [insertImage])

  if (!editor) {
    return null
  }

  return (
    <div className="relative">
      <EditorContent editor={editor} />
    </div>
  )
})

