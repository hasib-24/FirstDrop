import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Download,
  File as FileIcon,
  FolderDown,
  HardDrive,
  Lock,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react'
import {
  MEMORY_WARNING_THRESHOLD_BYTES,
  supportsOpfs,
  supportsSaveFilePicker,
} from '../transfer/opfs'
import type { TransferItemSnapshot } from '../transfer/transferEngine'
import { formatBytes, formatEta, formatSpeed } from '../utils/format'

interface TransferQueueProps {
  connected: boolean
  transfers: TransferItemSnapshot[]
  hasActiveTransfer: boolean
  wakeLockActive: boolean
  onEnqueueFiles: (files: File[]) => void
  onAcceptTransfer: (
    transferId: string,
    options?: { useSavePicker?: boolean },
  ) => Promise<void>
  onDeclineTransfer: (transferId: string) => void
  onCancelTransfer: (transferId: string) => Promise<void>
  onSaveTransfer: (transferId: string) => Promise<boolean>
  onClearFinished: () => void
}

function backendLabel(backend: TransferItemSnapshot['storageBackend']): string | null {
  switch (backend) {
    case 'picker':
      return 'Direct to Disk'
    case 'opfs-writable':
    case 'opfs-worker':
      return 'OPFS Disk Stream'
    case 'memory':
      return 'In-Memory Buffer'
    default:
      return null
  }
}

export function TransferQueue({
  connected,
  transfers,
  hasActiveTransfer,
  wakeLockActive,
  onEnqueueFiles,
  onAcceptTransfer,
  onDeclineTransfer,
  onCancelTransfer,
  onSaveTransfer,
  onClearFinished,
}: TransferQueueProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  const hasPicker = supportsSaveFilePicker()
  const hasOpfs = supportsOpfs()

  const handleFilesSelected = (fileList: FileList | null): void => {
    if (!fileList || fileList.length === 0) return
    const files = Array.from(fileList)
    onEnqueueFiles(files)
  }

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>): void => {
    handleFilesSelected(e.target.files)
    e.target.value = ''
  }

  const handleDragOver = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    if (connected) {
      setIsDragging(true)
    }
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setIsDragging(false)
    if (!connected) return
    handleFilesSelected(e.dataTransfer.files)
  }

  const hasFinishedItems = transfers.some(
    (t) =>
      t.status === 'completed' ||
      t.status === 'cancelled' ||
      t.status === 'declined' ||
      t.status === 'error',
  )

  return (
    <section className="flex flex-col gap-4">
      {/* Foreground / Wake Lock reminder during active transfers */}
      {hasActiveTransfer && (
        <div
          data-testid="foreground-warning"
          className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="flex-1">
            <p className="font-semibold text-amber-950 dark:text-amber-100">
              Keep FastDrop in the foreground during transfer
            </p>
            <p className="mt-0.5 text-amber-800/90 dark:text-amber-200/80">
              Mobile browsers suspend WebRTC sockets when the screen locks or the tab
              is backgrounded.{' '}
              {wakeLockActive
                ? 'Screen Wake Lock is active.'
                : 'Keep your screen awake until the transfer finishes.'}
            </p>
          </div>
        </div>
      )}

      {/* Drag & Drop + Multi-file Picker */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative rounded-2xl border-2 border-dashed p-6 text-center transition sm:p-8 ${
          !connected
            ? 'border-zinc-200 bg-zinc-100/70 opacity-70 dark:border-zinc-800 dark:bg-zinc-900/30 dark:opacity-60'
            : isDragging
              ? 'border-emerald-500 bg-emerald-50 dark:border-emerald-400 dark:bg-emerald-500/10'
              : 'border-zinc-300 bg-white hover:border-zinc-400 dark:border-zinc-700/80 dark:bg-zinc-900/60 dark:hover:border-zinc-600'
        }`}
      >
        <input
          ref={fileInputRef}
          data-testid="file-input"
          type="file"
          multiple
          disabled={!connected}
          onChange={handleFileInputChange}
          className="hidden"
        />

        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:bg-zinc-800 dark:text-emerald-400">
          <Upload className="h-5 w-5" />
        </div>

        <h3 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100 sm:text-base">
          {connected
            ? 'Drop files here or select to send'
            : 'Pair a device to start sending files'}
        </h3>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Bidirectional queue · Streams large files straight to disk via OPFS without RAM
          crashes
        </p>

        <button
          type="button"
          data-testid="select-files-btn"
          disabled={!connected}
          onClick={() => fileInputRef.current?.click()}
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
        >
          <Upload className="h-4 w-4" />
          Choose Files
        </button>
      </div>

      {/* Transfer Queue List */}
      {transfers.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Transfers ({transfers.length})
            </h3>
            {hasFinishedItems && (
              <button
                type="button"
                onClick={onClearFinished}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-500 transition hover:bg-zinc-200 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Finished
              </button>
            )}
          </div>

          <ul className="flex flex-col gap-3" data-testid="transfer-list">
            {transfers.map((item) => {
              const percent =
                item.size > 0
                  ? Math.min(100, (item.bytesTransferred / item.size) * 100)
                  : item.status === 'completed'
                    ? 100
                    : 0
              const storageText = backendLabel(item.storageBackend)
              const showLargeMemoryWarning =
                item.direction === 'receive' &&
                item.size > MEMORY_WARNING_THRESHOLD_BYTES &&
                ((!hasOpfs && !hasPicker && item.status === 'awaiting_acceptance') ||
                  item.storageBackend === 'memory')

              return (
                <li
                  key={item.id}
                  data-testid={`transfer-item-${item.direction}`}
                  data-transfer-id={item.id}
                  data-transfer-status={item.status}
                  className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/80 dark:shadow-none"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <div
                        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                          item.direction === 'send'
                            ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                            : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {item.direction === 'send' ? (
                          <ArrowUpRight className="h-4 w-4" />
                        ) : (
                          <ArrowDownLeft className="h-4 w-4" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            <FileIcon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                            <span className="truncate">{item.name}</span>
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span>{formatBytes(item.size)}</span>
                          <span>·</span>
                          <span className="capitalize">
                            {item.direction === 'send' ? 'Sending' : 'Receiving'}
                          </span>
                          {storageText && (
                            <>
                              <span>·</span>
                              <span
                                data-testid="storage-backend-badge"
                                className="inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-300"
                              >
                                <HardDrive className="h-3 w-3 text-zinc-400" />
                                {storageText}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Action buttons */}
                    <div className="flex shrink-0 items-center gap-2">
                      {(item.status === 'transferring' ||
                        item.status === 'queued' ||
                        (item.status === 'awaiting_acceptance' &&
                          item.direction === 'send')) && (
                        <button
                          type="button"
                          data-testid="cancel-transfer-btn"
                          onClick={() => void onCancelTransfer(item.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 bg-zinc-100 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-rose-400 hover:bg-rose-50 hover:text-rose-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:border-rose-500/50 dark:hover:bg-rose-500/15 dark:hover:text-rose-200"
                        >
                          <X className="h-3.5 w-3.5" />
                          Cancel
                        </button>
                      )}

                      {item.canSaveToDisk && (
                        <button
                          type="button"
                          data-testid="save-file-btn"
                          onClick={() => void onSaveTransfer(item.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Save
                        </button>
                      )}

                      {item.direction === 'receive' &&
                        item.status === 'completed' &&
                        item.storageBackend === 'picker' && (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Saved to Disk
                          </span>
                        )}
                    </div>
                  </div>

                  {/* Warning when OPFS is unavailable for >500 MB files */}
                  {showLargeMemoryWarning && (
                    <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>
                        OPFS disk streaming is unavailable in this browser context.
                        Receiving files over 500 MB in memory may crash the tab.
                      </span>
                    </div>
                  )}

                  {/* Receiver Accept / Decline Controls */}
                  {item.direction === 'receive' &&
                    item.status === 'awaiting_acceptance' && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800/80">
                        {hasPicker ? (
                          <>
                            <button
                              type="button"
                              data-testid="accept-picker-btn"
                              onClick={() =>
                                void onAcceptTransfer(item.id, {
                                  useSavePicker: true,
                                })
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                            >
                              <FolderDown className="h-3.5 w-3.5" />
                              Accept & Save to Disk
                            </button>
                            <button
                              type="button"
                              data-testid="accept-opfs-btn"
                              onClick={() =>
                                void onAcceptTransfer(item.id, {
                                  useSavePicker: false,
                                })
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
                            >
                              <HardDrive className="h-3.5 w-3.5" />
                              Accept (OPFS)
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            data-testid="accept-opfs-btn"
                            onClick={() =>
                              void onAcceptTransfer(item.id, {
                                useSavePicker: false,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Accept
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="decline-transfer-btn"
                          onClick={() => onDeclineTransfer(item.id)}
                          className="inline-flex items-center gap-1 rounded-xl border border-zinc-300 bg-zinc-100 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:border-rose-400 hover:text-rose-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:border-rose-500/50 dark:hover:text-rose-200"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Decline
                        </button>
                      </div>
                    )}

                  {/* Sender awaiting acceptance notice */}
                  {item.direction === 'send' &&
                    item.status === 'awaiting_acceptance' && (
                      <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">
                        Waiting for receiver to tap Accept before sending bytes…
                      </p>
                    )}

                  {item.status === 'queued' && (
                    <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
                      Accepted · Queued to send next…
                    </p>
                  )}

                  {/* Progress & Live Telemetry */}
                  {(item.status === 'transferring' || item.status === 'completed') && (
                    <div className="mt-3">
                      <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                        <div
                          className={`h-full rounded-full transition-all duration-150 ${
                            item.status === 'completed'
                              ? 'bg-emerald-500 dark:bg-emerald-400'
                              : item.direction === 'send'
                                ? 'bg-sky-500 dark:bg-sky-400'
                                : 'bg-emerald-600 dark:bg-emerald-500'
                          }`}
                          style={{ width: `${percent.toFixed(1)}%` }}
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                        <span className="font-mono text-zinc-800 dark:text-zinc-200">
                          {percent.toFixed(1)}%{' '}
                          <span className="text-zinc-500">
                            ({formatBytes(item.bytesTransferred)} /{' '}
                            {formatBytes(item.size)})
                          </span>
                        </span>

                        {item.status === 'transferring' ? (
                          <div className="flex items-center gap-3 font-mono">
                            <span
                              data-testid="transfer-speed"
                              className="font-semibold text-emerald-600 dark:text-emerald-400"
                            >
                              {formatSpeed(item.speedBps)}
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400">
                              ETA {formatEta(item.etaSeconds)}
                            </span>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Completed
                            {item.startedAt &&
                            item.completedAt &&
                            item.completedAt > item.startedAt
                              ? ` · Avg ${formatSpeed(
                                  item.size / ((item.completedAt - item.startedAt) / 1000),
                                )}`
                              : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Terminal error/cancel states */}
                  {(item.status === 'cancelled' ||
                    item.status === 'declined' ||
                    item.status === 'error') && (
                    <p
                      className={`mt-2.5 text-xs ${
                        item.status === 'error'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-zinc-500 dark:text-zinc-400'
                      }`}
                    >
                      {item.errorMessage ??
                        (item.status === 'declined'
                          ? 'Declined'
                          : item.status === 'cancelled'
                            ? 'Cancelled'
                            : 'Transfer failed')}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}
