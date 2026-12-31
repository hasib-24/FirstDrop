import { useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Copy,
  ExternalLink,
  Send,
} from 'lucide-react'
import type { ClipboardItem } from '../transfer/transferEngine'
import { formatTimeShort, isHttpUrl } from '../utils/format'

interface QuickClipboardProps {
  connected: boolean
  items: ClipboardItem[]
  onSendText: (text: string) => boolean
}

export function QuickClipboard({
  connected,
  items,
  onSendText,
}: QuickClipboardProps) {
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const handleSend = (): void => {
    if (!draft.trim() || !connected) return
    const ok = onSendText(draft)
    if (ok) {
      setDraft('')
    }
  }

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault()
    handleSend()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleCopy = async (id: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId(null), 1600)
    } catch {
      // Ignore if clipboard API blocked
    }
  }

  const receivedCount = items.filter((i) => i.direction === 'received').length

  return (
    <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60 dark:shadow-none">
      <button
        type="button"
        data-testid="clipboard-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between px-4 py-3.5 text-left transition hover:bg-zinc-50 dark:hover:bg-zinc-900"
      >
        <div className="flex items-center gap-2.5">
          <Clipboard className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Quick Clipboard / Link Share
          </span>
          {receivedCount > 0 && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
              {receivedCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="hidden sm:inline">Direct P2P only</span>
          {expanded ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-zinc-200 p-4 dark:border-zinc-800/80">
          <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
            <textarea
              data-testid="clipboard-input"
              rows={2}
              disabled={!connected}
              placeholder={
                connected
                  ? 'Paste a URL or text snippet to send over P2P DataChannel…'
                  : 'Connect to a peer to share links or text snippets'
              }
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              className="flex-1 resize-none rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            <button
              type="submit"
              data-testid="clipboard-send-btn"
              disabled={!connected || draft.trim().length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 sm:self-stretch"
            >
              <Send className="h-4 w-4" />
              Send
            </button>
          </form>

          {items.length > 0 ? (
            <ul
              data-testid="clipboard-list"
              className="mt-3 flex max-h-60 flex-col gap-2 overflow-y-auto"
            >
              {items.map((item) => {
                const isUrl = isHttpUrl(item.text)
                return (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-950/70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                        <span
                          className={
                            item.direction === 'received'
                              ? 'font-medium text-emerald-600 dark:text-emerald-400'
                              : 'font-medium text-sky-600 dark:text-sky-400'
                          }
                        >
                          {item.direction === 'received' ? 'Received' : 'Sent'}
                        </span>
                        <span>·</span>
                        <span>{formatTimeShort(item.timestamp)}</span>
                      </div>

                      {isUrl ? (
                        <a
                          href={item.text.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex items-center gap-1 break-all text-sm text-emerald-700 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-600 dark:text-emerald-300 dark:hover:text-emerald-200"
                        >
                          {item.text.trim()}
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                        </a>
                      ) : (
                        <p className="mt-1 whitespace-pre-wrap break-words text-sm text-zinc-800 dark:text-zinc-200">
                          {item.text}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      data-testid="clipboard-copy-btn"
                      onClick={() => void handleCopy(item.id, item.text)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                    >
                      {copiedId === item.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-3 text-xs text-zinc-500">
              Text and links sent here travel strictly over your encrypted P2P
              DataChannel — never stored in Firebase.
            </p>
          )}
        </div>
      )}
    </section>
  )
}
