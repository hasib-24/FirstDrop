export const PROTOCOL_VERSION = 1
export const CHUNK_MAGIC = 0xfd
export const CHUNK_TYPE_DATA = 0x01
export const CHUNK_HEADER_SIZE = 8

export const MIN_CHUNK_SIZE = 16 * 1024 - CHUNK_HEADER_SIZE
export const SAFE_DEFAULT_CHUNK_SIZE = 64 * 1024
export const HIGH_THROUGHPUT_CHUNK_SIZE = 128 * 1024

export const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024 // 4 MB
export const BUFFERED_AMOUNT_LOW_THRESHOLD = 1 * 1024 * 1024 // 1 MB
export const MAX_UNACKED_BYTES = 32 * 1024 * 1024 // 32 MB
export const ACK_INTERVAL_BYTES = 1 * 1024 * 1024 // 1 MB

export interface HelloMessage {
  type: 'hello'
  protocolVersion: number
  maxMessageSize: number
}

export interface MetaMessage {
  type: 'meta'
  transferId: string
  streamId: number
  name: string
  size: number
  mimeType: string
}

export interface AcceptMessage {
  type: 'accept'
  transferId: string
  streamId: number
}

export interface DeclineMessage {
  type: 'decline'
  transferId: string
  streamId: number
  reason?: string
}

export interface AckMessage {
  type: 'ack'
  transferId: string
  streamId: number
  bytesWritten: number
}

export interface EofMessage {
  type: 'eof'
  transferId: string
  streamId: number
  totalBytes: number
}

export interface CancelMessage {
  type: 'cancel'
  transferId: string
  streamId: number
  reason?: string
}

export interface ClipboardMessage {
  type: 'clipboard'
  id: string
  text: string
  timestamp: number
}

export type ControlMessage =
  | HelloMessage
  | MetaMessage
  | AcceptMessage
  | DeclineMessage
  | AckMessage
  | EofMessage
  | CancelMessage
  | ClipboardMessage

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function encodeChunkFrame(streamId: number, payload: Uint8Array): ArrayBuffer {
  const frame = new ArrayBuffer(CHUNK_HEADER_SIZE + payload.byteLength)
  const view = new DataView(frame)
  view.setUint8(0, CHUNK_MAGIC)
  view.setUint8(1, CHUNK_TYPE_DATA)
  view.setUint16(2, 0, true)
  view.setUint32(4, streamId >>> 0, true)
  new Uint8Array(frame, CHUNK_HEADER_SIZE).set(payload)
  return frame
}

export interface DecodedChunkFrame {
  streamId: number
  payload: Uint8Array
}

export function decodeChunkFrame(buffer: ArrayBuffer): DecodedChunkFrame | null {
  if (buffer.byteLength < CHUNK_HEADER_SIZE) {
    return null
  }
  const view = new DataView(buffer)
  if (view.getUint8(0) !== CHUNK_MAGIC || view.getUint8(1) !== CHUNK_TYPE_DATA) {
    return null
  }
  const streamId = view.getUint32(4, true)
  const payload = new Uint8Array(buffer, CHUNK_HEADER_SIZE)
  return { streamId, payload }
}

export function serializeControlMessage(msg: ControlMessage): string {
  return JSON.stringify(msg)
}

export function parseControlMessage(raw: string): ControlMessage | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed) || typeof parsed['type'] !== 'string') {
    return null
  }

  switch (parsed['type']) {
    case 'hello': {
      if (
        typeof parsed['protocolVersion'] === 'number' &&
        typeof parsed['maxMessageSize'] === 'number'
      ) {
        return {
          type: 'hello',
          protocolVersion: parsed['protocolVersion'],
          maxMessageSize: parsed['maxMessageSize'],
        }
      }
      return null
    }
    case 'meta': {
      if (
        typeof parsed['transferId'] === 'string' &&
        typeof parsed['streamId'] === 'number' &&
        typeof parsed['name'] === 'string' &&
        typeof parsed['size'] === 'number' &&
        typeof parsed['mimeType'] === 'string'
      ) {
        return {
          type: 'meta',
          transferId: parsed['transferId'],
          streamId: parsed['streamId'],
          name: parsed['name'],
          size: parsed['size'],
          mimeType: parsed['mimeType'],
        }
      }
      return null
    }
    case 'accept': {
      if (
        typeof parsed['transferId'] === 'string' &&
        typeof parsed['streamId'] === 'number'
      ) {
        return {
          type: 'accept',
          transferId: parsed['transferId'],
          streamId: parsed['streamId'],
        }
      }
      return null
    }
    case 'decline': {
      if (
        typeof parsed['transferId'] === 'string' &&
        typeof parsed['streamId'] === 'number'
      ) {
        return {
          type: 'decline',
          transferId: parsed['transferId'],
          streamId: parsed['streamId'],
          reason: typeof parsed['reason'] === 'string' ? parsed['reason'] : undefined,
        }
      }
      return null
    }
    case 'ack': {
      if (
        typeof parsed['transferId'] === 'string' &&
        typeof parsed['streamId'] === 'number' &&
        typeof parsed['bytesWritten'] === 'number'
      ) {
        return {
          type: 'ack',
          transferId: parsed['transferId'],
          streamId: parsed['streamId'],
          bytesWritten: parsed['bytesWritten'],
        }
      }
      return null
    }
    case 'eof': {
      if (
        typeof parsed['transferId'] === 'string' &&
        typeof parsed['streamId'] === 'number' &&
        typeof parsed['totalBytes'] === 'number'
      ) {
        return {
          type: 'eof',
          transferId: parsed['transferId'],
          streamId: parsed['streamId'],
          totalBytes: parsed['totalBytes'],
        }
      }
      return null
    }
    case 'cancel': {
      if (
        typeof parsed['transferId'] === 'string' &&
        typeof parsed['streamId'] === 'number'
      ) {
        return {
          type: 'cancel',
          transferId: parsed['transferId'],
          streamId: parsed['streamId'],
          reason: typeof parsed['reason'] === 'string' ? parsed['reason'] : undefined,
        }
      }
      return null
    }
    case 'clipboard': {
      if (
        typeof parsed['id'] === 'string' &&
        typeof parsed['text'] === 'string' &&
        typeof parsed['timestamp'] === 'number'
      ) {
        return {
          type: 'clipboard',
          id: parsed['id'],
          text: parsed['text'],
          timestamp: parsed['timestamp'],
        }
      }
      return null
    }
    default:
      return null
  }
}

/**
 * Dynamically negotiates safe SCTP payload chunk size.
 * Caps at 64 KB by default for cross-browser Chrome/Firefox stability,
 * and steps up to 128 KB only when both peers advertise maxMessageSize >= 128 KB + header.
 */
export function negotiateChunkSize(
  localMaxMessageSize: number | undefined,
  remoteMaxMessageSize: number | undefined,
): number {
  const validLocal =
    typeof localMaxMessageSize === 'number' &&
    Number.isFinite(localMaxMessageSize) &&
    localMaxMessageSize > CHUNK_HEADER_SIZE
      ? localMaxMessageSize
      : SAFE_DEFAULT_CHUNK_SIZE + CHUNK_HEADER_SIZE

  const validRemote =
    typeof remoteMaxMessageSize === 'number' &&
    Number.isFinite(remoteMaxMessageSize) &&
    remoteMaxMessageSize > CHUNK_HEADER_SIZE
      ? remoteMaxMessageSize
      : SAFE_DEFAULT_CHUNK_SIZE + CHUNK_HEADER_SIZE

  const minSctpMax = Math.min(validLocal, validRemote)
  const maxPayload = minSctpMax - CHUNK_HEADER_SIZE

  if (
    typeof localMaxMessageSize === 'number' &&
    typeof remoteMaxMessageSize === 'number' &&
    maxPayload >= HIGH_THROUGHPUT_CHUNK_SIZE
  ) {
    return HIGH_THROUGHPUT_CHUNK_SIZE
  }

  if (maxPayload >= SAFE_DEFAULT_CHUNK_SIZE) {
    return SAFE_DEFAULT_CHUNK_SIZE
  }

  return Math.max(MIN_CHUNK_SIZE, Math.floor(maxPayload / 1024) * 1024)
}
