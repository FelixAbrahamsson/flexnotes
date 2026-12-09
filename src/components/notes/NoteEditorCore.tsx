import { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import {
  Archive,
  Trash2,
  MoreVertical,
  Type,
  List,
  FileText,
  Tag,
  ImagePlus,
  Share2,
  FolderInput,
  Pin,
  PinOff,
  Copy,
} from "lucide-react";
import { useNoteStore } from "@/stores/noteStore";
import { useTagStore } from "@/stores/tagStore";
import { useImageStore } from "@/stores/imageStore";
import { useImageUpload } from "@/hooks/useImageUpload";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { TextEditor } from "./TextEditor";
import { ListEditor } from "./ListEditor";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";
import { HeadingOutline } from "./HeadingOutline";
import { TagBadge } from "@/components/tags/TagBadge";
import { TagPicker } from "@/components/tags/TagPicker";
import { ImageGallery, ImageViewer } from "@/components/images/ImageGallery";
import { ShareModal } from "@/components/sharing/ShareModal";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/DropdownMenu";
import { convertNoteContent } from "@/utils/noteContentConverter";
import { MESSAGES, AUTO_SAVE_DEBOUNCE_MS } from "@/constants";
import type { Note, NoteType } from "@/types";

export interface NoteEditorCoreProps {
  note: Note;
  hideTags?: boolean;
  onMoveToFolder?: () => void;
  /** Called after archiving/unarchiving. Modal uses this to close. */
  onAfterArchive?: () => void;
  /** Called after deleting. Modal uses this to close. */
  onAfterDelete?: () => void;
  /** Use 'delete' for permanent delete (modal), 'trash' for move to trash (pane) */
  deleteMode?: "delete" | "trash";
  /** Whether the editor is in fullscreen mode (affects content width) */
  isFullscreen?: boolean;
  /** Custom content max-width in fullscreen mode (in pixels) */
  fullscreenContentWidth?: number;
  /** Header slot for additional buttons (e.g., close, fullscreen) */
  headerLeft?: React.ReactNode;
  headerRight?: React.ReactNode;
  /** Called when content changes, useful for parent to track current content */
  onContentChange?: (content: string) => void;
  /** Ref that will be populated with a function to flush pending saves immediately */
  flushSaveRef?: React.MutableRefObject<() => void>;
  /** Ref that tracks whether the editor has unsaved local changes */
  dirtyRef?: React.MutableRefObject<boolean>;
}

/**
 * Core note editor component containing all editing logic.
 * Used by NoteEditor (modal) and NoteEditorPane (inline).
 */
export function NoteEditorCore({
  note,
  hideTags = false,
  onMoveToFolder,
  onAfterArchive,
  onAfterDelete,
  deleteMode = "trash",
  isFullscreen = false,
  fullscreenContentWidth,
  headerLeft,
  headerRight,
  onContentChange,
  flushSaveRef,
  dirtyRef,
}: NoteEditorCoreProps) {
  const { updateNote, deleteNote, trashNote, restoreNote, duplicateNote } = useNoteStore();
  const { getTagsForNote, removeTagFromNote } = useTagStore();
  const { fetchImagesForNote } = useImageStore();
  const confirm = useConfirm();
  const showToast = useToast();

  const [title, setTitle] = useState(note.title || "");
  const [content, setContent] = useState(note.content);
  const [showMenu, setShowMenu] = useState(false);
  const [showTypeMenu, setShowTypeMenu] = useState(false);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [viewingImage, setViewingImage] = useState<string | null>(null);

  // Track the last values synced from/to the store.
  // Used to distinguish "user edited locally" from "store updated via sync".
  const lastSyncedTitleRef = useRef(note.title || "");
  const lastSyncedContentRef = useRef(note.content);

  const markdownEditorRef = useRef<MarkdownEditorHandle>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const {
    isDragging,
    uploading,
    fileInputRef,
    handleImageUpload,
    handleImageButtonClick,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  } = useImageUpload({
    noteId: note.id,
    noteType: note.note_type,
    onImageInsert: (url) => markdownEditorRef.current?.insertImage(url),
  });

  const noteTags = getTagsForNote(note.id);

  // Sync from store when note ID changes
  const [lastNoteId, setLastNoteId] = useState<string | null>(note.id);
  useEffect(() => {
    if (note.id !== lastNoteId) {
      setTitle(note.title || "");
      setContent(note.content);
      setLastNoteId(note.id);
      lastSyncedTitleRef.current = note.title || "";
      lastSyncedContentRef.current = note.content;
    }
  }, [note, lastNoteId]);

  // Accept store updates (e.g. from sync) when user hasn't made local edits.
  // Without this, auto-save would write back stale content after another
  // device's changes are pulled in, causing data loss.
  useEffect(() => {
    if (note.id !== lastNoteId) return;

    const storeTitle = note.title || "";
    const storeContent = note.content;
    const hasLocalTitleEdits = title !== lastSyncedTitleRef.current;
    const hasLocalContentEdits = content !== lastSyncedContentRef.current;

    if (!hasLocalTitleEdits && storeTitle !== lastSyncedTitleRef.current) {
      setTitle(storeTitle);
      lastSyncedTitleRef.current = storeTitle;
    }
    if (!hasLocalContentEdits && storeContent !== lastSyncedContentRef.current) {
      setContent(storeContent);
      lastSyncedContentRef.current = storeContent;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note, lastNoteId]);

  // Notify parent of content changes
  useEffect(() => {
    onContentChange?.(content);
  }, [content, onContentChange]);

  // Fetch images when note opens
  useEffect(() => {
    fetchImagesForNote(note.id);
  }, [note.id, fetchImagesForNote]);

  const handleSave = useCallback(() => {
    const updates: Record<string, unknown> = {};

    if (title !== (note.title || "")) {
      updates.title = title || null;
    }
    if (content !== note.content) {
      updates.content = content;
    }

    if (Object.keys(updates).length > 0) {
      // Tell the store what these edits started from. If the stored note
      // changed underneath (a sync pulled another device's edit while the user
      // was typing), the store merges instead of overwriting that edit.
      updateNote(note.id, updates, {
        title: lastSyncedTitleRef.current || null,
        content: lastSyncedContentRef.current,
      });
    }
    // Update synced refs so future sync updates are correctly accepted
    lastSyncedTitleRef.current = title;
    lastSyncedContentRef.current = content;
  }, [note, title, content, updateNote]);

  // Track whether editor has unsaved local changes
  const isDirty = title !== (note.title || "") || content !== note.content;
  useEffect(() => {
    if (dirtyRef) dirtyRef.current = isDirty;
  }, [isDirty, dirtyRef]);

  // Keep a ref to the latest save function for unmount flush.
  // useLayoutEffect ensures the ref is updated synchronously before paint,
  // so closing the editor immediately after clearing content uses the latest save.
  const handleSaveRef = useRef(handleSave);
  useLayoutEffect(() => {
    handleSaveRef.current = handleSave;
    if (flushSaveRef) flushSaveRef.current = handleSave;
  }, [handleSave, flushSaveRef]);

  // Auto-save on changes
  useEffect(() => {
    const timer = setTimeout(handleSave, AUTO_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [handleSave]);

  // Flush any pending save when unmounting
  useEffect(() => {
    return () => handleSaveRef.current();
  }, []);

  const handleToggleArchive = () => {
    updateNote(note.id, { is_archived: !note.is_archived });
    if (!note.is_archived) {
      showToast({
        message: "Note archived",
        onUndo: () => updateNote(note.id, { is_archived: false }),
      });
    }
    onAfterArchive?.();
  };

  const handleDelete = async () => {
    const isTrash = deleteMode === "trash";
    const confirmed = await confirm({
      title: isTrash ? "Move to trash" : "Delete note",
      message: isTrash
        ? "Move this note to trash?"
        : "Delete this note? This cannot be undone.",
      confirmText: isTrash ? "Move to trash" : "Delete",
      variant: "danger",
    });
    if (confirmed) {
      if (isTrash) {
        trashNote(note.id);
        showToast({
          message: MESSAGES.noteMovedToTrash,
          onUndo: () => restoreNote(note.id),
        });
      } else {
        deleteNote(note.id);
      }
      onAfterDelete?.();
    }
  };

  const handleChangeType = async (newType: NoteType) => {
    const imageStore = useImageStore.getState();

    // If converting FROM markdown, clean up any images that were removed from content first
    if (note.note_type === "markdown") {
      await imageStore.cleanupOrphanedImages(note.id, content);
    }

    // Get images after cleanup
    const images = imageStore.getImagesForNote(note.id);
    const getImageUrl = imageStore.getImageUrl;

    // Get all valid image URLs
    const validImageUrls = new Set(
      images.map((img) => getImageUrl(img.storage_path))
    );

    let newContent = content;

    // Helper to remove img tags that reference deleted images
    const removeOrphanedImgTags = (currentContent: string) => {
      return currentContent.replace(
        /<img[^>]+src="([^"]+)"[^>]*>/g,
        (match, url) => {
          return validImageUrls.has(url) ? match : "";
        }
      );
    };

    // Helper to append images that aren't already in the content
    const appendMissingImages = (currentContent: string) => {
      if (images.length === 0) return currentContent;
      const missingImages = images.filter((img) => {
        const url = getImageUrl(img.storage_path);
        return !currentContent.includes(url);
      });
      if (missingImages.length === 0) return currentContent;
      const imageHtml = missingImages
        .map((img) => `<img src="${getImageUrl(img.storage_path)}">`)
        .join("");
      return currentContent + imageHtml;
    };

    // Convert content between types
    newContent = convertNoteContent(content, note.note_type, newType);

    // Post-process image tags when converting to markdown
    if (newType === "markdown" && newContent) {
      newContent = removeOrphanedImgTags(newContent);
      newContent = appendMissingImages(newContent);
    }

    updateNote(note.id, { note_type: newType, content: newContent });
    setContent(newContent);
    setShowTypeMenu(false);
  };

  const showImageGallery = note.note_type === "text";

  return (
    <div
      className="flex flex-col h-full min-h-0"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drop overlay */}
      {isDragging && note.note_type !== "list" && (
        <div
          className="absolute inset-0 z-50 bg-primary-500/20 dark:bg-primary-500/30 flex items-center justify-center rounded-xl"
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
        >
          <div className="bg-white dark:bg-gray-800 rounded-xl p-6 shadow-lg text-center">
            <ImagePlus className="w-12 h-12 text-primary-500 mx-auto mb-2" />
            <p className="text-lg font-medium text-gray-900 dark:text-gray-100">
              Drop images here
            </p>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Images will be uploaded to this note
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-700">
        <div className="flex items-center gap-2">
          {headerLeft}
        </div>

        <div className="flex items-center gap-1">
          {/* Image upload button (for text/markdown) */}
          {note.note_type !== "list" && (
            <button
              onClick={handleImageButtonClick}
              disabled={uploading}
              className="btn btn-ghost p-2"
              title="Add image"
            >
              <ImagePlus
                className={`w-4 h-4 ${uploading ? "animate-pulse" : ""}`}
              />
            </button>
          )}

          {/* Note type selector */}
          <div className="relative">
            <button
              onClick={() => setShowTypeMenu(!showTypeMenu)}
              className="btn btn-ghost p-2 text-xs font-medium text-gray-500"
            >
              {note.note_type === "text" && <Type className="w-4 h-4" />}
              {note.note_type === "list" && <List className="w-4 h-4" />}
              {note.note_type === "markdown" && (
                <FileText className="w-4 h-4" />
              )}
            </button>

            {showTypeMenu && (
              <>
                <div
                  className="fixed inset-0"
                  onClick={() => setShowTypeMenu(false)}
                />
                <div className="absolute right-0 mt-1 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 py-1 z-10">
                  <button
                    onClick={() => handleChangeType("text")}
                    className={`flex items-center gap-2 px-4 py-2 text-sm w-full hover:bg-gray-50 dark:hover:bg-gray-700 ${note.note_type === "text" ? "text-primary-600 dark:text-primary-400" : "text-gray-700 dark:text-gray-300"}`}
                  >
                    <Type className="w-4 h-4" />
                    Text
                  </button>
                  <button
                    onClick={() => handleChangeType("list")}
                    className={`flex items-center gap-2 px-4 py-2 text-sm w-full hover:bg-gray-50 dark:hover:bg-gray-700 ${note.note_type === "list" ? "text-primary-600 dark:text-primary-400" : "text-gray-700 dark:text-gray-300"}`}
                  >
                    <List className="w-4 h-4" />
                    List
                  </button>
                  <button
                    onClick={() => handleChangeType("markdown")}
                    className={`flex items-center gap-2 px-4 py-2 text-sm w-full hover:bg-gray-50 dark:hover:bg-gray-700 ${note.note_type === "markdown" ? "text-primary-600 dark:text-primary-400" : "text-gray-700 dark:text-gray-300"}`}
                  >
                    <FileText className="w-4 h-4" />
                    Markdown
                  </button>
                </div>
              </>
            )}
          </div>

          {headerRight}

          {/* More menu */}
          <div className="relative">
            <button
              onClick={() => setShowMenu(!showMenu)}
              className="btn btn-ghost p-2"
            >
              <MoreVertical className="w-5 h-5" />
            </button>

            <DropdownMenu open={showMenu} onClose={() => setShowMenu(false)}>
              <DropdownMenuItem
                icon={note.is_pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                onClick={() => {
                  setShowMenu(false);
                  updateNote(note.id, { is_pinned: !note.is_pinned });
                }}
              >
                {note.is_pinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Share2 className="w-4 h-4" />}
                onClick={() => {
                  setShowMenu(false);
                  setShowShareModal(true);
                }}
              >
                Share
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Copy className="w-4 h-4" />}
                onClick={() => {
                  setShowMenu(false);
                  duplicateNote(note.id);
                }}
              >
                Duplicate
              </DropdownMenuItem>
              {onMoveToFolder && (
                <DropdownMenuItem
                  icon={<FolderInput className="w-4 h-4" />}
                  onClick={() => {
                    setShowMenu(false);
                    onMoveToFolder();
                  }}
                >
                  Move to folder
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                icon={<Archive className="w-4 h-4" />}
                onClick={() => {
                  setShowMenu(false);
                  handleToggleArchive();
                }}
              >
                {note.is_archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Trash2 className="w-4 h-4" />}
                onClick={() => {
                  setShowMenu(false);
                  handleDelete();
                }}
                variant="danger"
              >
                {deleteMode === "trash" ? "Move to trash" : "Delete"}
              </DropdownMenuItem>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {/* Hidden file input for images */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => handleImageUpload(e.target.files)}
        className="hidden"
      />

      {/* Content */}
      <div ref={scrollContainerRef} className={`relative flex-1 min-h-0 overflow-y-auto p-4 ${isFullscreen ? "bg-gray-50 dark:bg-gray-900" : ""}`}>
        {note.note_type === "markdown" && (
          <HeadingOutline scrollContainerRef={scrollContainerRef} />
        )}
        <div
          className={isFullscreen ? "mx-auto bg-white dark:bg-gray-800 rounded-lg p-6 min-h-full shadow-sm" : ""}
          style={isFullscreen ? { maxWidth: fullscreenContentWidth ?? 896 } : undefined}
        >
        {/* Title */}
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title"
          className="w-full text-xl font-semibold text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 bg-transparent border-0 focus:outline-none focus:ring-0 p-0 mb-3"
        />

        {/* Tags */}
        {!hideTags && (
          <div className="relative mb-4">
            <div className="flex items-center gap-2 flex-wrap">
              {noteTags.map((tag) => (
                <TagBadge
                  key={tag.id}
                  tag={tag}
                  onRemove={() => removeTagFromNote(note.id, tag.id)}
                />
              ))}
              <button
                onClick={() => setShowTagPicker(!showTagPicker)}
                className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
              >
                <Tag className="w-3 h-3" />
                {noteTags.length === 0 ? "Add tag" : "Edit"}
              </button>
            </div>

            {showTagPicker && (
              <TagPicker
                noteId={note.id}
                selectedTags={noteTags}
                onClose={() => setShowTagPicker(false)}
              />
            )}
          </div>
        )}

        {/* Editor */}
        {note.note_type === "list" ? (
          // Keyed by note so undo state (and its toast) doesn't carry over to
          // another note opened in the same pane
          <ListEditor key={note.id} content={content} onChange={setContent} />
        ) : note.note_type === "markdown" ? (
          <MarkdownEditor
            ref={markdownEditorRef}
            content={content}
            onChange={setContent}
            placeholder="Start typing..."
            onImagePaste={handleImageUpload}
          />
        ) : (
          <TextEditor
            content={content}
            onChange={setContent}
            placeholder="Start typing..."
          />
        )}

        {/* Image gallery (for text notes) */}
        {showImageGallery && (
          <ImageGallery
            noteId={note.id}
            onImageClick={setViewingImage}
            editable={true}
          />
        )}
        </div>
      </div>

      {/* Full-screen image viewer */}
      {viewingImage && (
        <ImageViewer url={viewingImage} onClose={() => setViewingImage(null)} />
      )}

      {/* Share modal */}
      {showShareModal && (
        <ShareModal
          noteId={note.id}
          noteTitle={note.title}
          onClose={() => setShowShareModal(false)}
        />
      )}
    </div>
  );
}

/** Expose current content, flush-save, and dirty state for cleanup purposes */
export function useNoteEditorContent() {
  const contentRef = useRef<string>("");
  const flushSaveRef = useRef<() => void>(() => {});
  const dirtyRef = useRef(false);
  const setContent = useCallback((content: string) => {
    contentRef.current = content;
  }, []);
  return { contentRef, flushSaveRef, dirtyRef, setContent };
}
