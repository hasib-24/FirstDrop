import {
  createFileStreamWriter,
  promptSaveFileHandle,
  type FileStreamWriter,
  type StorageBackend,
} from './opfs'
import {
  ACK_INTERVAL_BYTES,
  BUFFERED_AMOUNT_LOW_THRESHOLD,
  MAX_BUFFERED_AMOUNT,
  MAX_UNACKED_BYTES,
  PROTOCOL_VERSION,
  SAFE_DEFAULT_CHUNK_SIZE,
  decodeChunkFrame,
  encodeChunkFrame,
  negotiateChunkSize,
  parseControlMessage,
  serializeControlMessage,
  type ControlMessage,
} from './protocol'

export type TransferDirection = 'send' | 'receive'

export type TransferStatus =
  | 'awaiting_acceptance'
  | 'queued'
  | 'transferring'
  | 'completed'
  | 'declined'
  | 'cancelled'
  | 'error'

export interface TransferItemSnapshot {
  id: string
  streamId: number
  direction: TransferDirection
  name: string
  size: number
  mimeType: string
  status: TransferStatus
  bytesTransferred: number
  speedBps: number
  etaSeconds: number | null
  storageBackend: StorageBackend | null
  errorMessage: string | null
  canSaveToDisk: boolean
  startedAt: number | null
  completedAt: number | null
}

export interface ClipboardItem {
  id: string
  text: string
  direction: 'sent' | 'received'
  timestamp: number
}

export interface EngineSnapshot {
  transfers: TransferItemSnapshot[]
  clipboardItems: ClipboardItem[]
  negotiatedChunkSize: number
  hasActiveTransfer: boolean
}

interface SpeedSample {
  t: number
  bytes: number
}

class RollingSpeedMeter {
  private readonly windowMs = 1000
  private samples: SpeedSample[] = []

  reset(): void {
    this.samples = []
  }

  record(bytes: number, now = performance.now()): void {
    this.samples.push({ t: now, bytes })
    const cutoff = now - this.windowMs
    while (this.samples.length > 2 && (this.samples[1]?.t ?? now) < cutoff) {
      this.samples.shift()
    }
  }

  getSpeedBps(now = performance.now()): number {
    if (this.samples.length < 2) {
      return 0
    }
    const cutoff = now - this.windowMs
    while (this.samples.length > 2 && (this.samples[1]?.t ?? now) < cutoff) {
      this.samples.shift()
    }
    const first = this.samples[0]
    const last = this.samples[this.samples.length - 1]
    if (!first || !last) return 0
    const dtSeconds = (last.t - first.t) / 1000
    if (dtSeconds <= 0.02) return 0
    const dBytes = last.bytes - first.bytes
    return dBytes > 0 ? dBytes / dtSeconds : 0
  }
}

interface InternalTransfer {
  id: string
  streamId: number
  direction: TransferDirection
  name: string
  size: number
  mimeType: string
  status: TransferStatus
  bytesTransferred: number
  bytesSent: number
  bytesAcked: number
  lastAckSentBytes: number
  lastAckSentAt: number
  speedMeter: RollingSpeedMeter
  storageBackend: StorageBackend | null
  errorMessage: string | null
  startedAt: number | null
  completedAt: number | null
  cancelled: boolean
  // Outbound only
  file: File | null
  wakeAckWaiter: (() => void) | null
  wakeBufferWaiter: (() => void) | null
  // Inbound only
  writer: FileStreamWriter | null
}

const READ_BLOCK_SIZE = 2 * 1024 * 1024 // 2 MB File slice read batch
const UI_THROTTLE_MS = 120
const BACKPRESSURE_FALLBACK_POLL_MS = 40

export class TransferEngine {
  private dc: RTCDataChannel | null = null
  private pc: RTCPeerConnection | null = null
  private localMaxMessageSize: number | undefined = undefined
  private remoteMaxMessageSize: number | undefined = undefined
  private chunkSize: number = SAFE_DEFAULT_CHUNK_SIZE

  private nextStreamId = 1
  private transfers = new Map<string, InternalTransfer>()
  private inboundByStreamId = new Map<number, InternalTransfer>()
  private outboundByStreamId = new Map<number, InternalTransfer>()
  private outboundSendQueue: string[] = []
  private isPumpingOutbound = false

  private clipboardItems: ClipboardItem[] = []

  private readonly onSnapshot: (snapshot: EngineSnapshot) => void
  private throttleTimer: ReturnType<typeof setTimeout> | null = null
  private lastEmitAt = 0

  constructor(onSnapshot: (snapshot: EngineSnapshot) => void) {
    this.onSnapshot = onSnapshot
  }

  attachChannel(dc: RTCDataChannel, pc: RTCPeerConnection): void {
    this.detachChannel(false)
    this.dc = dc
    this.pc = pc
    dc.binaryType = 'arraybuffer'
    dc.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW_THRESHOLD

    this.localMaxMessageSize = pc.sctp?.maxMessageSize
    this.remoteMaxMessageSize = undefined
    this.chunkSize = negotiateChunkSize(this.localMaxMessageSize, undefined)

    dc.addEventListener('message', this.handleChannelMessage)

    this.sendControl({
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      maxMessageSize: this.localMaxMessageSize ?? SAFE_DEFAULT_CHUNK_SIZE + 8,
    })

    this.emitImmediate()
  }

  detachChannel(markActiveFailed: boolean): void {
    if (this.dc) {
      this.dc.removeEventListener('message', this.handleChannelMessage)
      this.dc = null
    }
    this.pc = null

    if (markActiveFailed) {
      for (const item of this.transfers.values()) {
        if (
          item.status === 'transferring' ||
          item.status === 'queued' ||
          item.status === 'awaiting_acceptance'
        ) {
          item.cancelled = true
          item.status = 'error'
          item.errorMessage = 'Peer disconnected mid-transfer.'
          item.wakeAckWaiter?.()
          item.wakeBufferWaiter?.()
          if (item.writer) {
            void item.writer.abort()
            item.writer = null
          }
        }
      }
      this.outboundSendQueue = []
      this.emitImmediate()
    }
  }

  enqueueFiles(files: File[]): void {
    if (!this.dc || this.dc.readyState !== 'open') {
      return
    }
    for (const file of files) {
      const id =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `tx_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      const streamId = this.nextStreamId++
      const item: InternalTransfer = {
        id,
        streamId,
        direction: 'send',
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        status: 'awaiting_acceptance',
        bytesTransferred: 0,
        bytesSent: 0,
        bytesAcked: 0,
        lastAckSentBytes: 0,
        lastAckSentAt: 0,
        speedMeter: new RollingSpeedMeter(),
        storageBackend: null,
        errorMessage: null,
        startedAt: null,
        completedAt: null,
        cancelled: false,
        file,
        wakeAckWaiter: null,
        wakeBufferWaiter: null,
        writer: null,
      }
      this.transfers.set(id, item)
      this.outboundByStreamId.set(streamId, item)

      this.sendControl({
        type: 'meta',
        transferId: id,
        streamId,
        name: item.name,
        size: item.size,
        mimeType: item.mimeType,
      })
    }
    this.emitImmediate()
  }

  /**
   * Receiver explicitly accepts an incoming file before any data is sent.
   * When `useSavePicker` is true and supported, streams directly to the user's chosen file
   * (skipping OPFS to avoid needing 2x free disk space).
   */
  async acceptIncomingTransfer(
    transferId: string,
    options?: { useSavePicker?: boolean },
  ): Promise<void> {
    const item = this.transfers.get(transferId)
    if (!item || item.direction !== 'receive' || item.status !== 'awaiting_acceptance') {
      return
    }

    let pickerHandle: FileSystemFileHandle | null = null
    if (options?.useSavePicker) {
      try {
        pickerHandle = await promptSaveFileHandle(item.name)
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          // User closed the save picker dialog — keep transfer awaiting acceptance
          return
        }
        // Fallback smoothly to OPFS if picker isn't permitted
        pickerHandle = null
      }
    }

    try {
      const writer = await createFileStreamWriter({
        transferId: item.id,
        fileName: item.name,
        mimeType: item.mimeType,
        pickerHandle,
      })
      item.writer = writer
      item.storageBackend = writer.backend
      item.status = 'transferring'
      item.startedAt = Date.now()
      item.speedMeter.reset()
      item.speedMeter.record(0)

      this.sendControl({
        type: 'accept',
        transferId: item.id,
        streamId: item.streamId,
      })
      this.emitImmediate()
    } catch (err: unknown) {
      item.status = 'error'
      item.errorMessage =
        err instanceof Error ? err.message : 'Unable to prepare local file writer.'
      this.sendControl({
        type: 'decline',
        transferId: item.id,
        streamId: item.streamId,
        reason: item.errorMessage,
      })
      this.emitImmediate()
    }
  }

  declineIncomingTransfer(transferId: string): void {
    const item = this.transfers.get(transferId)
    if (!item || item.direction !== 'receive' || item.status !== 'awaiting_acceptance') {
      return
    }
    item.status = 'declined'
    this.sendControl({
      type: 'decline',
      transferId: item.id,
      streamId: item.streamId,
      reason: 'Declined by receiver',
    })
    this.emitImmediate()
  }

  async cancelTransfer(transferId: string): Promise<void> {
    const item = this.transfers.get(transferId)
    if (!item) return
    if (
      item.status === 'completed' ||
      item.status === 'cancelled' ||
      item.status === 'declined'
    ) {
      return
    }

    item.cancelled = true
    item.status = 'cancelled'
    item.wakeAckWaiter?.()
    item.wakeBufferWaiter?.()

    this.outboundSendQueue = this.outboundSendQueue.filter((id) => id !== transferId)

    if (item.writer) {
      const writer = item.writer
      item.writer = null
      await writer.abort()
    }

    this.sendControl({
      type: 'cancel',
      transferId: item.id,
      streamId: item.streamId,
      reason: 'Cancelled by user',
    })
    this.emitImmediate()
  }

  /**
   * Triggers browser download from fileHandle.getFile() (or memory Blob).
   * Intentionally NEVER deletes the underlying OPFS file — cleanup happens
   * only on the next page load so the browser never reads a deleted file.
   */
  async saveCompletedTransfer(transferId: string): Promise<boolean> {
    const item = this.transfers.get(transferId)
    if (
      !item ||
      item.direction !== 'receive' ||
      item.status !== 'completed' ||
      !item.writer
    ) {
      return false
    }

    const file = await item.writer.getDownloadFile()
    if (!file) {
      return false
    }

    const objectUrl = URL.createObjectURL(file)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = item.name
    anchor.rel = 'noopener'
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)

    // Keep the Object URL alive long enough for mobile/desktop download managers to start reading
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl)
    }, 60_000)

    return true
  }

  /**
   * Exposes the completed File object for inspection or programmatic verification.
   */
  async getCompletedFile(transferId: string): Promise<File | null> {
    const item = this.transfers.get(transferId)
    if (!item || !item.writer || item.status !== 'completed') {
      return null
    }
    return item.writer.getDownloadFile()
  }

  sendClipboardText(rawText: string): boolean {
    const text = rawText.trim()
    if (!text || !this.dc || this.dc.readyState !== 'open') {
      return false
    }
    const id =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const timestamp = Date.now()
    this.sendControl({
      type: 'clipboard',
      id,
      text,
      timestamp,
    })
    const nextItem: ClipboardItem = { id, text, direction: 'sent', timestamp }
    this.clipboardItems = [nextItem, ...this.clipboardItems].slice(0, 30)
    this.emitImmediate()
    return true
  }

  clearFinishedTransfers(): void {
    for (const [id, item] of this.transfers.entries()) {
      if (
        item.status === 'completed' ||
        item.status === 'cancelled' ||
        item.status === 'declined' ||
        item.status === 'error'
      ) {
        this.transfers.delete(id)
        if (item.direction === 'send') {
          this.outboundByStreamId.delete(item.streamId)
        } else {
          this.inboundByStreamId.delete(item.streamId)
        }
      }
    }
    this.emitImmediate()
  }

  destroy(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer)
      this.throttleTimer = null
    }
    this.detachChannel(true)
  }

  private sendControl(msg: ControlMessage): void {
    if (!this.dc || this.dc.readyState !== 'open') {
      return
    }
    try {
      this.dc.send(serializeControlMessage(msg))
    } catch {
      // DataChannel may be closing
    }
  }

  private handleChannelMessage = (event: MessageEvent<unknown>): void => {
    const data = event.data
    if (typeof data === 'string') {
      const msg = parseControlMessage(data)
      if (msg) {
        this.handleControlMessage(msg)
      }
      return
    }

    if (data instanceof ArrayBuffer) {
      this.handleBinaryChunk(data)
    } else if (data instanceof Blob) {
      void data.arrayBuffer().then((buf) => this.handleBinaryChunk(buf))
    }
  }

  private handleControlMessage(msg: ControlMessage): void {
    switch (msg.type) {
      case 'hello': {
        this.remoteMaxMessageSize = msg.maxMessageSize
        this.localMaxMessageSize = this.pc?.sctp?.maxMessageSize ?? this.localMaxMessageSize
        this.chunkSize = negotiateChunkSize(
          this.localMaxMessageSize,
          this.remoteMaxMessageSize,
        )
        this.emitImmediate()
        break
      }
      case 'meta': {
        if (this.transfers.has(msg.transferId)) {
          return
        }
        const item: InternalTransfer = {
          id: msg.transferId,
          streamId: msg.streamId,
          direction: 'receive',
          name: msg.name,
          size: msg.size,
          mimeType: msg.mimeType,
          status: 'awaiting_acceptance',
          bytesTransferred: 0,
          bytesSent: 0,
          bytesAcked: 0,
          lastAckSentBytes: 0,
          lastAckSentAt: 0,
          speedMeter: new RollingSpeedMeter(),
          storageBackend: null,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          cancelled: false,
          file: null,
          wakeAckWaiter: null,
          wakeBufferWaiter: null,
          writer: null,
        }
        this.transfers.set(item.id, item)
        this.inboundByStreamId.set(item.streamId, item)
        this.emitImmediate()
        break
      }
      case 'accept': {
        const item = this.transfers.get(msg.transferId)
        if (!item || item.direction !== 'send' || item.status !== 'awaiting_acceptance') {
          return
        }
        item.status = 'queued'
        this.outboundSendQueue.push(item.id)
        this.emitImmediate()
        void this.pumpOutboundQueue()
        break
      }
      case 'decline': {
        const item = this.transfers.get(msg.transferId)
        if (!item || item.direction !== 'send') return
        item.status = 'declined'
        item.errorMessage = msg.reason ?? 'Declined by receiver'
        this.emitImmediate()
        break
      }
      case 'ack': {
        const item = this.transfers.get(msg.transferId)
        if (!item || item.direction !== 'send') return
        if (msg.bytesWritten > item.bytesAcked) {
          item.bytesAcked = msg.bytesWritten
          item.bytesTransferred = Math.min(item.size, msg.bytesWritten)
          item.speedMeter.record(item.bytesTransferred)
        }
        if (item.wakeAckWaiter) {
          const wake = item.wakeAckWaiter
          item.wakeAckWaiter = null
          wake()
        }
        this.scheduleThrottledEmit()
        break
      }
      case 'eof': {
        const item = this.transfers.get(msg.transferId)
        if (!item || item.direction !== 'receive' || item.cancelled) return
        void this.finalizeInboundTransfer(item, msg.totalBytes)
        break
      }
      case 'cancel': {
        const item = this.transfers.get(msg.transferId)
        if (!item) return
        item.cancelled = true
        item.status = 'cancelled'
        item.errorMessage = msg.reason ?? 'Cancelled by peer'
        item.wakeAckWaiter?.()
        item.wakeBufferWaiter?.()
        this.outboundSendQueue = this.outboundSendQueue.filter((id) => id !== item.id)
        if (item.writer) {
          const writer = item.writer
          item.writer = null
          void writer.abort()
        }
        this.emitImmediate()
        break
      }
      case 'clipboard': {
        const receivedItem: ClipboardItem = {
          id: msg.id,
          text: msg.text,
          direction: 'received',
          timestamp: msg.timestamp,
        }
        this.clipboardItems = [receivedItem, ...this.clipboardItems].slice(0, 30)
        this.emitImmediate()
        break
      }
    }
  }

  private handleBinaryChunk(buffer: ArrayBuffer): void {
    const decoded = decodeChunkFrame(buffer)
    if (!decoded) return
    const item = this.inboundByStreamId.get(decoded.streamId)
    if (!item || item.cancelled || item.status !== 'transferring' || !item.writer) {
      return
    }

    const writer = item.writer
    void writer
      .enqueueWrite(decoded.payload)
      .then((writtenBytes) => {
        if (item.cancelled || item.status !== 'transferring') {
          return
        }
        item.bytesTransferred = writtenBytes
        item.speedMeter.record(writtenBytes)

        const now = performance.now()
        const unackedDelta = writtenBytes - item.lastAckSentBytes
        if (
          unackedDelta >= ACK_INTERVAL_BYTES ||
          (unackedDelta > 0 && now - item.lastAckSentAt >= 200)
        ) {
          item.lastAckSentBytes = writtenBytes
          item.lastAckSentAt = now
          this.sendControl({
            type: 'ack',
            transferId: item.id,
            streamId: item.streamId,
            bytesWritten: writtenBytes,
          })
        }
        this.scheduleThrottledEmit()
      })
      .catch((err: unknown) => {
        if (item.cancelled) return
        item.cancelled = true
        item.status = 'error'
        item.errorMessage =
          err instanceof Error ? err.message : 'Disk write error while receiving file.'
        if (item.writer) {
          const w = item.writer
          item.writer = null
          void w.abort()
        }
        this.sendControl({
          type: 'cancel',
          transferId: item.id,
          streamId: item.streamId,
          reason: item.errorMessage,
        })
        this.emitImmediate()
      })
  }

  private async finalizeInboundTransfer(
    item: InternalTransfer,
    expectedBytes: number,
  ): Promise<void> {
    if (!item.writer) return
    try {
      await item.writer.finalize()
      if (item.cancelled) return

      const finalBytes = item.writer.bytesWritten
      item.bytesTransferred = finalBytes
      item.lastAckSentBytes = finalBytes
      this.sendControl({
        type: 'ack',
        transferId: item.id,
        streamId: item.streamId,
        bytesWritten: finalBytes,
      })

      if (finalBytes !== expectedBytes) {
        item.status = 'error'
        item.errorMessage = `Byte count mismatch (received ${finalBytes} of ${expectedBytes} bytes).`
      } else {
        item.status = 'completed'
        item.completedAt = Date.now()
      }
      this.emitImmediate()
    } catch (err: unknown) {
      if (item.cancelled) return
      item.status = 'error'
      item.errorMessage =
        err instanceof Error ? err.message : 'Failed to finalize received file.'
      if (item.writer) {
        const w = item.writer
        item.writer = null
        void w.abort()
      }
      this.emitImmediate()
    }
  }

  private async pumpOutboundQueue(): Promise<void> {
    if (this.isPumpingOutbound) return
    this.isPumpingOutbound = true

    try {
      while (this.outboundSendQueue.length > 0) {
        const nextId = this.outboundSendQueue.shift()
        if (!nextId) continue
        const item = this.transfers.get(nextId)
        if (!item || item.cancelled || item.status !== 'queued' || !item.file) {
          continue
        }
        await this.sendSingleFile(item, item.file)
      }
    } finally {
      this.isPumpingOutbound = false
    }
  }

  private async sendSingleFile(item: InternalTransfer, file: File): Promise<void> {
    const dc = this.dc
    if (!dc || dc.readyState !== 'open') {
      item.status = 'error'
      item.errorMessage = 'DataChannel closed before transfer started.'
      this.emitImmediate()
      return
    }

    item.status = 'transferring'
    item.startedAt = Date.now()
    item.speedMeter.reset()
    item.speedMeter.record(0)
    this.emitImmediate()

    let offset = 0
    const totalSize = file.size

    try {
      while (offset < totalSize) {
        if (item.cancelled || !this.dc || this.dc.readyState !== 'open') {
          return
        }

        const blockEnd = Math.min(offset + READ_BLOCK_SIZE, totalSize)
        const blockBuffer = await file.slice(offset, blockEnd).arrayBuffer()
        const blockBytes = new Uint8Array(blockBuffer)

        let blockPos = 0
        while (blockPos < blockBytes.byteLength) {
          if (item.cancelled || !this.dc || this.dc.readyState !== 'open') {
            return
          }

          // 1. Receiver disk-write backpressure (keep at most 32 MB un-acked)
          while (
            !item.cancelled &&
            this.dc?.readyState === 'open' &&
            item.bytesSent - item.bytesAcked >= MAX_UNACKED_BYTES
          ) {
            await this.waitForAck(item)
          }

          if (item.cancelled || !this.dc || this.dc.readyState !== 'open') {
            return
          }

          // 2. Sender SCTP buffer backpressure (pause > 4 MB, resume on bufferedamountlow <= 1 MB)
          if (this.dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
            await this.waitForBufferDrain(this.dc, item)
          }

          if (item.cancelled || !this.dc || this.dc.readyState !== 'open') {
            return
          }

          const currentChunkSize = this.chunkSize
          const sliceEnd = Math.min(blockPos + currentChunkSize, blockBytes.byteLength)
          const payload = blockBytes.subarray(blockPos, sliceEnd)
          const frame = encodeChunkFrame(item.streamId, payload)

          this.dc.send(frame)
          blockPos = sliceEnd
          item.bytesSent += payload.byteLength
          // Report progress conservatively using acked bytes once acks flow,
          // or sent bytes smoothly for small files
          item.bytesTransferred =
            item.bytesAcked > 0
              ? Math.max(item.bytesAcked, Math.min(item.bytesSent, totalSize))
              : item.bytesSent
          item.speedMeter.record(item.bytesTransferred)
          this.scheduleThrottledEmit()
        }

        offset = blockEnd
      }

      if (item.cancelled || !this.dc || this.dc.readyState !== 'open') {
        return
      }

      // Send EOF control frame
      this.sendControl({
        type: 'eof',
        transferId: item.id,
        streamId: item.streamId,
        totalBytes: totalSize,
      })

      // Wait for receiver to confirm all bytes written to disk
      while (
        !item.cancelled &&
        this.dc?.readyState === 'open' &&
        item.bytesAcked < totalSize
      ) {
        await this.waitForAck(item)
      }

      if (item.cancelled) return
      if (!this.dc || this.dc.readyState !== 'open') {
        if (item.bytesAcked < totalSize) {
          item.status = 'error'
          item.errorMessage = 'Connection closed before receiver confirmed completion.'
          this.emitImmediate()
          return
        }
      }

      item.bytesTransferred = totalSize
      item.status = 'completed'
      item.completedAt = Date.now()
      this.emitImmediate()
    } catch (err: unknown) {
      if (item.cancelled) return
      item.status = 'error'
      item.errorMessage =
        err instanceof Error ? err.message : 'Unexpected error while sending file.'
      this.sendControl({
        type: 'cancel',
        transferId: item.id,
        streamId: item.streamId,
        reason: item.errorMessage,
      })
      this.emitImmediate()
    }
  }

  private waitForAck(item: InternalTransfer): Promise<void> {
    return new Promise<void>((resolve) => {
      const prev = item.wakeAckWaiter
      item.wakeAckWaiter = () => {
        prev?.()
        resolve()
      }
    })
  }

  private waitForBufferDrain(
    dc: RTCDataChannel,
    item: InternalTransfer,
  ): Promise<void> {
    if (dc.bufferedAmount <= BUFFERED_AMOUNT_LOW_THRESHOLD || item.cancelled) {
      return Promise.resolve()
    }

    return new Promise<void>((resolve) => {
      let settled = false

      const finish = (): void => {
        if (settled) return
        settled = true
        dc.removeEventListener('bufferedamountlow', onLow)
        dc.removeEventListener('close', onClose)
        clearInterval(fallbackTimer)
        if (item.wakeBufferWaiter === finish) {
          item.wakeBufferWaiter = null
        }
        resolve()
      }

      const onLow = (): void => {
        finish()
      }

      const onClose = (): void => {
        finish()
      }

      // Safe fallback timer in case a browser misses firing bufferedamountlow
      const fallbackTimer = setInterval(() => {
        if (
          item.cancelled ||
          dc.readyState !== 'open' ||
          dc.bufferedAmount <= BUFFERED_AMOUNT_LOW_THRESHOLD
        ) {
          finish()
        }
      }, BACKPRESSURE_FALLBACK_POLL_MS)

      item.wakeBufferWaiter = finish
      dc.addEventListener('bufferedamountlow', onLow)
      dc.addEventListener('close', onClose)
    })
  }

  private scheduleThrottledEmit(): void {
    const now = performance.now()
    const elapsed = now - this.lastEmitAt
    if (elapsed >= UI_THROTTLE_MS) {
      this.emitImmediate()
      return
    }
    if (this.throttleTimer === null) {
      this.throttleTimer = setTimeout(() => {
        this.throttleTimer = null
        this.emitImmediate()
      }, UI_THROTTLE_MS - elapsed)
    }
  }

  private emitImmediate(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer)
      this.throttleTimer = null
    }
    this.lastEmitAt = performance.now()
    this.onSnapshot(this.buildSnapshot())
  }

  private buildSnapshot(): EngineSnapshot {
    const now = performance.now()
    const transfers: TransferItemSnapshot[] = []
    let hasActiveTransfer = false

    for (const item of this.transfers.values()) {
      const isTransferring = item.status === 'transferring'
      if (isTransferring || item.status === 'queued') {
        hasActiveTransfer = true
      }

      const speedBps = isTransferring ? item.speedMeter.getSpeedBps(now) : 0
      const remaining = Math.max(0, item.size - item.bytesTransferred)
      const etaSeconds =
        isTransferring && speedBps > 0 ? remaining / speedBps : null

      transfers.push({
        id: item.id,
        streamId: item.streamId,
        direction: item.direction,
        name: item.name,
        size: item.size,
        mimeType: item.mimeType,
        status: item.status,
        bytesTransferred: item.bytesTransferred,
        speedBps,
        etaSeconds,
        storageBackend: item.storageBackend,
        errorMessage: item.errorMessage,
        canSaveToDisk:
          item.direction === 'receive' &&
          item.status === 'completed' &&
          item.storageBackend !== 'picker' &&
          item.writer !== null,
        startedAt: item.startedAt,
        completedAt: item.completedAt,
      })
    }

    // Show newest transfers first
    transfers.reverse()

    return {
      transfers,
      clipboardItems: this.clipboardItems,
      negotiatedChunkSize: this.chunkSize,
      hasActiveTransfer,
    }
  }
}
