import { Moon, Radio, ShieldCheck, Sun, Wifi, WifiOff, Zap } from 'lucide-react'
import type { PeerConnectionState } from '../webrtc/peerManager'
import type { ConnectionPathStats } from '../webrtc/stats'

export type ThemeMode = 'dark' | 'light'

interface StatusHeaderProps {
  connectionState: PeerConnectionState
  pathStats: ConnectionPathStats
  signalingConnected: boolean
  negotiatedChunkSize: number
  usingEmulators: boolean
  theme: ThemeMode
  onToggleTheme: () => void
}

function getStateMeta(state: PeerConnectionState): {
  label: string
  dotClass: string
  badgeClass: string
} {
  switch (state) {
    case 'initializing':
      return {
        label: 'Initializing',
        dotClass: 'bg-zinc-400 animate-pulse',
        badgeClass:
          'border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
      }
    case 'waiting':
      return {
        label: 'Waiting for Peer',
        dotClass: 'bg-amber-500 dark:bg-amber-400 animate-pulse',
        badgeClass:
          'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
      }
    case 'connecting':
      return {
        label: 'Connecting',
        dotClass: 'bg-sky-500 dark:bg-sky-400 animate-pulse',
        badgeClass:
          'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300',
      }
    case 'connected':
      return {
        label: 'Connected',
        dotClass: 'bg-emerald-500 dark:bg-emerald-400',
        badgeClass:
          'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
      }
    case 'disconnected':
      return {
        label: 'Disconnected',
        dotClass: 'bg-rose-500 dark:bg-rose-400',
        badgeClass:
          'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
      }
  }
}

export function StatusHeader({
  connectionState,
  pathStats,
  signalingConnected,
  negotiatedChunkSize,
  usingEmulators,
  theme,
  onToggleTheme,
}: StatusHeaderProps) {
  const meta = getStateMeta(connectionState)

  return (
    <header className="flex flex-col gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800/80 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-500/30">
            <Zap className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-xl">
                FastDrop
              </h1>
              {usingEmulators && import.meta.env.VITE_HIDE_EMULATOR_BADGE !== 'true' && (
                <span className="rounded-md border border-violet-300 bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300">
                  Emulator
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Encrypted LAN-first WebRTC file transfer
            </p>
          </div>
        </div>

        {/* Mobile theme toggle icon button */}
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={
            theme === 'dark' ? 'Switch to bright theme' : 'Switch to dark theme'
          }
          title={
            theme === 'dark' ? 'Switch to bright theme' : 'Switch to dark theme'
          }
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-700 shadow-xs transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 sm:hidden"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-amber-400" />
          ) : (
            <Moon className="h-4 w-4 text-indigo-600" />
          )}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span
          data-testid="connection-status"
          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${meta.badgeClass}`}
        >
          <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
          {meta.label}
        </span>

        {connectionState === 'connected' && pathStats.route !== 'unknown' && (
          <span
            data-testid="route-badge"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
              pathStats.route === 'local'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300'
                : 'border-cyan-300 bg-cyan-50 text-cyan-800 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300'
            }`}
            title={
              pathStats.localCandidateType && pathStats.remoteCandidateType
                ? `ICE: ${pathStats.localCandidateType} ↔ ${pathStats.remoteCandidateType}${pathStats.remoteAddress ? ` (${pathStats.remoteAddress})` : ''}`
                : 'DTLS-encrypted WebRTC DataChannel'
            }
          >
            {pathStats.route === 'local' ? (
              <>
                <Wifi className="h-3.5 w-3.5" />
                Local LAN P2P
              </>
            ) : (
              <>
                <Radio className="h-3.5 w-3.5" />
                Direct P2P
              </>
            )}
          </span>
        )}

        {connectionState === 'connected' && (
          <span className="hidden items-center gap-1 rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-400 sm:inline-flex">
            <ShieldCheck className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
            DTLS · {Math.round(negotiatedChunkSize / 1024)} KB
          </span>
        )}

        {!signalingConnected && (
          <span
            data-testid="signaling-offline-badge"
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
          >
            <WifiOff className="h-3 w-3" />
            {connectionState === 'connected'
              ? 'Signaling offline · P2P active'
              : 'Signaling offline'}
          </span>
        )}

        {/* Desktop theme toggle icon button */}
        <button
          type="button"
          data-testid="theme-toggle-btn"
          onClick={onToggleTheme}
          aria-label={
            theme === 'dark' ? 'Switch to bright theme' : 'Switch to dark theme'
          }
          title={
            theme === 'dark' ? 'Switch to bright theme' : 'Switch to dark theme'
          }
          className="hidden h-9 w-9 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-700 shadow-xs transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 sm:inline-flex"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-amber-400" />
          ) : (
            <Moon className="h-4 w-4 text-indigo-600" />
          )}
        </button>
      </div>
    </header>
  )
}
