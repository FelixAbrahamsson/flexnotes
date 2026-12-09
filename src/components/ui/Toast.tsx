import { createContext, useContext, useState, useCallback, useRef, useEffect, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface ToastOptions {
  message: string
  /** Optional undo callback. If provided, an "Undo" button is shown. */
  onUndo?: () => void
  /** Duration in milliseconds before auto-dismiss. Default: 5000 */
  duration?: number
  /**
   * Showing a toast with the same key as one on screen replaces it in place
   * (and restarts its timer) instead of stacking another toast.
   */
  key?: string
  /**
   * Called when the toast goes away by timing out or being closed with its x.
   * Not called when Undo is clicked, when it is replaced by a toast with the
   * same key, or when it is dismissed through the handle `showToast` returns.
   */
  onClose?: () => void
}

/** Removes the toast, if it is still showing. */
type DismissToast = () => void

interface ToastContextType {
  showToast: (options: ToastOptions) => DismissToast
}

const ToastContext = createContext<ToastContextType | null>(null)

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider')
  }
  return context.showToast
}

interface ActiveToast extends ToastOptions {
  id: number
  /** React key: stays the same when a keyed toast is replaced, so it doesn't re-animate. */
  renderKey: string
  exiting: boolean
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ActiveToast[]>([])
  const toastsRef = useRef<ActiveToast[]>([])
  const nextId = useRef(0)
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())

  const updateToasts = useCallback((update: (prev: ActiveToast[]) => ActiveToast[]) => {
    toastsRef.current = update(toastsRef.current)
    setToasts(toastsRef.current)
  }, [])

  // Cleanup timers on unmount
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(t => clearTimeout(t))
    }
  }, [])

  const clearTimer = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.current.delete(id)
    }
  }, [])

  const dismissToast = useCallback((id: number, notify: boolean) => {
    const toast = toastsRef.current.find(t => t.id === id)
    if (!toast || toast.exiting) return
    clearTimer(id)
    // Start exit animation, then remove
    updateToasts(prev => prev.map(t => t.id === id ? { ...t, exiting: true } : t))
    setTimeout(() => {
      updateToasts(prev => prev.filter(t => t.id !== id))
    }, 200)
    if (notify) toast.onClose?.()
  }, [clearTimer, updateToasts])

  const showToast = useCallback((options: ToastOptions) => {
    const id = nextId.current++
    const duration = options.duration ?? 5000
    const replaced = options.key !== undefined
      ? toastsRef.current.find(t => t.key === options.key && !t.exiting)
      : undefined
    const toast: ActiveToast = {
      ...options,
      id,
      renderKey: replaced?.renderKey ?? `toast-${id}`,
      exiting: false,
    }

    if (replaced) {
      clearTimer(replaced.id)
      updateToasts(prev => prev.map(t => t.id === replaced.id ? toast : t))
    } else {
      updateToasts(prev => [...prev, toast])
    }

    timers.current.set(id, setTimeout(() => dismissToast(id, true), duration))
    return () => dismissToast(id, false)
  }, [clearTimer, dismissToast, updateToasts])

  const handleUndo = useCallback((toast: ActiveToast) => {
    // May show a follow-up toast with the same key (e.g. to undo the action
    // before this one), which replaces this one in place
    toast.onUndo?.()
    dismissToast(toast.id, false)
  }, [dismissToast])

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      {/* Toast container - fixed at bottom center */}
      {toasts.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[200] flex flex-col gap-2 items-center pointer-events-none">
          {toasts.map(toast => (
            <div
              key={toast.renderKey}
              className={`pointer-events-auto flex items-center gap-3 px-4 py-3 bg-gray-800 dark:bg-gray-700 text-white rounded-lg shadow-lg max-w-sm transition-all duration-200 ${
                toast.exiting
                  ? 'opacity-0 translate-y-2'
                  : 'opacity-100 translate-y-0 animate-in fade-in slide-in-from-bottom-4'
              }`}
            >
              <p className="text-sm flex-1">{toast.message}</p>
              {toast.onUndo && (
                <button
                  // Don't take focus (and the mobile keyboard) from what is being edited
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleUndo(toast)}
                  className="text-sm font-semibold text-primary-400 hover:text-primary-300 flex-shrink-0"
                >
                  Undo
                </button>
              )}
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => dismissToast(toast.id, true)}
                className="text-gray-400 hover:text-gray-200 flex-shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}
