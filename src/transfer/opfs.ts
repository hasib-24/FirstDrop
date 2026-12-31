export const OPFS_TEMP_PREFIX = 'fastdrop_tmp_'
const OPFS_LOCK_PREFIX = 'fastdrop-opfs-file:'
export const MEMORY_WARNING_THRESHOLD_BYTES = 500 * 1024 * 1024 // 500 MB

export type StorageBackend = 'picker' | 'opfs-writable' | 'opfs-worker' | 'memory'

interface SaveFilePickerOptions {
  suggestedName?: string
  excludeAcceptAllOption?: boolean
}

interface WindowWithSavePicker extends Window {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>
}

interface HeldFileLock {
  release: () => void
}

const heldLocks = new Map<string, HeldFileLock>()

export function supportsSaveFilePicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithSavePicker).showSaveFilePicker === 'function'
  )
}

export function supportsOpfs(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.getDirectory === 'function'
  )
}

function supportsCreateWritable(handle: FileSystemFileHandle): boolean {
  return typeof handle.createWritable === 'function'
}

/**
 * Acquires a page-scoped Web Lock on an OPFS temp filename so other open tabs
 * will never delete this file during their page-load cleanup sweep.
 */
async function acquireOpfsFileLock(tempFileName: string): Promise<void> {
  if (heldLocks.has(tempFileName)) {
    return
  }
  if (typeof navigator === 'undefined' || !navigator.locks) {
    return
  }

  await new Promise<void>((resolveAcquired) => {
    void navigator.locks.request(
      `${OPFS_LOCK_PREFIX}${tempFileName}`,
      { mode: 'exclusive' },
      () =>
        new Promise<void>((resolveRelease) => {
          heldLocks.set(tempFileName, { release: resolveRelease })
          resolveAcquired()
        }),
    )
  })
}

export function releaseOpfsFileLock(tempFileName: string): void {
  const held = heldLocks.get(tempFileName)
  if (held) {
    heldLocks.delete(tempFileName)
    held.release()
  }
}

/**
 * Cleans up stale OPFS temporary files from previous page loads ONLY.
 * Uses Web Locks (`ifAvailable: true`) so files actively held or staged
 * by any other open FastDrop tab are skipped safely.
 */
export async function cleanupStaleOpfsFiles(): Promise<number> {
  if (!supportsOpfs()) {
    return 0
  }

  let removedCount = 0
  try {
    const root = await navigator.storage.getDirectory()
    if (typeof root.entries !== 'function') {
      return 0
    }

    const candidates: string[] = []
    for await (const [name, handle] of root.entries()) {
      if (handle.kind === 'file' && name.startsWith(OPFS_TEMP_PREFIX)) {
        candidates.push(name)
      }
    }

    for (const name of candidates) {
      if (heldLocks.has(name)) {
        continue
      }

      if (typeof navigator !== 'undefined' && navigator.locks) {
        await navigator.locks.request(
          `${OPFS_LOCK_PREFIX}${name}`,
          { mode: 'exclusive', ifAvailable: true },
          async (lock) => {
            if (!lock) {
              // Another open tab owns this OPFS file — do not touch it.
              return
            }
            try {
              await root.removeEntry(name)
              removedCount += 1
            } catch {
              // Ignore races or already-removed entries
            }
          },
        )
      } else {
        try {
          await root.removeEntry(name)
          removedCount += 1
        } catch {
          // Ignore
        }
      }
    }
  } catch {
    // OPFS unavailable in restricted contexts
  }

  return removedCount
}

export async function promptSaveFileHandle(
  suggestedName: string,
): Promise<FileSystemFileHandle | null> {
  if (!supportsSaveFilePicker()) {
    return null
  }
  const picker = (window as WindowWithSavePicker).showSaveFilePicker
  if (!picker) {
    return null
  }
  return picker({ suggestedName })
}

export interface FileStreamWriter {
  readonly backend: StorageBackend
  readonly bytesWritten: number
  readonly tempFileName: string | null
  enqueueWrite(chunk: Uint8Array): Promise<number>
  finalize(): Promise<void>
  abort(): Promise<void>
  getDownloadFile(): Promise<File | null>
}

const WRITE_COALESCE_TARGET_BYTES = 2 * 1024 * 1024 // 2 MB coalesced disk writes
const WRITE_COALESCE_TIME_MS = 200
const WRITE_COALESCE_MIN_TIME_FLUSH_BYTES = 256 * 1024 // 256 KB

class WritableStreamFileWriter implements FileStreamWriter {
  readonly backend: StorageBackend
  readonly tempFileName: string | null
  private readonly fileHandle: FileSystemFileHandle
  private writable: FileSystemWritableFileStream | null
  private writeChain: Promise<void> = Promise.resolve()
  private pendingChunks: Uint8Array[] = []
  private pendingBytes = 0
  private lastFlushAt = performance.now()
  private _bytesWritten = 0
  private closed = false
  private aborted = false

  constructor(
    backend: 'picker' | 'opfs-writable',
    fileHandle: FileSystemFileHandle,
    writable: FileSystemWritableFileStream,
    tempFileName: string | null,
  ) {
    this.backend = backend
    this.fileHandle = fileHandle
    this.writable = writable
    this.tempFileName = tempFileName
  }

  get bytesWritten(): number {
    return this._bytesWritten
  }

  private flushBuffered(): Promise<number> {
    if (this.pendingBytes === 0 || this.aborted || this.closed) {
      return this.writeChain.then(() => this._bytesWritten)
    }

    const chunksToWrite = this.pendingChunks
    const totalBytes = this.pendingBytes
    this.pendingChunks = []
    this.pendingBytes = 0
    this.lastFlushAt = performance.now()

    let payload: Uint8Array<ArrayBuffer>
    if (chunksToWrite.length === 1 && chunksToWrite[0]) {
      const single = chunksToWrite[0]
      payload = new Uint8Array(new ArrayBuffer(single.byteLength))
      payload.set(single)
    } else {
      payload = new Uint8Array(new ArrayBuffer(totalBytes))
      let offset = 0
      for (const part of chunksToWrite) {
        payload.set(part, offset)
        offset += part.byteLength
      }
    }

    const next = this.writeChain.then(async () => {
      if (this.aborted || this.closed || !this.writable) {
        return
      }
      await this.writable.write(payload)
      this._bytesWritten += payload.byteLength
    })

    this.writeChain = next.catch(() => {
      // Errors propagate to caller of enqueueWrite / finalize
    })

    return next.then(() => this._bytesWritten)
  }

  enqueueWrite(chunk: Uint8Array): Promise<number> {
    if (this.aborted || this.closed) {
      return Promise.resolve(this._bytesWritten)
    }

    const copy = new Uint8Array(chunk.byteLength)
    copy.set(chunk)
    this.pendingChunks.push(copy)
    this.pendingBytes += copy.byteLength

    const now = performance.now()
    const shouldFlush =
      this.pendingBytes >= WRITE_COALESCE_TARGET_BYTES ||
      (this.pendingBytes >= WRITE_COALESCE_MIN_TIME_FLUSH_BYTES &&
        now - this.lastFlushAt >= WRITE_COALESCE_TIME_MS)

    if (shouldFlush) {
      return this.flushBuffered()
    }

    return Promise.resolve(this._bytesWritten)
  }

  async finalize(): Promise<void> {
    await this.flushBuffered()
    await this.writeChain
    if (this.closed || this.aborted) {
      return
    }
    this.closed = true
    if (this.writable) {
      await this.writable.close()
      this.writable = null
    }
  }

  async abort(): Promise<void> {
    this.aborted = true
    this.pendingChunks = []
    this.pendingBytes = 0
    await this.writeChain.catch(() => undefined)
    if (this.writable) {
      try {
        await this.writable.abort()
      } catch {
        try {
          await this.writable.close()
        } catch {
          // ignore
        }
      }
      this.writable = null
    }

    if (this.backend === 'opfs-writable' && this.tempFileName) {
      try {
        const root = await navigator.storage.getDirectory()
        await root.removeEntry(this.tempFileName)
      } catch {
        // ignore
      }
      releaseOpfsFileLock(this.tempFileName)
    }
  }

  async getDownloadFile(): Promise<File | null> {
    if (this.backend === 'picker') {
      // Already streamed directly to the user's chosen destination on disk
      return null
    }
    return this.fileHandle.getFile()
  }
}

interface WorkerResponseMsg {
  id: number
  ok: boolean
  bytesWritten?: number
  error?: string
}

class OpfsWorkerFileWriter implements FileStreamWriter {
  readonly backend: StorageBackend = 'opfs-worker'
  readonly tempFileName: string
  private readonly fileHandle: FileSystemFileHandle
  private worker: Worker | null
  private nextReqId = 1
  private pending = new Map<
    number,
    { resolve: (bytes: number) => void; reject: (err: Error) => void }
  >()
  private writeChain: Promise<void> = Promise.resolve()
  private _bytesWritten = 0
  private closed = false
  private aborted = false

  constructor(
    fileHandle: FileSystemFileHandle,
    tempFileName: string,
    worker: Worker,
  ) {
    this.fileHandle = fileHandle
    this.tempFileName = tempFileName
    this.worker = worker
    worker.onmessage = (event: MessageEvent<WorkerResponseMsg>) => {
      const msg = event.data
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.ok) {
        entry.resolve(msg.bytesWritten ?? this._bytesWritten)
      } else {
        entry.reject(new Error(msg.error ?? 'OPFS worker write failed'))
      }
    }
    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'OPFS worker error')
      for (const entry of this.pending.values()) {
        entry.reject(err)
      }
      this.pending.clear()
    }
  }

  get bytesWritten(): number {
    return this._bytesWritten
  }

  private sendToWorker(
    message: Record<string, unknown>,
    transfer?: Transferable[],
  ): Promise<number> {
    if (!this.worker) {
      return Promise.reject(new Error('OPFS worker already terminated'))
    }
    const id = this.nextReqId++
    return new Promise<number>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      if (transfer && transfer.length > 0) {
        this.worker?.postMessage({ ...message, id }, transfer)
      } else {
        this.worker?.postMessage({ ...message, id })
      }
    })
  }

  async open(): Promise<void> {
    await this.sendToWorker({ type: 'open', fileName: this.tempFileName })
  }

  enqueueWrite(chunk: Uint8Array): Promise<number> {
    const bufferCopy = chunk.slice().buffer
    const next = this.writeChain.then(async () => {
      if (this.aborted || this.closed) {
        return
      }
      this._bytesWritten = await this.sendToWorker(
        { type: 'write', chunk: bufferCopy },
        [bufferCopy],
      )
    })
    this.writeChain = next.catch(() => undefined)
    return next.then(() => this._bytesWritten)
  }

  async finalize(): Promise<void> {
    await this.writeChain
    if (this.closed || this.aborted) return
    this.closed = true
    await this.sendToWorker({ type: 'close' })
    this.worker?.terminate()
    this.worker = null
  }

  async abort(): Promise<void> {
    this.aborted = true
    await this.writeChain.catch(() => undefined)
    if (this.worker) {
      try {
        await this.sendToWorker({ type: 'abort' })
      } catch {
        // ignore
      }
      this.worker.terminate()
      this.worker = null
    }
    releaseOpfsFileLock(this.tempFileName)
  }

  async getDownloadFile(): Promise<File | null> {
    return this.fileHandle.getFile()
  }
}

class MemoryBlobFileWriter implements FileStreamWriter {
  readonly backend: StorageBackend = 'memory'
  readonly tempFileName: null = null
  private readonly fileName: string
  private readonly mimeType: string
  private chunks: Uint8Array<ArrayBuffer>[] = []
  private _bytesWritten = 0
  private aborted = false

  constructor(fileName: string, mimeType: string) {
    this.fileName = fileName
    this.mimeType = mimeType
  }

  get bytesWritten(): number {
    return this._bytesWritten
  }

  enqueueWrite(chunk: Uint8Array): Promise<number> {
    if (this.aborted) {
      return Promise.resolve(this._bytesWritten)
    }
    const copy = new Uint8Array(new ArrayBuffer(chunk.byteLength))
    copy.set(chunk)
    this.chunks.push(copy)
    this._bytesWritten += copy.byteLength
    return Promise.resolve(this._bytesWritten)
  }

  async finalize(): Promise<void> {
    // Nothing to flush
  }

  async abort(): Promise<void> {
    this.aborted = true
    this.chunks = []
    this._bytesWritten = 0
  }

  async getDownloadFile(): Promise<File | null> {
    if (this.aborted) return null
    return new File(this.chunks, this.fileName, {
      type: this.mimeType || 'application/octet-stream',
    })
  }
}

export interface CreateWriterOptions {
  transferId: string
  fileName: string
  mimeType: string
  pickerHandle?: FileSystemFileHandle | null
}

/**
 * Creates the optimal FileStreamWriter:
 * 1. Direct disk streaming via showSaveFilePicker handle (if provided)
 * 2. OPFS via FileSystemFileHandle.createWritable()
 * 3. OPFS via Dedicated Worker + createSyncAccessHandle() (Safari/Firefox fallback)
 * 4. In-memory Blob fallback (only if OPFS is unavailable)
 */
export async function createFileStreamWriter(
  options: CreateWriterOptions,
): Promise<FileStreamWriter> {
  if (options.pickerHandle) {
    const writable = await options.pickerHandle.createWritable()
    return new WritableStreamFileWriter(
      'picker',
      options.pickerHandle,
      writable,
      null,
    )
  }

  if (supportsOpfs()) {
    const safeId = options.transferId.replace(/[^a-zA-Z0-9_-]/g, '')
    const tempFileName = `${OPFS_TEMP_PREFIX}${safeId}_${Date.now()}.bin`
    try {
      const root = await navigator.storage.getDirectory()
      await acquireOpfsFileLock(tempFileName)
      const fileHandle = await root.getFileHandle(tempFileName, { create: true })

      if (supportsCreateWritable(fileHandle)) {
        const writable = await fileHandle.createWritable()
        return new WritableStreamFileWriter(
          'opfs-writable',
          fileHandle,
          writable,
          tempFileName,
        )
      }

      // Fallback for Safari / Firefox where createWritable() is absent on main thread
      if (typeof Worker !== 'undefined') {
        const worker = new Worker(
          new URL('./opfsSyncWorker.ts', import.meta.url),
          { type: 'module' },
        )
        const writer = new OpfsWorkerFileWriter(fileHandle, tempFileName, worker)
        await writer.open()
        return writer
      }

      releaseOpfsFileLock(tempFileName)
    } catch {
      releaseOpfsFileLock(tempFileName)
      // Fall through to memory fallback if OPFS fails (e.g., private browsing quota)
    }
  }

  return new MemoryBlobFileWriter(options.fileName, options.mimeType)
}
