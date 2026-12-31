import { ChevronDown, Info } from 'lucide-react'

export function AboutSection() {
  return (
    <section
      aria-labelledby="about-fastdrop-heading"
      className="rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/50 dark:shadow-none"
    >
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3.5 text-left transition hover:bg-zinc-50 dark:hover:bg-zinc-900/80 [&::-webkit-details-marker]:hidden">
          <div className="flex items-center gap-2.5">
            <Info className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2
              id="about-fastdrop-heading"
              className="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
            >
              How FastDrop Works &amp; Features
            </h2>
          </div>
          <ChevronDown className="h-4 w-4 text-zinc-500 transition-transform duration-200 group-open:rotate-180 dark:text-zinc-400" />
        </summary>

        <div className="space-y-4 border-t border-zinc-200 px-4 py-4 text-xs leading-relaxed text-zinc-600 dark:border-zinc-800/80 dark:text-zinc-400">
          <p>
            <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
              FastDrop (HighSpeedDrop)
            </strong>{' '}
            is a free, browser-based tool for fast local Wi-Fi and mobile hotspot file
            transfer between phone and laptop — with no USB cable, no app install, and no
            cloud server upload. Open the page on both devices, scan the QR code or enter
            the 6-digit room code, and transfer files directly over your local network.
          </p>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
              <h3 className="font-semibold text-zinc-900 dark:text-zinc-200">
                Direct Local LAN P2P Speed
              </h3>
              <p className="mt-1">
                Powered by native WebRTC DataChannels with DTLS encryption. On the same
                5 GHz Wi-Fi network or mobile hotspot, file bytes move directly from
                device to device without touching external servers.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
              <h3 className="font-semibold text-zinc-900 dark:text-zinc-200">
                Large File Disk Streaming
              </h3>
              <p className="mt-1">
                Streams incoming chunks straight to disk using the Origin Private File
                System (OPFS) or direct file picker with sender and receiver backpressure,
                preventing browser RAM crashes on large videos and archives.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
              <h3 className="font-semibold text-zinc-900 dark:text-zinc-200">
                Bidirectional Queue &amp; Instant Clipboard
              </h3>
              <p className="mt-1">
                Send multiple files in both directions at once with live speed and ETA,
                plus share links or text snippets instantly over the same encrypted
                peer-to-peer Quick Clipboard channel.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
              <h3 className="font-semibold text-zinc-900 dark:text-zinc-200">
                Works Across Mobile &amp; Desktop Browsers
              </h3>
              <p className="mt-1">
                Compatible with Android Chrome, iOS Safari, Desktop Chrome, Firefox, and
                Edge. Nothing to install — just pair, tap Accept, and save directly to
                your device.
              </p>
            </div>
          </div>
        </div>
      </details>
    </section>
  )
}
