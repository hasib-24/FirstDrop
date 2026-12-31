import type { Database, Unsubscribe } from 'firebase/database'
import {
  cleanupHostRoom,
  createRoom,
  joinRoom,
  publishAnswer,
  publishIceCandidate,
  publishOffer,
  subscribeToRoom,
  subscribeToSignalingConnection,
  type PeerRole,
  type SignalingCandidate,
  type SignalingSdp,
} from '../firebase/signaling'
import {
  inspectConnectionPath,
  type ConnectionPathStats,
} from './stats'

export type PeerConnectionState =
  | 'initializing'
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'disconnected'

const RTC_CONFIGURATION: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
  iceCandidatePoolSize: 4,
}

const ICE_DISCONNECTED_RESTART_DELAY_MS = 2500
const MAX_ICE_RESTARTS = 4

export interface PeerManagerCallbacks {
  onStateChange: (state: PeerConnectionState) => void
  onRoomCode: (code: string | null, role: PeerRole | null) => void
  onDataChannelOpen: (dc: RTCDataChannel, pc: RTCPeerConnection) => void
  onDataChannelClose: () => void
  onPathStats: (stats: ConnectionPathStats) => void
  onSignalingStatus: (connected: boolean) => void
  onError: (message: string) => void
}

export class WebRtcPeerManager {
  private readonly db: Database
  private readonly uid: string
  private readonly callbacks: PeerManagerCallbacks

  private pc: RTCPeerConnection | null = null
  private dc: RTCDataChannel | null = null
  private roomCode: string | null = null
  private role: PeerRole | null = null
  private unsubRoom: Unsubscribe | null = null
  private unsubSignaling: Unsubscribe | null = null

  private state: PeerConnectionState = 'initializing'
  private signalingConnected = true
  private iceGeneration = 0
  private lastAppliedOfferGen = -1
  private lastAppliedAnswerGen = -1
  private iceRestartCount = 0
  private iceRestartTimer: ReturnType<typeof setTimeout> | null = null
  private pendingRemoteCandidates: SignalingCandidate[] = []
  private hasStartedHostOffer = false
  private destroyed = false

  constructor(db: Database, uid: string, callbacks: PeerManagerCallbacks) {
    this.db = db
    this.uid = uid
    this.callbacks = callbacks
    this.unsubSignaling = subscribeToSignalingConnection(db, (connected) => {
      this.signalingConnected = connected
      this.callbacks.onSignalingStatus(connected)
    })
  }

  get currentRoomCode(): string | null {
    return this.roomCode
  }

  get currentRole(): PeerRole | null {
    return this.role
  }

  get dataChannel(): RTCDataChannel | null {
    return this.dc
  }

  get peerConnection(): RTCPeerConnection | null {
    return this.pc
  }

  private setState(next: PeerConnectionState): void {
    if (this.state === next) return
    this.state = next
    this.callbacks.onStateChange(next)
  }

  async hostNewRoom(): Promise<string> {
    await this.teardownSession(true)
    this.setState('initializing')

    const session = await createRoom(this.db, this.uid)
    this.roomCode = session.code
    this.role = 'host'
    this.hasStartedHostOffer = false
    this.iceGeneration = 0
    this.lastAppliedOfferGen = -1
    this.lastAppliedAnswerGen = -1
    this.iceRestartCount = 0
    this.pendingRemoteCandidates = []

    this.callbacks.onRoomCode(session.code, 'host')
    this.setState('waiting')

    this.unsubRoom = subscribeToRoom(this.db, session.code, 'host', {
      onGuestJoined: () => {
        if (!this.hasStartedHostOffer && !this.destroyed) {
          this.hasStartedHostOffer = true
          void this.startHostOfferFlow()
        }
      },
      onAnswer: (answer) => {
        void this.handleIncomingAnswer(answer)
      },
      onRemoteCandidate: (candidate) => {
        void this.handleIncomingCandidate(candidate)
      },
    })

    return session.code
  }

  async joinExistingRoom(code: string): Promise<string> {
    await this.teardownSession(true)
    this.setState('connecting')

    const session = await joinRoom(this.db, code, this.uid)
    this.roomCode = session.code
    this.role = 'guest'
    this.iceGeneration = 0
    this.lastAppliedOfferGen = -1
    this.lastAppliedAnswerGen = -1
    this.iceRestartCount = 0
    this.pendingRemoteCandidates = []

    this.callbacks.onRoomCode(session.code, 'guest')
    this.initPeerConnection()

    this.unsubRoom = subscribeToRoom(this.db, session.code, 'guest', {
      onOffer: (offer) => {
        void this.handleIncomingOffer(offer)
      },
      onRemoteCandidate: (candidate) => {
        void this.handleIncomingCandidate(candidate)
      },
      onRoomRemoved: () => {
        // If P2P DataChannel is already open, keep active transfers alive!
        if (this.dc?.readyState === 'open') {
          return
        }
        this.setState('disconnected')
        this.callbacks.onError('Host closed the room before pairing completed.')
      },
    })

    return session.code
  }

  private initPeerConnection(): RTCPeerConnection {
    if (this.pc) {
      return this.pc
    }
    const pc = new RTCPeerConnection(RTC_CONFIGURATION)
    this.pc = pc

    pc.onicecandidate = (event) => {
      if (event.candidate && this.roomCode && this.role) {
        const init = event.candidate.toJSON()
        void publishIceCandidate(
          this.db,
          this.roomCode,
          this.role,
          init,
          this.iceGeneration,
        ).catch(() => {
          // Signaling drop should never crash an active P2P connection
        })
      }
    }

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc) return
      const iceState = pc.iceConnectionState

      if (iceState === 'connected' || iceState === 'completed') {
        this.clearIceRestartTimer()
        this.iceRestartCount = 0
        void this.refreshConnectionStats(pc)
      } else if (iceState === 'disconnected') {
        // Temporary network glitch: wait briefly before triggering automatic ICE restart
        this.scheduleIceRestart(ICE_DISCONNECTED_RESTART_DELAY_MS)
      } else if (iceState === 'failed') {
        this.scheduleIceRestart(200)
      } else if (iceState === 'closed') {
        this.clearIceRestartTimer()
        this.setState('disconnected')
      }
    }

    pc.onconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc) return
      const connState = pc.connectionState
      if (connState === 'connected') {
        void this.refreshConnectionStats(pc)
      } else if (connState === 'failed' || connState === 'closed') {
        if (this.role === 'host' && this.iceRestartCount < MAX_ICE_RESTARTS && connState === 'failed') {
          this.scheduleIceRestart(200)
        } else {
          this.setState('disconnected')
          this.callbacks.onDataChannelClose()
        }
      }
    }

    if (this.role === 'guest') {
      pc.ondatachannel = (event) => {
        if (this.destroyed || this.pc !== pc) return
        this.attachDataChannel(event.channel, pc)
      }
    }

    return pc
  }

  private attachDataChannel(dc: RTCDataChannel, pc: RTCPeerConnection): void {
    this.dc = dc
    dc.binaryType = 'arraybuffer'

    const handleOpen = (): void => {
      if (this.destroyed || this.dc !== dc) return
      this.setState('connected')
      this.callbacks.onDataChannelOpen(dc, pc)
      void this.refreshConnectionStats(pc)
      for (const delay of [150, 500, 1200]) {
        setTimeout(() => {
          if (!this.destroyed && this.pc === pc && dc.readyState === 'open') {
            void this.refreshConnectionStats(pc)
          }
        }, delay)
      }
    }

    if (dc.readyState === 'open') {
      handleOpen()
    } else {
      dc.addEventListener('open', handleOpen)
    }

    dc.addEventListener('close', () => {
      if (this.destroyed || this.dc !== dc) return
      this.setState('disconnected')
      this.callbacks.onDataChannelClose()
    })

    dc.addEventListener('error', () => {
      if (this.destroyed || this.dc !== dc) return
      // ICE restart may still recover transient transport glitches
    })
  }

  private async startHostOfferFlow(): Promise<void> {
    if (!this.roomCode) return
    this.setState('connecting')
    const pc = this.initPeerConnection()

    const dc = pc.createDataChannel('fastdrop', {
      ordered: true,
    })
    this.attachDataChannel(dc, pc)

    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      if (offer.sdp && this.roomCode) {
        await publishOffer(this.db, this.roomCode, offer.sdp, this.iceGeneration)
      }
    } catch (err: unknown) {
      this.callbacks.onError(
        err instanceof Error ? err.message : 'Failed to create WebRTC offer.',
      )
    }
  }

  private async handleIncomingOffer(offer: SignalingSdp): Promise<void> {
    if (!this.roomCode || this.role !== 'guest') return
    if (offer.generation <= this.lastAppliedOfferGen) {
      return
    }
    this.lastAppliedOfferGen = offer.generation
    this.iceGeneration = offer.generation

    const pc = this.initPeerConnection()
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
      await this.flushPendingCandidates(pc)

      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      if (answer.sdp && this.roomCode) {
        await publishAnswer(this.db, this.roomCode, answer.sdp, offer.generation)
      }
    } catch (err: unknown) {
      this.callbacks.onError(
        err instanceof Error ? err.message : 'Failed to negotiate WebRTC answer.',
      )
    }
  }

  private async handleIncomingAnswer(answer: SignalingSdp): Promise<void> {
    if (this.role !== 'host' || !this.pc) return
    if (
      answer.generation !== this.iceGeneration ||
      answer.generation <= this.lastAppliedAnswerGen
    ) {
      return
    }
    this.lastAppliedAnswerGen = answer.generation

    try {
      if (this.pc.signalingState === 'have-local-offer') {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
        await this.flushPendingCandidates(this.pc)
      }
    } catch (err: unknown) {
      this.callbacks.onError(
        err instanceof Error ? err.message : 'Failed to apply remote WebRTC answer.',
      )
    }
  }

  private async handleIncomingCandidate(
    candidate: SignalingCandidate,
  ): Promise<void> {
    if (candidate.generation < this.iceGeneration) {
      return
    }
    const pc = this.pc
    if (!pc || !pc.remoteDescription || candidate.generation > this.iceGeneration) {
      this.pendingRemoteCandidates.push(candidate)
      return
    }

    try {
      await pc.addIceCandidate({
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
        usernameFragment: candidate.usernameFragment,
      })
    } catch {
      // Ignore stale or malformed ICE candidates from previous ICE generations
    }
  }

  private async flushPendingCandidates(pc: RTCPeerConnection): Promise<void> {
    const remaining: SignalingCandidate[] = []
    for (const candidate of this.pendingRemoteCandidates) {
      if (candidate.generation === this.iceGeneration) {
        try {
          await pc.addIceCandidate({
            candidate: candidate.candidate,
            sdpMid: candidate.sdpMid,
            sdpMLineIndex: candidate.sdpMLineIndex,
            usernameFragment: candidate.usernameFragment,
          })
        } catch {
          // Ignore stale candidates
        }
      } else if (candidate.generation > this.iceGeneration) {
        remaining.push(candidate)
      }
    }
    this.pendingRemoteCandidates = remaining
  }

  private clearIceRestartTimer(): void {
    if (this.iceRestartTimer !== null) {
      clearTimeout(this.iceRestartTimer)
      this.iceRestartTimer = null
    }
  }

  private scheduleIceRestart(delayMs: number): void {
    if (this.role !== 'host' || !this.pc || !this.roomCode) {
      return
    }
    if (this.iceRestartTimer !== null) {
      return
    }
    if (this.iceRestartCount >= MAX_ICE_RESTARTS) {
      if (this.dc?.readyState !== 'open') {
        this.setState('disconnected')
        this.callbacks.onDataChannelClose()
      }
      return
    }

    this.iceRestartTimer = setTimeout(() => {
      this.iceRestartTimer = null
      void this.triggerIceRestart()
    }, delayMs)
  }

  async triggerIceRestart(): Promise<void> {
    if (this.destroyed || this.role !== 'host' || !this.pc || !this.roomCode) {
      return
    }
    const iceState = this.pc.iceConnectionState
    if (iceState === 'connected' || iceState === 'completed') {
      return
    }
    if (!this.signalingConnected) {
      // Wait and retry while signaling reconnects; do not kill P2P prematurely
      this.scheduleIceRestart(3000)
      return
    }
    if (this.iceRestartCount >= MAX_ICE_RESTARTS) {
      return
    }

    this.iceRestartCount += 1
    this.iceGeneration += 1

    try {
      const offer = await this.pc.createOffer({ iceRestart: true })
      await this.pc.setLocalDescription(offer)
      if (offer.sdp && this.roomCode) {
        await publishOffer(this.db, this.roomCode, offer.sdp, this.iceGeneration)
      }
    } catch {
      // Retry on transient error if attempts remain
      if (this.iceRestartCount < MAX_ICE_RESTARTS) {
        this.scheduleIceRestart(2500)
      }
    }
  }

  private async refreshConnectionStats(pc: RTCPeerConnection): Promise<void> {
    const stats = await inspectConnectionPath(pc)
    if (!this.destroyed && this.pc === pc) {
      this.callbacks.onPathStats(stats)
    }
  }

  async teardownSession(removeHostRoom: boolean): Promise<void> {
    this.clearIceRestartTimer()
    if (this.unsubRoom) {
      this.unsubRoom()
      this.unsubRoom = null
    }
    if (this.dc) {
      try {
        this.dc.close()
      } catch {
        // ignore
      }
      this.dc = null
    }
    if (this.pc) {
      try {
        this.pc.close()
      } catch {
        // ignore
      }
      this.pc = null
    }
    if (removeHostRoom && this.role === 'host' && this.roomCode) {
      await cleanupHostRoom(this.db, this.roomCode)
    }
    this.roomCode = null
    this.role = null
    this.hasStartedHostOffer = false
    this.pendingRemoteCandidates = []
    this.callbacks.onRoomCode(null, null)
    this.callbacks.onPathStats({
      route: 'unknown',
      localCandidateType: null,
      remoteCandidateType: null,
      remoteAddress: null,
    })
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    if (this.unsubSignaling) {
      this.unsubSignaling()
      this.unsubSignaling = null
    }
    await this.teardownSession(true)
  }
}
