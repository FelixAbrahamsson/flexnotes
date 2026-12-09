/**
 * List-item tree helpers.
 *
 * List notes are stored as a flat array where hierarchy is expressed by an
 * `indent` level. A node's "children" are the contiguous following items whose
 * indent is strictly greater than the node's own.
 */

/**
 * Return the id of `itemId` plus the ids of all its descendants (contiguous
 * following items with a deeper indent). Returns an empty array if the item is
 * not found.
 */
export function getItemWithChildren<T extends { id: string; indent?: number }>(
  itemId: string,
  itemList: T[]
): string[] {
  const index = itemList.findIndex((item) => item.id === itemId)
  if (index === -1) return []

  const parentIndent = itemList[index].indent ?? 0
  const ids = [itemId]

  for (let i = index + 1; i < itemList.length; i++) {
    const itemIndent = itemList[i].indent ?? 0
    if (itemIndent > parentIndent) {
      ids.push(itemList[i].id)
    } else {
      break
    }
  }

  return ids
}

/**
 * Return the items displayed directly before and after `itemId`. Ticked and
 * unticked items are displayed in separate sections but share one array, so
 * these aren't necessarily its neighbours in the array.
 */
export function getDisplayedNeighbors<T extends { id: string; checked: boolean }>(
  itemId: string,
  itemList: T[]
): { prev?: T; next?: T } {
  const item = itemList.find((i) => i.id === itemId)
  if (!item) return {}

  const section = itemList.filter((i) => i.checked === item.checked)
  const index = section.indexOf(item)
  return { prev: section[index - 1], next: section[index + 1] }
}

/**
 * Ids of `itemId` and the children displayed under it: its descendants that
 * are in the same (ticked or unticked) section as the item itself. A child in
 * the other section is shown away from its parent, so it isn't part of what
 * the user sees as the item.
 */
export function getDisplayedItemWithChildren<
  T extends { id: string; indent?: number; checked: boolean },
>(itemId: string, itemList: T[]): string[] {
  const item = itemList.find((i) => i.id === itemId)
  if (!item) return []
  const ids = new Set(getItemWithChildren(itemId, itemList))
  return itemList
    .filter((i) => ids.has(i.id) && i.checked === item.checked)
    .map((i) => i.id)
}

/** An item taken out of a list, with what's needed to put it back. */
export interface RemovedItem<T> {
  item: T
  /** Id of the item before it when it was removed, or null if it was first. */
  afterId: string | null
  /** Its index when it was removed: the fallback if `afterId` is gone. */
  index: number
}

/** Remove the items with the given ids, remembering where they were. */
export function removeItems<T extends { id: string }>(
  itemList: T[],
  ids: string[]
): { items: T[]; removed: RemovedItem<T>[] } {
  const idSet = new Set(ids)
  const removed: RemovedItem<T>[] = []
  itemList.forEach((item, index) => {
    if (idSet.has(item.id)) {
      removed.push({ item, afterId: itemList[index - 1]?.id ?? null, index })
    }
  })
  return { items: itemList.filter((item) => !idSet.has(item.id)), removed }
}

/**
 * Put removed items back where they were, after the item that preceded each
 * one. Items that are in the list again (e.g. restored by a sync) are skipped.
 */
export function restoreItems<T extends { id: string }>(
  itemList: T[],
  removed: RemovedItem<T>[]
): T[] {
  const result = [...itemList]
  for (const { item, afterId, index } of removed) {
    if (result.some((i) => i.id === item.id)) continue
    const afterIndex = afterId === null ? -1 : result.findIndex((i) => i.id === afterId)
    const insertAt =
      afterId === null ? 0 : afterIndex === -1 ? Math.min(index, result.length) : afterIndex + 1
    result.splice(insertAt, 0, item)
  }
  return result
}
