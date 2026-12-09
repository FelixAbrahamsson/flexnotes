import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { Plus, Trash2, RotateCcw } from "lucide-react";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { ListItemRow } from "./ListItemRow";
import {
  getDisplayedItemWithChildren,
  getDisplayedNeighbors,
  getItemWithChildren,
  removeItems,
  restoreItems,
} from "@/utils/listItems";
import { useListKeyboardHandling } from "./useListKeyboardHandling";
import type { ListItem, ListContent } from "@/types";

interface ListEditorProps {
  content: string;
  onChange: (content: string) => void;
}

const MAX_INDENT = 5;

/**
 * Indent for a new item inserted directly after `items[index]`. If that item
 * has children, the new item becomes its first child; otherwise a sibling.
 * (Using the parent's indent would make the new item adopt its children.)
 */
function indentForItemAfter(items: ListItem[], index: number): number {
  const ownIndent = items[index]?.indent ?? 0;
  const nextIndent = items[index + 1]?.indent ?? 0;
  return nextIndent > ownIndent ? nextIndent : ownIndent;
}
const SWIPE_THRESHOLD = 40; // pixels to swipe for one indent level

/** How many ticks/removals can be undone in a row. */
const MAX_UNDO = 20;

function countLabel(count: number, action: string): string {
  return count === 1 ? `Item ${action}` : `${count} items ${action}`;
}

/** A tick or removal that can be undone from the toast it shows. */
interface UndoAction {
  message: string;
  undo: (items: ListItem[]) => ListItem[];
}

interface DragState {
  draggedIds: string[];
  startIndex: number;
  startX: number;
  startY: number;
  startIndent: number;
  mode: "undecided" | "vertical" | "horizontal";
}

export function ListEditor({ content, onChange }: ListEditorProps) {
  const confirm = useConfirm();
  const showToast = useToast();
  const [items, setItems] = useState<ListItem[]>([]);
  // An object rather than a plain id, so asking for the same item again (after
  // the user has clicked elsewhere) still moves focus.
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  const setFocusedId = useCallback((id: string | null) => {
    setFocusRequest(id === null ? null : { id });
  }, []);
  const [draggedIds, setDraggedIds] = useState<string[]>([]);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const [swipeState, setSwipeState] = useState<{
    id: string;
    offset: number;
  } | null>(null);

  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const containerRef = useRef<HTMLDivElement>(null);

  // Use refs to avoid stale closure issues
  const itemsRef = useRef(items);
  const dragStateRef = useRef<DragState | null>(null);
  const dropTargetRef = useRef<number | null>(null);
  const swipeStateRef = useRef(swipeState);

  // Track the last content we saved to avoid resetting items from our own changes
  const lastSavedContentRef = useRef<string>("");

  // Track if Shift+Enter was just pressed (to allow newlines on desktop)
  const shiftEnterPressedRef = useRef(false);

  // Track if paste just occurred (to allow pasting text with newlines)
  const pasteOccurredRef = useRef(false);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    dropTargetRef.current = dropTargetIndex;
  }, [dropTargetIndex]);

  useEffect(() => {
    swipeStateRef.current = swipeState;
  }, [swipeState]);

  // Batch-resize all textareas using read/write separation to avoid layout thrashing.
  // Instead of N individual (write + layout + read) cycles, this does:
  // N writes → 1 layout → N reads → N writes
  const batchResizeTextareas = useCallback(() => {
    const textareas = Array.from(inputRefs.current.values());
    if (textareas.length === 0) return;
    for (const ta of textareas) ta.style.height = "auto";
    const heights = textareas.map((ta) => ta.scrollHeight);
    textareas.forEach((ta, i) => (ta.style.height = `${heights[i]}px`));
  }, []);

  // Batch-resize on mount (before paint to avoid flash)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    batchResizeTextareas();
  }, []);

  // Re-measure when container width changes (window resize OR modal resize).
  // Only triggers on width changes to avoid firing during typing (which only changes height).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let lastWidth = el.offsetWidth;
    let timer: ReturnType<typeof setTimeout>;
    const ro = new ResizeObserver((entries) => {
      const newWidth = entries[0].contentRect.width;
      if (newWidth !== lastWidth) {
        lastWidth = newWidth;
        clearTimeout(timer);
        timer = setTimeout(batchResizeTextareas, 150);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(timer);
    };
  }, [batchResizeTextareas]);

  // Parse content on mount and when it changes externally
  // Skip if the content matches what we just saved (avoid resetting our own changes)
  useEffect(() => {
    if (content === lastSavedContentRef.current) {
      return; // Skip - this is our own change coming back from the store
    }

    try {
      const parsed: ListContent = JSON.parse(content || '{"items":[]}');
      const itemsWithIndent = (parsed.items || []).map((item) => ({
        ...item,
        indent: item.indent ?? 0,
      }));
      setItems(itemsWithIndent);
      // Schedule batch resize after new textareas mount
      requestAnimationFrame(batchResizeTextareas);
    } catch {
      setItems([]);
    }
  }, [content, batchResizeTextareas]);

  const saveItems = useCallback(
    (newItems: ListItem[]) => {
      const newContent: ListContent = { items: newItems };
      const contentStr = JSON.stringify(newContent);
      lastSavedContentRef.current = contentStr;
      onChange(contentStr);
    },
    [onChange],
  );

  // Ticks and removals that can be undone, latest last. Only reachable while
  // the undo toast is showing: it's cleared when the toast goes away.
  const undoStackRef = useRef<UndoAction[]>([]);
  const dismissUndoToastRef = useRef<(() => void) | null>(null);

  const showUndoToast = useCallback(() => {
    const action = undoStackRef.current.at(-1);
    if (!action) return;
    dismissUndoToastRef.current = showToast({
      key: "list-undo",
      message: action.message,
      onUndo: () => {
        const undone = undoStackRef.current.pop();
        if (!undone) return;
        const newItems = undone.undo(itemsRef.current);
        setItems(newItems);
        saveItems(newItems);
        requestAnimationFrame(batchResizeTextareas);
        // Offer to undo the action before it, too
        showUndoToast();
      },
      onClose: () => {
        undoStackRef.current = [];
      },
    });
  }, [showToast, saveItems, batchResizeTextareas]);

  const recordUndo = useCallback((action: UndoAction) => {
    undoStackRef.current = [...undoStackRef.current, action].slice(-MAX_UNDO);
    showUndoToast();
  }, [showUndoToast]);

  // Undoing after the editor is gone would write to a note that's closed
  useEffect(() => () => dismissUndoToastRef.current?.(), []);

  const addItem = useCallback((afterId?: string, initialText?: string) => {
    const currentItems = itemsRef.current;
    const newItem: ListItem = {
      id: `item-${Date.now()}`,
      text: initialText ?? "",
      checked: false,
      indent: 0,
    };

    let newItems: ListItem[];
    if (afterId) {
      const index = currentItems.findIndex((item) => item.id === afterId);
      newItem.indent = indentForItemAfter(currentItems, index);
      newItems = [
        ...currentItems.slice(0, index + 1),
        newItem,
        ...currentItems.slice(index + 1),
      ];
    } else {
      newItems = [...currentItems, newItem];
    }

    setItems(newItems);
    saveItems(newItems);
    setFocusedId(newItem.id);
  }, [saveItems, setFocusedId]);

  const updateItem = useCallback((id: string, updates: Partial<ListItem>) => {
    const newItems = itemsRef.current.map((item) =>
      item.id === id ? { ...item, ...updates } : item,
    );
    setItems(newItems);
    saveItems(newItems);
  }, [saveItems]);

  // Split an item at cursor position - keeps text before cursor, creates new item with text after
  const splitItem = useCallback((id: string, textBefore: string, textAfter: string) => {
    const currentItems = itemsRef.current;
    const index = currentItems.findIndex((item) => item.id === id);
    if (index === -1) return;

    const currentItem = currentItems[index];

    // Cursor at the very start of a non-empty item: insert an empty sibling
    // above and leave this item (text, indent, children) where it is.
    if (textBefore === "" && textAfter !== "") {
      const emptyItem: ListItem = {
        id: `item-${Date.now()}`,
        text: "",
        checked: false,
        indent: currentItem.indent ?? 0,
      };
      const newItems = [
        ...currentItems.slice(0, index),
        emptyItem,
        { ...currentItem, text: textAfter },
        ...currentItems.slice(index + 1),
      ];
      setItems(newItems);
      saveItems(newItems);
      setFocusedId(currentItem.id);
      // Keep the caret before the text (the mobile newline path may have moved it)
      setTimeout(() => {
        const textarea = inputRefs.current.get(currentItem.id);
        if (textarea) textarea.setSelectionRange(0, 0);
      }, 0);
      return;
    }

    const newItem: ListItem = {
      id: `item-${Date.now()}`,
      text: textAfter,
      checked: false,
      indent: indentForItemAfter(currentItems, index),
    };

    const newItems = [
      ...currentItems.slice(0, index),
      { ...currentItem, text: textBefore },
      newItem,
      ...currentItems.slice(index + 1),
    ];

    setItems(newItems);
    saveItems(newItems);
    setFocusedId(newItem.id);
  }, [saveItems, setFocusedId]);

  // Merge current item with the previous item (backspace at start)
  const mergeWithPreviousItem = useCallback((id: string) => {
    const currentItems = itemsRef.current;
    const currentItem = currentItems.find((item) => item.id === id);
    const prevItem = getDisplayedNeighbors(id, currentItems).prev;
    if (!currentItem || !prevItem) return;

    const cursorPosition = prevItem.text.length; // Where to place cursor after merge

    const newItems = currentItems
      .filter((item) => item.id !== id)
      .map((item) =>
        item.id === prevItem.id
          ? { ...item, text: item.text + currentItem.text }
          : item,
      );

    setItems(newItems);
    saveItems(newItems);
    setFocusedId(prevItem.id);

    // Set cursor position at the join point after focus
    setTimeout(() => {
      const textarea = inputRefs.current.get(prevItem.id);
      if (textarea) {
        textarea.selectionStart = cursorPosition;
        textarea.selectionEnd = cursorPosition;
      }
    }, 0);
  }, [saveItems, setFocusedId]);

  // Toggle checked state - when checking, also check all children
  const toggleChecked = useCallback((id: string) => {
    const currentItems = itemsRef.current;
    const item = currentItems.find((i) => i.id === id);
    if (!item) return;

    const newChecked = !item.checked;

    if (newChecked) {
      // Blur the item's textarea before it moves into the completed section,
      // otherwise focus (and the caret) follows the item down to the bottom.
      inputRefs.current.get(id)?.blur();
      setFocusRequest((current) => (current?.id === id ? null : current));

      // Checking - also check all children
      const idsToCheck = new Set(
        getItemWithChildren(id, currentItems).filter(
          (childId) => !currentItems.find((i) => i.id === childId)?.checked,
        ),
      );
      const newItems = currentItems.map((i) =>
        idsToCheck.has(i.id) ? { ...i, checked: true } : i,
      );
      setItems(newItems);
      saveItems(newItems);
      recordUndo({
        message: countLabel(idsToCheck.size, "ticked"),
        undo: (items) =>
          items.map((i) => (idsToCheck.has(i.id) ? { ...i, checked: false } : i)),
      });
    } else {
      // Unchecking - only uncheck this item
      updateItem(id, { checked: false });
    }
  }, [saveItems, updateItem, recordUndo]);

  // Remove items, undoably. Blurs an item being removed first: removing the
  // focused textarea makes Android move focus to the top of the note, opening
  // the keyboard and scrolling there.
  const removeItemsWithUndo = useCallback((ids: string[]) => {
    const active = document.activeElement;
    if (ids.some((id) => inputRefs.current.get(id) === active)) {
      (active as HTMLElement).blur();
      setFocusRequest(null);
    }
    const { items: newItems, removed } = removeItems(itemsRef.current, ids);
    if (removed.length === 0) return;
    setItems(newItems);
    saveItems(newItems);
    recordUndo({
      message: countLabel(removed.length, "removed"),
      undo: (items) => restoreItems(items, removed),
    });
  }, [saveItems, recordUndo]);

  // Delete via the x button, with the children shown under the item. Doesn't
  // move focus: focusing another item would also scroll to it, and the view
  // should stay where the user clicked.
  const deleteItem = useCallback((id: string) => {
    removeItemsWithUndo(getDisplayedItemWithChildren(id, itemsRef.current));
  }, [removeItemsWithUndo]);

  // Delete via the keyboard (Backspace on an empty item): just that item, as
  // a text edit. The caret has to go somewhere, so move it to the neighbour
  // shown next to the item.
  const deleteItemAndFocusNeighbor = useCallback((id: string) => {
    const { prev, next } = getDisplayedNeighbors(id, itemsRef.current);
    const newItems = itemsRef.current.filter((item) => item.id !== id);
    setItems(newItems);
    saveItems(newItems);
    setFocusedId((prev ?? next)?.id ?? null);
  }, [saveItems, setFocusedId]);

  const indentItem = useCallback((id: string, direction: 1 | -1) => {
    const newItems = itemsRef.current.map((item) => {
      if (item.id === id) {
        const newIndent = Math.max(
          0,
          Math.min(MAX_INDENT, (item.indent ?? 0) + direction),
        );
        return { ...item, indent: newIndent };
      }
      return item;
    });
    setItems(newItems);
    saveItems(newItems);
  }, [saveItems]);

  const setItemIndent = useCallback((id: string, indent: number) => {
    const newItems = itemsRef.current.map((item) => {
      if (item.id === id) {
        const newIndent = Math.max(0, Math.min(MAX_INDENT, indent));
        return { ...item, indent: newIndent };
      }
      return item;
    });
    setItems(newItems);
    saveItems(newItems);
  }, [saveItems]);

  const handleKeyDown = useListKeyboardHandling({
    itemsRef,
    inputRefs,
    shiftEnterPressedRef,
    setFocusedId,
    splitItem,
    deleteItem: deleteItemAndFocusNeighbor,
    mergeWithPreviousItem,
    indentItem,
  });

  // Handle text changes - also catches mobile Enter key as fallback
  const handleTextChange = useCallback((id: string, newText: string, oldText: string) => {
    // Check if Shift+Enter was pressed (allow newline on desktop)
    if (shiftEnterPressedRef.current) {
      shiftEnterPressedRef.current = false;
      updateItem(id, { text: newText });
      return;
    }

    // Check if paste just occurred (allow pasting text with newlines)
    if (pasteOccurredRef.current) {
      pasteOccurredRef.current = false;
      updateItem(id, { text: newText });
      return;
    }

    // Check if a newline was just typed (mobile fallback for Enter key)
    // Count newlines in old vs new text
    const oldNewlines = (oldText.match(/\n/g) || []).length;
    const newNewlines = (newText.match(/\n/g) || []).length;

    // Only treat as Enter key if exactly one newline was added
    // (multiple newlines means paste)
    if (newNewlines === oldNewlines + 1) {
      // Find where the new newline was inserted
      const newlineIndex = newText.indexOf("\n", oldText.lastIndexOf("\n") + 1);

      if (newlineIndex !== -1) {
        // Split text at the newline - text before stays, text after goes to new item
        const textBefore = newText.slice(0, newlineIndex);
        const textAfter = newText.slice(newlineIndex + 1);

        splitItem(id, textBefore, textAfter);
        return;
      }
    }

    updateItem(id, { text: newText });
  }, [updateItem, splitItem]);

  // Insert a newline at cursor position (for mobile)
  const insertNewline = useCallback((id: string, cursorPos: number) => {
    const currentItems = itemsRef.current;
    const item = currentItems.find((i) => i.id === id);
    if (!item) return;

    const newText =
      item.text.slice(0, cursorPos) + "\n" + item.text.slice(cursorPos);
    updateItem(id, { text: newText });

    // Set cursor position after the newline
    setTimeout(() => {
      const textarea = inputRefs.current.get(id);
      if (textarea) {
        textarea.selectionStart = cursorPos + 1;
        textarea.selectionEnd = cursorPos + 1;
      }
    }, 0);
  }, [updateItem]);

  // Calculate drop target based on Y position (only considers unchecked items)
  const calculateDropTarget = useCallback((clientY: number): number => {
    const currentItems = itemsRef.current;
    const dragState = dragStateRef.current;
    if (!dragState) return 0;

    // Only consider unchecked items for drop targets
    const uncheckedItems = currentItems.filter((item) => !item.checked);
    let targetIndex = 0;

    // Find which unchecked item we're hovering over
    for (let i = 0; i < uncheckedItems.length; i++) {
      const item = uncheckedItems[i];
      // Skip items being dragged
      if (dragState.draggedIds.includes(item.id)) continue;

      const rowEl = rowRefs.current.get(item.id);
      if (rowEl) {
        const rect = rowEl.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (clientY > midY) {
          // targetIndex is the position in uncheckedItems array
          targetIndex = i + 1;
        }
      }
    }

    return targetIndex;
  }, []);

  // Move items to new position (targetIdx is index within unchecked items)
  const moveItemsToPosition = useCallback(
    (draggedItemIds: string[], targetIdx: number) => {
      const currentItems = itemsRef.current;
      if (draggedItemIds.length === 0) return;

      // Get unchecked items (excluding dragged ones) to map targetIdx to actual position
      const uncheckedItems = currentItems.filter((item) => !item.checked);
      const uncheckedExcludingDragged = uncheckedItems.filter(
        (item) => !draggedItemIds.includes(item.id),
      );

      // Find the index in uncheckedItems of the first dragged item
      const firstDraggedUncheckedIdx = uncheckedItems.findIndex(
        (item) => item.id === draggedItemIds[0],
      );

      // Don't move if we're dropping in the same spot
      if (
        targetIdx === firstDraggedUncheckedIdx ||
        targetIdx === firstDraggedUncheckedIdx + draggedItemIds.length
      ) {
        return;
      }

      // Extract dragged items in order
      const draggedItems = draggedItemIds
        .map((id) => currentItems.find((item) => item.id === id))
        .filter((item): item is ListItem => item !== undefined);

      // Remove dragged items from the full array
      const remaining = currentItems.filter(
        (item) => !draggedItemIds.includes(item.id),
      );

      // `targetIdx` is expressed in the uncheckedItems index space, which still
      // includes the dragged items (this is what the drop indicator renders
      // against). Convert it to the uncheckedExcludingDragged space by removing
      // any dragged items that sit above the target. Without this, dragging an
      // item downward lands it one slot too far (the dragged item's vacated slot
      // above the target inflates the index).
      const draggedAboveTarget = uncheckedItems
        .slice(0, targetIdx)
        .filter((item) => draggedItemIds.includes(item.id)).length;
      const adjustedIdx = targetIdx - draggedAboveTarget;

      // Find where to insert in the full array. `adjustedIdx` is the position in
      // uncheckedExcludingDragged; map it back to an index in the remaining array.
      let insertAt: number;
      if (adjustedIdx >= uncheckedExcludingDragged.length) {
        // Insert after all unchecked items - find last unchecked item in remaining
        let lastUncheckedIdx = -1;
        for (let i = remaining.length - 1; i >= 0; i--) {
          if (!remaining[i].checked) {
            lastUncheckedIdx = i;
            break;
          }
        }
        insertAt = lastUncheckedIdx === -1 ? 0 : lastUncheckedIdx + 1;
      } else {
        // Find the item at adjustedIdx in uncheckedExcludingDragged
        const targetItem = uncheckedExcludingDragged[adjustedIdx];
        insertAt = remaining.findIndex((item) => item.id === targetItem.id);
      }

      insertAt = Math.max(0, Math.min(insertAt, remaining.length));

      // Insert at new position
      const newItems = [
        ...remaining.slice(0, insertAt),
        ...draggedItems,
        ...remaining.slice(insertAt),
      ];

      setItems(newItems);
      saveItems(newItems);
    },
    [saveItems],
  );

  // Unified drag start handler
  const startDrag = useCallback(
    (id: string, clientX: number, clientY: number) => {
      const currentItems = itemsRef.current;
      const ids = getItemWithChildren(id, currentItems);
      const startIndex = currentItems.findIndex((item) => item.id === id);
      const item = currentItems.find((i) => i.id === id);

      dragStateRef.current = {
        draggedIds: ids,
        startIndex,
        startX: clientX,
        startY: clientY,
        startIndent: item?.indent ?? 0,
        mode: "undecided",
      };
      setDraggedIds(ids);
    },
    [],
  );

  // Unified drag move handler
  const moveDrag = useCallback(
    (clientX: number, clientY: number) => {
      const dragState = dragStateRef.current;
      if (!dragState) return;

      const deltaX = clientX - dragState.startX;
      const deltaY = clientY - dragState.startY;

      // Determine mode based on which direction has more movement
      if (dragState.mode === "undecided") {
        const threshold = 10; // pixels before deciding direction
        if (Math.abs(deltaX) > threshold || Math.abs(deltaY) > threshold) {
          dragState.mode =
            Math.abs(deltaX) > Math.abs(deltaY) ? "horizontal" : "vertical";
        }
      }

      if (dragState.mode === "vertical") {
        // Vertical reordering
        const target = calculateDropTarget(clientY);
        setDropTargetIndex(target);
        setSwipeState(null);
      } else if (dragState.mode === "horizontal") {
        // Horizontal indentation
        setDropTargetIndex(null);
        const parentId = dragState.draggedIds[0];
        setSwipeState({ id: parentId, offset: deltaX });
      }
    },
    [calculateDropTarget],
  );

  // Unified drag end handler
  const endDrag = useCallback(() => {
    const dragState = dragStateRef.current;
    if (!dragState) {
      setDraggedIds([]);
      setDropTargetIndex(null);
      setSwipeState(null);
      return;
    }

    if (dragState.mode === "vertical") {
      // Apply vertical reordering
      const targetIndex = dropTargetRef.current;
      if (targetIndex !== null) {
        moveItemsToPosition(dragState.draggedIds, targetIndex);
      }
    } else if (dragState.mode === "horizontal") {
      // Apply horizontal indentation using ref for latest value
      const currentSwipe = swipeStateRef.current;
      if (currentSwipe) {
        const indentDelta = Math.round(currentSwipe.offset / SWIPE_THRESHOLD);
        if (indentDelta !== 0) {
          const newIndent = Math.max(
            0,
            Math.min(MAX_INDENT, dragState.startIndent + indentDelta),
          );
          setItemIndent(currentSwipe.id, newIndent);
        }
      }
    }

    dragStateRef.current = null;
    dropTargetRef.current = null;
    swipeStateRef.current = null;
    setDraggedIds([]);
    setDropTargetIndex(null);
    setSwipeState(null);
  }, [moveItemsToPosition, setItemIndent]);

  // Mouse handlers
  const handleGripMouseDown = useCallback(
    (e: React.MouseEvent, id: string) => {
      e.preventDefault();
      e.stopPropagation();

      startDrag(id, e.clientX, e.clientY);

      const onMouseMove = (e: MouseEvent) => {
        moveDrag(e.clientX, e.clientY);
      };

      const onMouseUp = () => {
        endDrag();
        document.removeEventListener("mousemove", onMouseMove);
        document.removeEventListener("mouseup", onMouseUp);
      };

      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    },
    [startDrag, moveDrag, endDrag],
  );

  // Touch handlers
  const handleGripTouchStart = useCallback(
    (e: React.TouchEvent, id: string) => {
      e.stopPropagation();
      const touch = e.touches[0];
      startDrag(id, touch.clientX, touch.clientY);

      const onTouchMove = (e: TouchEvent) => {
        e.preventDefault();
        const touch = e.touches[0];
        moveDrag(touch.clientX, touch.clientY);
      };

      const onTouchEnd = () => {
        endDrag();
        document.removeEventListener("touchmove", onTouchMove);
        document.removeEventListener("touchend", onTouchEnd);
      };

      document.addEventListener("touchmove", onTouchMove, { passive: false });
      document.addEventListener("touchend", onTouchEnd);
    },
    [startDrag, moveDrag, endDrag],
  );


  // Focus management - also scroll into view for mobile keyboards
  useEffect(() => {
    if (!focusRequest) return;
    const input = inputRefs.current.get(focusRequest.id);
    // Already focused: nothing to do, and don't scroll the view
    if (!input || input === document.activeElement) return;

    input.focus();
    // On mobile, scroll the input into view after a short delay
    // to account for the keyboard appearing
    setTimeout(() => {
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 300);
  }, [focusRequest]);

  const uncheckedItems = items.filter((item) => !item.checked);
  const checkedItems = items.filter((item) => item.checked);

  const removeCompleted = async () => {
    const completedCount = items.filter((item) => item.checked).length;
    if (completedCount === 0) return;

    const confirmed = await confirm({
      title: "Clear completed items",
      message: `Remove ${completedCount} completed item${completedCount === 1 ? "" : "s"}?`,
      confirmText: "Clear",
      variant: "danger",
    });

    if (confirmed) {
      removeItemsWithUndo(
        itemsRef.current.filter((item) => item.checked).map((item) => item.id),
      );
    }
  };

  const uncheckAll = async () => {
    const checkedCount = items.filter((item) => item.checked).length;
    if (checkedCount === 0) return;

    const confirmed = await confirm({
      title: "Uncheck all items",
      message: `Uncheck ${checkedCount} item${checkedCount === 1 ? "" : "s"}?`,
      confirmText: "Uncheck all",
      variant: "default",
    });

    if (confirmed) {
      const newItems = items.map((item) => ({ ...item, checked: false }));
      setItems(newItems);
      saveItems(newItems);
    }
  };

  return (
    <div ref={containerRef} className="space-y-1">
      {/* Unchecked items */}
      {uncheckedItems.map((item, index) => {
        const isBeingDragged = draggedIds.includes(item.id);
        // dropTargetIndex is now based on uncheckedItems array, so compare with index
        const showDropBefore = dropTargetIndex === index && !isBeingDragged;

        return (
          <div key={item.id}>
            {showDropBefore && (
              <div className="h-1 bg-primary-500 rounded-full mx-2 my-1" />
            )}
            <ListItemRow
              item={item}
              rowRef={(el) => {
                if (el) rowRefs.current.set(item.id, el);
                else rowRefs.current.delete(item.id);
              }}
              inputRef={(el) => {
                if (el) inputRefs.current.set(item.id, el);
                else inputRefs.current.delete(item.id);
              }}
              onToggle={() => toggleChecked(item.id)}
              onTextChange={(text, oldText) =>
                handleTextChange(item.id, text, oldText)
              }
              onKeyDown={(e) => handleKeyDown(e, item.id)}
              onPaste={() => {
                pasteOccurredRef.current = true;
              }}
              onDelete={() => deleteItem(item.id)}
              onInsertNewline={(cursorPos) => insertNewline(item.id, cursorPos)}
              isDragging={isBeingDragged}
              swipeOffset={swipeState?.id === item.id ? swipeState.offset : 0}
              onGripMouseDown={(e) => handleGripMouseDown(e, item.id)}
              onGripTouchStart={(e) => handleGripTouchStart(e, item.id)}
            />
            {/* Show drop indicator after last unchecked item */}
            {index === uncheckedItems.length - 1 &&
              dropTargetIndex !== null &&
              dropTargetIndex === uncheckedItems.length &&
              !isBeingDragged && (
                <div className="h-1 bg-primary-500 rounded-full mx-2 my-1" />
              )}
          </div>
        );
      })}

      {/* Add item button */}
      <button
        onClick={() => addItem()}
        className="flex items-center gap-2 px-2 py-2 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 rounded-lg w-full transition-colors"
      >
        <Plus className="w-4 h-4" />
        Add item
      </button>

      {/* Checked items */}
      {checkedItems.length > 0 && (
        <div className="pt-4 border-t border-gray-100 dark:border-gray-700 mt-4">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs text-gray-400 dark:text-gray-500">
              {checkedItems.length} completed
            </p>
            <div className="flex items-center gap-1">
              <button
                onClick={uncheckAll}
                className="flex items-center gap-1 px-2 py-1 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded transition-colors"
                title="Uncheck all"
              >
                <RotateCcw className="w-3 h-3" />
                Uncheck
              </button>
              <button
                onClick={removeCompleted}
                className="flex items-center gap-1 px-2 py-1 text-xs text-gray-500 dark:text-gray-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors"
                title="Remove completed items"
              >
                <Trash2 className="w-3 h-3" />
                Remove
              </button>
            </div>
          </div>
          {checkedItems.map((item) => {
            const isBeingDragged = draggedIds.includes(item.id);

            return (
              <ListItemRow
                key={item.id}
                item={item}
                rowRef={(el) => {
                  if (el) rowRefs.current.set(item.id, el);
                  else rowRefs.current.delete(item.id);
                }}
                inputRef={(el) => {
                  if (el) inputRefs.current.set(item.id, el);
                  else inputRefs.current.delete(item.id);
                }}
                onToggle={() => toggleChecked(item.id)}
                onTextChange={(text, oldText) =>
                  handleTextChange(item.id, text, oldText)
                }
                onKeyDown={(e) => handleKeyDown(e, item.id)}
                onPaste={() => {
                  pasteOccurredRef.current = true;
                }}
                onDelete={() => deleteItem(item.id)}
                onInsertNewline={(cursorPos) =>
                  insertNewline(item.id, cursorPos)
                }
                isDragging={isBeingDragged}
                swipeOffset={swipeState?.id === item.id ? swipeState.offset : 0}
                onGripMouseDown={(e) => handleGripMouseDown(e, item.id)}
                onGripTouchStart={(e) => handleGripTouchStart(e, item.id)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
