import { useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckSquare, ChevronDown, ChevronRight, Square, X } from "lucide-react";
import { useSyncStore } from "@/stores/syncStore";
import { fetchServerNote } from "@/services/sync";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { formatRelativeDate } from "@/utils/formatters";
import { diffNotes, noteLines, type ChangeBlock, type DiffLine, type NoteDiff } from "@/utils/noteDiff";
import type { LocalNote } from "@/services/db";
import type { Note } from "@/types";

interface ConflictResolverProps {
  onClose: () => void;
}

/**
 * Lists notes whose local edits clash with a newer server copy, shows both
 * versions side by side, and lets the user keep one of them.
 */
export function ConflictResolver({ onClose }: ConflictResolverProps) {
  const conflicts = useSyncStore((s) => s.conflicts);

  useEscapeKey(onClose);

  // Close automatically once everything is resolved
  useEffect(() => {
    if (conflicts.length === 0) onClose();
  }, [conflicts.length, onClose]);

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 flex-shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              Sync conflicts
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              These notes were changed here and on another device. Choose which
              version to keep.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          {conflicts.map((note) => (
            <ConflictItem key={note.id} localNote={note} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ConflictItem({ localNote }: { localNote: LocalNote }) {
  const resolveConflict = useSyncStore((s) => s.resolveConflict);
  const [serverNote, setServerNote] = useState<Note | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resolving, setResolving] = useState<"local" | "server" | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [showFull, setShowFull] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchServerNote(localNote.id)
      .then((n) => !cancelled && setServerNote(n))
      .catch((e: Error) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [localNote.id]);

  const diff = useMemo(
    () => (serverNote ? diffNotes(localNote, serverNote, localNote._conflictBase) : null),
    [localNote, serverNote],
  );

  const resolve = async (choice: "local" | "server") => {
    setResolving(choice);
    setResolveError(null);
    try {
      await resolveConflict(localNote.id, choice);
    } catch (e) {
      setResolveError((e as Error).message);
      setResolving(null);
    }
  };

  const title = localNote.title || serverNote?.title || "Untitled";

  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-3">
      <div className="flex items-center gap-2 mb-3">
        <AlertCircle className="w-4 h-4 text-orange-500 flex-shrink-0" />
        <h3 className="font-medium text-gray-900 dark:text-gray-100 truncate">{title}</h3>
      </div>

      {loadError ? (
        <p className="text-sm text-red-600 dark:text-red-400 mb-3">
          Couldn't load the server version: {loadError}
        </p>
      ) : serverNote === undefined ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">Loading server version…</p>
      ) : serverNote === null ? (
        <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
          This note was deleted on another device, but changed here.
        </p>
      ) : (
        diff && <DiffView diff={diff} />
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <ChooseButton
          label="Keep this device's version"
          updatedAt={localNote._localUpdatedAt}
          side="local"
          busy={resolving === "local"}
          disabled={resolving !== null || serverNote === undefined}
          onChoose={() => resolve("local")}
        />
        <ChooseButton
          label={serverNote === null ? "Delete here too" : "Keep server version"}
          updatedAt={serverNote?.updated_at}
          side="server"
          busy={resolving === "server"}
          disabled={resolving !== null || serverNote === undefined || !!loadError}
          onChoose={() => resolve("server")}
        />
      </div>

      {resolveError && (
        <p className="mt-2 text-sm text-red-600 dark:text-red-400">{resolveError}</p>
      )}

      <button
        onClick={() => setShowFull(!showFull)}
        className="mt-3 flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
      >
        {showFull ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        {showFull ? "Hide full versions" : "Show full versions"}
      </button>
      {showFull && (
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <FullVersion label="This device" note={localNote} />
          {serverNote ? (
            <FullVersion label="Server" note={serverNote} />
          ) : (
            serverNote === null && <FullVersion label="Server" />
          )}
        </div>
      )}
    </div>
  );
}

const SIDE_STYLES = {
  local: {
    name: "This device",
    tag: "text-blue-700 dark:text-blue-300",
    row: "bg-blue-50 dark:bg-blue-900/20",
    button: "btn btn-primary",
  },
  server: {
    name: "Server",
    tag: "text-amber-700 dark:text-amber-300",
    row: "bg-amber-50 dark:bg-amber-900/20",
    button: "btn btn-primary",
  },
} as const;

const WHERE: Record<"local" | "server", string> = {
  local: "this device",
  server: "the server",
};

/** E.g. "Added on this device", "Changed on both" or "Moved on the server". */
function changeCaption({ changedBy, local, server, moved }: ChangeBlock) {
  const on = changedBy && (changedBy === "both" ? " on both" : ` on ${WHERE[changedBy]}`);
  if (moved) {
    const edited = JSON.stringify(local) !== JSON.stringify(server);
    return `${edited ? "Moved and changed" : "Moved"}${on ?? ""}`;
  }
  if (!changedBy) return undefined;
  if (changedBy === "both") return "Changed on both";
  const onlyOn = server.length === 0 ? "local" : local.length === 0 ? "server" : null;
  if (onlyOn === null) return `Changed${on}`;
  return `${onlyOn === changedBy ? "Added" : "Removed"}${on}`;
}

/** The parts of the note that differ, with a little unchanged context. */
function DiffView({ diff }: { diff: NoteDiff }) {
  const count = diff.changeCount + (diff.title ? 1 : 0) + diff.other.length;
  return (
    <div className="mb-3 rounded-md border border-gray-200 dark:border-gray-700 text-sm overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-gray-50 dark:bg-gray-900/40 text-xs text-gray-500 dark:text-gray-400">
        <span>
          {count === 0
            ? "The two versions are the same"
            : `${count} difference${count === 1 ? "" : "s"}`}
        </span>
        <span className="flex gap-3">
          <span className={SIDE_STYLES.local.tag}>■ This device</span>
          <span className={SIDE_STYLES.server.tag}>■ Server</span>
        </span>
      </div>

      {diff.other.length > 0 && (
        <ul className="px-3 py-1.5 text-xs text-gray-600 dark:text-gray-300 border-b border-gray-200 dark:border-gray-700">
          {diff.other.map((o) => (
            <li key={o}>{o}</li>
          ))}
        </ul>
      )}

      <div className="divide-y divide-gray-100 dark:divide-gray-700/60">
        {diff.title && (
          <ChangeBlock
            caption="Title"
            local={[{ text: diff.title.local }]}
            server={[{ text: diff.title.server }]}
          />
        )}
        {diff.changeCount > 0 &&
          diff.content.map((block, i) =>
            block.type === "same" ? (
              <div key={i} className="py-0.5">
                {block.lines.map((line, j) => (
                  <LineRow key={j} line={line} className="text-gray-400 dark:text-gray-500" />
                ))}
              </div>
            ) : block.type === "skipped" ? (
              <p key={i} className="px-3 py-1 text-xs text-gray-400 dark:text-gray-500">
                ⋯ {block.count} unchanged
              </p>
            ) : (
              <ChangeBlock
                key={i}
                caption={changeCaption(block)}
                local={block.local}
                server={block.server}
              />
            ),
          )}
      </div>
    </div>
  );
}

function ChangeBlock({
  caption,
  local,
  server,
}: {
  caption?: string;
  local: DiffLine[];
  server: DiffLine[];
}) {
  return (
    <div className="py-1">
      {caption && (
        <p className="px-3 text-[11px] uppercase tracking-wide text-gray-400 dark:text-gray-500">
          {caption}
        </p>
      )}
      <SideLines side="local" lines={local} />
      <SideLines side="server" lines={server} />
    </div>
  );
}

function SideLines({ side, lines }: { side: "local" | "server"; lines: DiffLine[] }) {
  const style = SIDE_STYLES[side];
  return (
    <div className={`flex gap-2 px-3 py-0.5 ${style.row}`}>
      <span className={`w-16 flex-shrink-0 text-[11px] font-semibold leading-5 ${style.tag}`}>
        {style.name}
      </span>
      <div className="min-w-0 flex-1">
        {lines.length === 0 ? (
          <em className="text-xs leading-5 text-gray-500 dark:text-gray-400">
            Not on {WHERE[side]}
          </em>
        ) : (
          lines.map((line, i) => (
            <LineRow key={i} line={line} className="text-gray-900 dark:text-gray-100" bare />
          ))
        )}
      </div>
    </div>
  );
}

/** A list item (tick box, indent) or a line of text. */
function LineRow({
  line,
  className,
  bare,
}: {
  line: DiffLine;
  className: string;
  /** No horizontal padding of its own */
  bare?: boolean;
}) {
  const isItem = line.checked !== undefined;
  const Box = line.checked ? CheckSquare : Square;
  return (
    <div
      className={`flex items-start gap-1.5 leading-5 break-words ${bare ? "" : "px-3"} ${className}`}
      style={{ marginLeft: (line.indent ?? 0) * 16 }}
    >
      {isItem && <Box className="w-3.5 h-3.5 mt-[3px] flex-shrink-0" />}
      <span className={`min-w-0 whitespace-pre-wrap ${line.checked ? "line-through" : ""}`}>
        {line.text || <em className="text-gray-400">empty</em>}
      </span>
    </div>
  );
}

function ChooseButton({
  label,
  updatedAt,
  side,
  busy,
  disabled,
  onChoose,
}: {
  label: string;
  updatedAt?: string;
  side: "local" | "server";
  busy: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      onClick={onChoose}
      disabled={disabled}
      className={`${SIDE_STYLES[side].button} text-sm disabled:opacity-50 flex flex-col items-center`}
    >
      <span>{busy ? "Saving…" : label}</span>
      {updatedAt && (
        <span className="text-[11px] opacity-75 font-normal">
          edited {formatRelativeDate(updatedAt).toLowerCase()}
        </span>
      )}
    </button>
  );
}

/** One version in full, for reading it as a whole. */
function FullVersion({ label, note }: { label: string; note?: Note }) {
  const lines = note ? noteLines(note) : [];
  return (
    <div className="rounded-md bg-gray-50 dark:bg-gray-900/40 p-2 min-w-0">
      <p className="px-1 mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {label}
      </p>
      <div className="max-h-80 overflow-y-auto text-sm">
        {!note ? (
          <em className="px-1 text-gray-500">Deleted</em>
        ) : (
          <>
            {note.title && (
              <p className="px-1 mb-1 font-medium text-gray-900 dark:text-gray-100">{note.title}</p>
            )}
            {lines.length === 0 ? (
              <em className="px-1 text-gray-400">Empty</em>
            ) : (
              lines.map((line, i) => (
                <LineRow key={i} line={line} className="text-gray-700 dark:text-gray-300 px-1" bare />
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
}
