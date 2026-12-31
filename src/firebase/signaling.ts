import {
  child,
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  type Database,
  type DatabaseReference,
  type Unsubscribe,
} from 'firebase/database'

export const ROOM_TTL_MS = 30 * 60 * 1000
export const ROOM_CODE_REGEX = /^[0-9]{6}$/

export type PeerRole = 'host' | 'guest'

export interface SignalingSdp {
  type: 'offer' | 'answer'
  sdp: string
  generation: number
}

export interface SignalingCandidate {
  candidate: string
  sdpMid?: string
  sdpMLineIndex?: number
  usernameFragment?: string
  generation: number
}

export interface RoomRecord {
  hostUid: string
  guestUid?: string
  createdAt: number
  offer?: SignalingSdp
  answer?: SignalingSdp
  hostCandidates?: Record<string, SignalingCandidate>
  guestCandidates?: Record<string, SignalingCandidate>
}

export type SignalingErrorCode =
  | 'INVALID_CODE'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_EXPIRED'
  | 'ROOM_FULL'
  | 'SELF_JOIN'
  | 'COLLISION_EXHAUSTED'
  | 'PERMISSION_DENIED'
  | 'NETWORK_ERROR'

export class SignalingError extends Error {
  readonly code: SignalingErrorCode

  constructor(code: SignalingErrorCode, message: string) {
    super(message)
    this.name = 'SignalingError'
    this.code = code
  }
}

export function generateRoomCode(): string {
  const bytes = new Uint32Array(1)
  crypto.getRandomValues(bytes)
  const num = (bytes[0] ?? 0) % 1_000_000
  return num.toString().padStart(6, '0')
}

export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_REGEX.test(code)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isPermissionDeniedError(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase()
    if (msg.includes('permission_denied') || msg.includes('permission denied')) {
      return true
    }
  }
  if (isRecord(err) && typeof err['code'] === 'string') {
    const code = err['code'].toLowerCase()
    if (code.includes('permission_denied') || code.includes('permission-denied')) {
      return true
    }
  }
  return false
}

function parseSdp(raw: unknown): SignalingSdp | null {
  if (!isRecord(raw)) return null
  const type = raw['type']
  const sdp = raw['sdp']
  const generation = raw['generation']
  if (
    (type === 'offer' || type === 'answer') &&
    typeof sdp === 'string' &&
    typeof generation === 'number'
  ) {
    return { type, sdp, generation }
  }
  return null
}

function parseCandidate(raw: unknown): SignalingCandidate | null {
  if (!isRecord(raw)) return null
  const candidate = raw['candidate']
  const generation = raw['generation']
  if (typeof candidate !== 'string' || typeof generation !== 'number') {
    return null
  }
  const parsed: SignalingCandidate = { candidate, generation }
  if (typeof raw['sdpMid'] === 'string') {
    parsed.sdpMid = raw['sdpMid']
  }
  if (typeof raw['sdpMLineIndex'] === 'number') {
    parsed.sdpMLineIndex = raw['sdpMLineIndex']
  }
  if (typeof raw['usernameFragment'] === 'string') {
    parsed.usernameFragment = raw['usernameFragment']
  }
  return parsed
}

export async function getEstimatedServerTime(db: Database): Promise<number> {
  return new Promise<number>((resolve) => {
    let settled = false
    let unsub: Unsubscribe | null = null

    const finish = (offsetMs: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (unsub) {
        unsub()
        unsub = null
      }
      resolve(Date.now() + offsetMs)
    }

    const timer = setTimeout(() => finish(0), 600)

    try {
      unsub = onValue(
        ref(db, '.info/serverTimeOffset'),
        (snap) => {
          const val: unknown = snap.val()
          finish(typeof val === 'number' ? val : 0)
        },
        () => finish(0),
      )
    } catch {
      finish(0)
    }
  })
}

export interface RoomSession {
  code: string
  role: PeerRole
  roomRef: DatabaseReference
}

export async function createRoom(
  db: Database,
  uid: string,
  options?: {
    maxAttempts?: number
    codeGenerator?: () => string
  },
): Promise<RoomSession> {
  const maxAttempts = options?.maxAttempts ?? 10
  const nextCode = options?.codeGenerator ?? generateRoomCode
  const serverNow = await getEstimatedServerTime(db)

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const code = nextCode()
    if (!isValidRoomCode(code)) {
      throw new SignalingError('INVALID_CODE', 'Generated room code must be 6 digits.')
    }

    const roomRef = ref(db, `rooms/${code}`)

    try {
      const txResult = await runTransaction(
        roomRef,
        (current: unknown) => {
          if (current !== null) {
            if (isRecord(current) && typeof current['createdAt'] === 'number') {
              const isExpired = current['createdAt'] + ROOM_TTL_MS < serverNow
              if (!isExpired) {
                return undefined
              }
            } else {
              return undefined
            }
          }
          return {
            hostUid: uid,
            createdAt: serverTimestamp(),
          }
        },
        { applyLocally: false },
      )

      if (txResult.committed) {
        await onDisconnect(roomRef).remove()
        return { code, role: 'host', roomRef }
      }
    } catch (err: unknown) {
      if (isPermissionDeniedError(err)) {
        continue
      }
      throw new SignalingError(
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Failed to create room.',
      )
    }
  }

  throw new SignalingError(
    'COLLISION_EXHAUSTED',
    'Could not allocate an unused room code. Please try again.',
  )
}

export async function joinRoom(
  db: Database,
  rawCode: string,
  uid: string,
): Promise<RoomSession> {
  const code = rawCode.trim()
  if (!isValidRoomCode(code)) {
    throw new SignalingError('INVALID_CODE', 'Please enter a valid 6-digit room code.')
  }

  const roomRef = ref(db, `rooms/${code}`)
  const serverNow = await getEstimatedServerTime(db)

  let rawRoom: unknown
  try {
    const snap = await get(roomRef)
    rawRoom = snap.val()
  } catch (err: unknown) {
    if (isPermissionDeniedError(err)) {
      throw new SignalingError(
        'ROOM_FULL',
        'This room is already paired with two devices.',
      )
    }
    throw new SignalingError(
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Unable to reach signaling server.',
    )
  }

  if (rawRoom === null || !isRecord(rawRoom)) {
    throw new SignalingError(
      'ROOM_NOT_FOUND',
      'Room not found. Double-check the 6-digit code.',
    )
  }

  const hostUid = rawRoom['hostUid']
  const existingGuestUid = rawRoom['guestUid']
  const createdAt = rawRoom['createdAt']

  if (typeof createdAt === 'number' && createdAt + ROOM_TTL_MS < serverNow) {
    throw new SignalingError(
      'ROOM_EXPIRED',
      'This room has expired (older than 30 minutes). Ask the host to create a new room.',
    )
  }

  if (hostUid === uid) {
    throw new SignalingError(
      'SELF_JOIN',
      'You are already hosting this room in this browser session.',
    )
  }

  if (typeof existingGuestUid === 'string' && existingGuestUid !== uid) {
    throw new SignalingError(
      'ROOM_FULL',
      'This room is already full (maximum 2 peers).',
    )
  }

  const guestUidRef = child(roomRef, 'guestUid')
  try {
    const txResult = await runTransaction(
      guestUidRef,
      (current: unknown) => {
        if (current !== null && current !== uid) {
          return undefined
        }
        return uid
      },
      { applyLocally: false },
    )

    if (!txResult.committed || txResult.snapshot.val() !== uid) {
      throw new SignalingError(
        'ROOM_FULL',
        'This room was already claimed by another device.',
      )
    }
  } catch (err: unknown) {
    if (err instanceof SignalingError) {
      throw err
    }
    if (isPermissionDeniedError(err)) {
      throw new SignalingError(
        'ROOM_FULL',
        'Could not join room: it may be full, expired, or closed.',
      )
    }
    throw new SignalingError(
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Failed to claim room slot.',
    )
  }

  return { code, role: 'guest', roomRef }
}

export async function publishOffer(
  db: Database,
  code: string,
  sdp: string,
  generation: number,
): Promise<void> {
  const offerRef = ref(db, `rooms/${code}/offer`)
  const payload: SignalingSdp = { type: 'offer', sdp, generation }
  await set(offerRef, payload)
}

export async function publishAnswer(
  db: Database,
  code: string,
  sdp: string,
  generation: number,
): Promise<void> {
  const answerRef = ref(db, `rooms/${code}/answer`)
  const payload: SignalingSdp = { type: 'answer', sdp, generation }
  await set(answerRef, payload)
}

export async function publishIceCandidate(
  db: Database,
  code: string,
  role: PeerRole,
  candidate: RTCIceCandidateInit,
  generation: number,
): Promise<void> {
  if (typeof candidate.candidate !== 'string') {
    return
  }
  const bucket = role === 'host' ? 'hostCandidates' : 'guestCandidates'
  const candidatesRef = ref(db, `rooms/${code}/${bucket}`)
  const payload: SignalingCandidate = {
    candidate: candidate.candidate,
    generation,
  }
  if (typeof candidate.sdpMid === 'string') {
    payload.sdpMid = candidate.sdpMid
  }
  if (typeof candidate.sdpMLineIndex === 'number') {
    payload.sdpMLineIndex = candidate.sdpMLineIndex
  }
  if (typeof candidate.usernameFragment === 'string') {
    payload.usernameFragment = candidate.usernameFragment
  }
  await push(candidatesRef, payload)
}

export interface RoomSubscriptions {
  onGuestJoined?: (guestUid: string) => void
  onOffer?: (offer: SignalingSdp) => void
  onAnswer?: (answer: SignalingSdp) => void
  onRemoteCandidate?: (candidate: SignalingCandidate) => void
  onRoomRemoved?: () => void
}

export function subscribeToRoom(
  db: Database,
  code: string,
  role: PeerRole,
  handlers: RoomSubscriptions,
): Unsubscribe {
  const unsubscribers: Unsubscribe[] = []
  const roomRef = ref(db, `rooms/${code}`)

  if (handlers.onGuestJoined) {
    const guestHandler = handlers.onGuestJoined
    unsubscribers.push(
      onValue(child(roomRef, 'guestUid'), (snap) => {
        const val: unknown = snap.val()
        if (typeof val === 'string' && val.length > 0) {
          guestHandler(val)
        }
      }),
    )
  }

  if (handlers.onOffer) {
    const offerHandler = handlers.onOffer
    unsubscribers.push(
      onValue(child(roomRef, 'offer'), (snap) => {
        const parsed = parseSdp(snap.val())
        if (parsed && parsed.type === 'offer') {
          offerHandler(parsed)
        }
      }),
    )
  }

  if (handlers.onAnswer) {
    const answerHandler = handlers.onAnswer
    unsubscribers.push(
      onValue(child(roomRef, 'answer'), (snap) => {
        const parsed = parseSdp(snap.val())
        if (parsed && parsed.type === 'answer') {
          answerHandler(parsed)
        }
      }),
    )
  }

  if (handlers.onRemoteCandidate) {
    const candidateHandler = handlers.onRemoteCandidate
    const remoteBucket = role === 'host' ? 'guestCandidates' : 'hostCandidates'
    unsubscribers.push(
      onChildAdded(child(roomRef, remoteBucket), (snap) => {
        const parsed = parseCandidate(snap.val())
        if (parsed) {
          candidateHandler(parsed)
        }
      }),
    )
  }

  if (handlers.onRoomRemoved) {
    const removedHandler = handlers.onRoomRemoved
    let sawHost = false
    unsubscribers.push(
      onValue(child(roomRef, 'hostUid'), (snap) => {
        if (snap.exists()) {
          sawHost = true
        } else if (sawHost) {
          removedHandler()
        }
      }),
    )
  }

  return () => {
    for (const unsub of unsubscribers) {
      unsub()
    }
  }
}

export function subscribeToSignalingConnection(
  db: Database,
  onChange: (connected: boolean) => void,
): Unsubscribe {
  const connectedRef = ref(db, '.info/connected')
  return onValue(connectedRef, (snap) => {
    onChange(snap.val() === true)
  })
}

export async function cleanupHostRoom(db: Database, code: string): Promise<void> {
  const roomRef = ref(db, `rooms/${code}`)
  try {
    await onDisconnect(roomRef).cancel()
  } catch {
    // Ignore if offline
  }
  try {
    await remove(roomRef)
  } catch {
    // Ignore if already removed or offline
  }
}
