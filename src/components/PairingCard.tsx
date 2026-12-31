import { useState, type FormEvent } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  ArrowRight,
  Check,
  Copy,
  Link2,
  LogOut,
  QrCode,
  RefreshCw,
} from 'lucide-react'
import type { PeerRole } from '../firebase/signaling'
import type { PeerConnectionState } from '../webrtc/peerManager'

interface PairingCardProps {
  roomCode: string | null
  role: PeerRole | null
  connectionState: PeerConnectionState
  busy: boolean
  onJoinRoom: (code: string) => Promise<void>
  onNewRoom: () => Promise<void>
  onDisconnect: () => Promise<void>
}

export function PairingCard({
  roomCode,
  role,
  connectionState,
  busy,
  onJoinRoom,
  onNewRoom,
  onDisconnect,
}: PairingCardProps) {
  const [joinInput, setJoinInput] = useState('')
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null)

  const shareUrl =
    roomCode && typeof window !== 'undefined'
      ? `${window.location.origin}/?room=${roomCode}`
      : ''

  const handleCopy = async (text: string, type: 'code' | 'link'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedType(type)
      setTimeout(() => setCopiedType(null), 1800)
    } catch {
      // Clipboard API may be unavailable on non-HTTPS origins
    }
  }

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault()
    const cleaned = joinInput.replace(/\D/g, '').slice(0, 6)
    if (cleaned.length === 6) {
      void onJoinRoom(cleaned)
    }
  }

  const formattedCode =
    roomCode && roomCode.length === 6
      ? `${roomCode.slice(0, 3)} ${roomCode.slice(3)}`
      : '------'

  if (connectionState === 'connected') {
    return (
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white px-4 py-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 dark:shadow-none">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <QrCode className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Paired Room ({role === 'host' ? 'Host' : 'Guest'})
            </p>
            <p
              data-testid="active-room-code"
              className="font-mono text-base font-semibold tracking-widest text-zinc-900 dark:text-zinc-100"
            >
              {formattedCode}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void onDisconnect()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-zinc-100 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:border-rose-400 hover:bg-rose-50 hover:text-rose-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:border-rose-500/50 dark:hover:bg-rose-500/10 dark:hover:text-rose-200"
        >
          <LogOut className="h-3.5 w-3.5" />
          Disconnect
        </button>
      </section>
    )
  }

  return (
    <section className="grid gap-4 md:grid-cols-2">
      {/* Host QR & Code Card */}
      <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 dark:shadow-none">
        <div>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              1. Scan QR or Share Code
            </h2>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onNewRoom()}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-200 hover:text-zinc-900 disabled:opacity-50 dark:border-zinc-700/80 dark:bg-zinc-800/70 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              title="Generate a new 6-digit room code"
            >
              <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
              New Code
            </button>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Open FastDrop on your other device and scan or type this code.
          </p>
        </div>

        <div className="my-5 flex flex-col items-center gap-4">
          <div className="rounded-2xl border border-zinc-200 bg-white p-3 shadow-md shadow-zinc-200/70 dark:border-transparent dark:shadow-lg dark:shadow-black/40">
            {shareUrl ? (
              <QRCodeSVG
                value={shareUrl}
                size={168}
                level="M"
                includeMargin={false}
              />
            ) : (
              <div className="flex h-[168px] w-[168px] items-center justify-center rounded-lg bg-zinc-100 text-xs font-medium text-zinc-500">
                Generating…
              </div>
            )}
          </div>

          <div className="flex flex-col items-center gap-2">
            <div
              data-testid="room-code-display"
              data-room-code={roomCode ?? ''}
              className="font-mono text-3xl font-bold tracking-[0.22em] text-emerald-600 dark:text-emerald-400 sm:text-4xl"
            >
              {formattedCode}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!roomCode}
                onClick={() => roomCode && void handleCopy(roomCode, 'code')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-200 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:bg-zinc-700"
              >
                {copiedType === 'code' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Code
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={!shareUrl}
                onClick={() => shareUrl && void handleCopy(shareUrl, 'link')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-200 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:bg-zinc-700"
              >
                {copiedType === 'link' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    Link Copied
                  </>
                ) : (
                  <>
                    <Link2 className="h-3.5 w-3.5" />
                    Copy Link
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        <p className="text-center text-[11px] text-zinc-500">
          Rooms expire automatically after 30 minutes · Max 2 devices
        </p>
      </div>

      {/* Join Room Card */}
      <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 dark:shadow-none">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            2. Or Join an Existing Room
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Enter the 6-digit code shown on the other device to pair immediately.
          </p>

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-3">
            <label htmlFor="room-code-input" className="sr-only">
              6-digit room code
            </label>
            <input
              id="room-code-input"
              data-testid="join-code-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={joinInput}
              disabled={busy || connectionState === 'connecting'}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '').slice(0, 6)
                setJoinInput(digits)
                if (digits.length === 6 && !busy && connectionState !== 'connecting') {
                  void onJoinRoom(digits)
                }
              }}
              className="w-full rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-3.5 text-center font-mono text-2xl font-semibold tracking-[0.35em] text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-700"
            />

            <button
              type="submit"
              data-testid="join-room-btn"
              disabled={busy || connectionState === 'connecting' || joinInput.length !== 6}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
            >
              Connect to Peer
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>

        <div className="mt-6 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs text-zinc-600 dark:border-zinc-800/80 dark:bg-zinc-950/70 dark:text-zinc-400">
          <p className="font-medium text-zinc-800 dark:text-zinc-300">Peak Speed Tip</p>
          <p className="mt-1 leading-relaxed">
            Connect both phone and laptop to the same 5 GHz Wi-Fi network or a 5 GHz
            mobile hotspot for 20–50+ MB/s local LAN transfers. File bytes never leave
            your network.
          </p>
        </div>
      </div>
    </section>
  )
}
