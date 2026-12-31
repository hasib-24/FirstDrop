import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, X } from 'lucide-react'
import { AboutSection } from './components/AboutSection'
import { PairingCard } from './components/PairingCard'
import { QuickClipboard } from './components/QuickClipboard'
import { StatusHeader, type ThemeMode } from './components/StatusHeader'
import { TransferQueue } from './components/TransferQueue'
import { ensureAnonymousAuth, getFirebaseServices } from './firebase/config'
import {
  SignalingError,
  isValidRoomCode,
  type PeerRole,
} from './firebase/signaling'
import { cleanupStaleOpfsFiles } from './transfer/opfs'
import { SAFE_DEFAULT_CHUNK_SIZE } from './transfer/protocol'
import { TransferEngine, type EngineSnapshot } from './transfer/transferEngine'
import { ScreenWakeLockController } from './utils/wakeLock'
import {
  WebRtcPeerManager,
  type PeerConnectionState,
} from './webrtc/peerManager'
import type { ConnectionPathStats } from './webrtc/stats'

const INITIAL_ENGINE_SNAPSHOT: EngineSnapshot = {
  transfers: [],
  clipboardItems: [],
  negotiatedChunkSize: SAFE_DEFAULT_CHUNK_SIZE,
  hasActiveTransfer: false,
}

const INITIAL_PATH_STATS: ConnectionPathStats = {
  route: 'unknown',
  localCandidateType: null,
  remoteCandidateType: null,
  remoteAddress: null,
}

const THEME_STORAGE_KEY = 'fastdrop-theme'

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark'
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light'
      ? 'light'
      : 'dark'
  } catch {
    return 'dark'
  }
}

function getRoomCodeFromUrl(): string | null {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const room = params.get('room')?.trim() ?? ''
  return isValidRoomCode(room) ? room : null
}

function clearRoomParamFromUrl(): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room')
    window.history.replaceState({}, '', url.pathname + url.search + url.hash)
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme)
  const [connectionState, setConnectionState] =
    useState<PeerConnectionState>('initializing')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [role, setRole] = useState<PeerRole | null>(null)
  const [pathStats, setPathStats] =
    useState<ConnectionPathStats>(INITIAL_PATH_STATS)
  const [signalingConnected, setSignalingConnected] = useState(true)
  const [usingEmulators, setUsingEmulators] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [wakeLockActive, setWakeLockActive] = useState(false)
  const [engineSnapshot, setEngineSnapshot] = useState<EngineSnapshot>(
    INITIAL_ENGINE_SNAPSHOT,
  )

  const peerManagerRef = useRef<WebRtcPeerManager | null>(null)
  const engineRef = useRef<TransferEngine | null>(null)
  const wakeLockRef = useRef<ScreenWakeLockController | null>(null)
  const joiningRef = useRef(false)

  useEffect(() => {
    let disposed = false

    // Clean up stale OPFS temporary files from previous page loads ONLY
    // (never deletes files actively locked by another open FastDrop tab)
    void cleanupStaleOpfsFiles()

    const wakeLock = new ScreenWakeLockController((active) => {
      if (!disposed) setWakeLockActive(active)
    })
    wakeLockRef.current = wakeLock

    const engine = new TransferEngine((snapshot) => {
      if (!disposed) {
        setEngineSnapshot(snapshot)
      }
    })
    engineRef.current = engine

    async function bootstrap(): Promise<void> {
      try {
        const services = getFirebaseServices()
        if (disposed) return
        setUsingEmulators(services.usingEmulators)

        const uid = await ensureAnonymousAuth(services.auth)
        if (disposed) return

        const manager = new WebRtcPeerManager(services.db, uid, {
          onStateChange: (state) => {
            if (!disposed) setConnectionState(state)
          },
          onRoomCode: (code, peerRole) => {
            if (!disposed) {
              setRoomCode(code)
              setRole(peerRole)
            }
          },
          onDataChannelOpen: (dc, pc) => {
            if (!disposed) {
              setErrorBanner(null)
              engine.attachChannel(dc, pc)
            }
          },
          onDataChannelClose: () => {
            if (!disposed) {
              engine.detachChannel(true)
            }
          },
          onPathStats: (stats) => {
            if (!disposed) setPathStats(stats)
          },
          onSignalingStatus: (connected) => {
            if (!disposed) setSignalingConnected(connected)
          },
          onError: (message) => {
            if (!disposed) setErrorBanner(message)
          },
        })

        peerManagerRef.current = manager

        const urlRoom = getRoomCodeFromUrl()
        if (urlRoom) {
          try {
            await manager.joinExistingRoom(urlRoom)
          } catch (err: unknown) {
            if (disposed) return
            const message =
              err instanceof SignalingError || err instanceof Error
                ? err.message
                : 'Could not join room from link.'
            setErrorBanner(message)
            clearRoomParamFromUrl()
            await manager.hostNewRoom()
          }
        } else {
          await manager.hostNewRoom()
        }
      } catch (err: unknown) {
        if (disposed) return
        setConnectionState('disconnected')
        setErrorBanner(
          err instanceof Error
            ? err.message
            : 'Failed to initialize FastDrop signaling.',
        )
      }
    }

    void bootstrap()

    return () => {
      disposed = true
      wakeLock.destroy()
      wakeLockRef.current = null
      engine.destroy()
      engineRef.current = null
      const mgr = peerManagerRef.current
      peerManagerRef.current = null
      if (mgr) {
        void mgr.destroy()
      }
    }
  }, [])

  // Sync dark/bright theme class and browser theme-color meta tag
  useEffect(() => {
    const isDark = theme === 'dark'
    document.documentElement.classList.toggle('dark', isDark)
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      meta.setAttribute('content', isDark ? '#09090b' : '#fafafa')
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Ignore storage quota / private mode restrictions
    }
  }, [theme])

  const handleToggleTheme = useCallback((): void => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
  }, [])

  // Request Screen Wake Lock whenever any transfer is active
  useEffect(() => {
    void wakeLockRef.current?.setActive(engineSnapshot.hasActiveTransfer)
  }, [engineSnapshot.hasActiveTransfer])

  const handleJoinRoom = useCallback(async (code: string): Promise<void> => {
    const mgr = peerManagerRef.current
    if (!mgr || joiningRef.current) return
    joiningRef.current = true
    setBusy(true)
    setErrorBanner(null)
    try {
      await mgr.joinExistingRoom(code)
    } catch (err: unknown) {
      const msg =
        err instanceof SignalingError || err instanceof Error
          ? err.message
          : 'Failed to join room.'
      setErrorBanner(msg)
      // Re-host a clean room so the user is never stranded
      try {
        await mgr.hostNewRoom()
      } catch {
        setConnectionState('disconnected')
      }
    } finally {
      joiningRef.current = false
      setBusy(false)
    }
  }, [])

  const handleNewRoom = useCallback(async (): Promise<void> => {
    const mgr = peerManagerRef.current
    if (!mgr) return
    setBusy(true)
    setErrorBanner(null)
    clearRoomParamFromUrl()
    try {
      await mgr.hostNewRoom()
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to create a new room.',
      )
      setConnectionState('disconnected')
    } finally {
      setBusy(false)
    }
  }, [])

  const handleDisconnect = useCallback(async (): Promise<void> => {
    engineRef.current?.detachChannel(true)
    await handleNewRoom()
  }, [handleNewRoom])

  const handleEnqueueFiles = useCallback((files: File[]): void => {
    engineRef.current?.enqueueFiles(files)
  }, [])

  const handleAcceptTransfer = useCallback(
    async (
      transferId: string,
      options?: { useSavePicker?: boolean },
    ): Promise<void> => {
      await engineRef.current?.acceptIncomingTransfer(transferId, options)
    },
    [],
  )

  const handleDeclineTransfer = useCallback((transferId: string): void => {
    engineRef.current?.declineIncomingTransfer(transferId)
  }, [])

  const handleCancelTransfer = useCallback(
    async (transferId: string): Promise<void> => {
      await engineRef.current?.cancelTransfer(transferId)
    },
    [],
  )

  const handleSaveTransfer = useCallback(
    async (transferId: string): Promise<boolean> => {
      if (!engineRef.current) return false
      return engineRef.current.saveCompletedTransfer(transferId)
    },
    [],
  )

  const handleClearFinished = useCallback((): void => {
    engineRef.current?.clearFinishedTransfers()
  }, [])

  const handleSendClipboard = useCallback((text: string): boolean => {
    return engineRef.current?.sendClipboardText(text) ?? false
  }, [])

  const isConnected = connectionState === 'connected'

  return (
    <div className="min-h-dvh bg-zinc-50 text-zinc-900 transition-colors duration-200 dark:bg-zinc-950 dark:text-zinc-100">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5 sm:px-6 sm:py-8">
        <StatusHeader
          connectionState={connectionState}
          pathStats={pathStats}
          signalingConnected={signalingConnected}
          negotiatedChunkSize={engineSnapshot.negotiatedChunkSize}
          usingEmulators={usingEmulators}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />

        {errorBanner && (
          <div
            role="alert"
            data-testid="error-banner"
            className="flex items-start gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <p className="flex-1 text-xs leading-relaxed sm:text-sm">
              {errorBanner}
            </p>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded-md p-1 text-rose-600 transition hover:bg-rose-200/60 dark:text-rose-300 dark:hover:bg-rose-500/20"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <PairingCard
          roomCode={roomCode}
          role={role}
          connectionState={connectionState}
          busy={busy}
          onJoinRoom={handleJoinRoom}
          onNewRoom={handleNewRoom}
          onDisconnect={handleDisconnect}
        />

        <TransferQueue
          connected={isConnected}
          transfers={engineSnapshot.transfers}
          hasActiveTransfer={engineSnapshot.hasActiveTransfer}
          wakeLockActive={wakeLockActive}
          onEnqueueFiles={handleEnqueueFiles}
          onAcceptTransfer={handleAcceptTransfer}
          onDeclineTransfer={handleDeclineTransfer}
          onCancelTransfer={handleCancelTransfer}
          onSaveTransfer={handleSaveTransfer}
          onClearFinished={handleClearFinished}
        />

        <QuickClipboard
          connected={isConnected}
          items={engineSnapshot.clipboardItems}
          onSendText={handleSendClipboard}
        />

        <AboutSection />
      </div>
    </div>
  )
}

export default App
