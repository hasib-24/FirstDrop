import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'

const PROJECT_ROOT = process.cwd()
const CHROMIUM_PATH = process.env.CHROMIUM_PATH ?? '/snap/bin/chromium'
const DUMMY_FILE_NAME = 'Project_Demo.mp4'
const DUMMY_FILE_SIZE_MB = Number(process.env.DEMO_FILE_MB ?? '32')
const OUTPUT_DIR = join(PROJECT_ROOT, 'demo')
const OUTPUT_VIDEO = join(OUTPUT_DIR, 'fastdrop-demo.mp4')

// Exact 1920x1080 studio layout geometry
const CANVAS_W = 1920
const CANVAS_H = 1080

// Laptop recording window (1160x860 scaled cleanly to 1080x800 inside MacBook bezel)
const LAPTOP_X = 128
const LAPTOP_Y = 164
const LAPTOP_W = 1080
const LAPTOP_H = 800

// Mobile recording window (430x860 scaled cleanly to 410x820 inside rounded flagship bezel)
const MOBILE_X = 1395
const MOBILE_Y = 164
const MOBILE_W = 410
const MOBILE_H = 820

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const cleanPath = (req.url ?? '/').split('?')[0] || '/'
      const target = join(rootDir, cleanPath === '/' ? 'index.html' : cleanPath)
      const filePath = existsSync(target) ? target : join(rootDir, 'index.html')
      try {
        const body = readFileSync(filePath)
        const mime = MIME_TYPES[extname(filePath)] ?? 'application/octet-stream'
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' })
        res.end(body)
      } catch {
        res.writeHead(404)
        res.end('Not found')
      }
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ server, url: `http://127.0.0.1:${port}` })
    })
  })
}

async function smoothScrollTo(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, selector)
}

async function smoothScrollTop(page) {
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  })
}

function getMediaDurationSec(filePath) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    { encoding: 'utf8' },
  ).trim()
  const val = Number(raw)
  return Number.isFinite(val) ? val : 0
}

function buildDeviceOverlayHtml() {
  const laptopCenterX = LAPTOP_X + LAPTOP_W / 2 // 668
  const mobileCenterX = MOBILE_X + MOBILE_W / 2 // 1600

  // MacBook lid outer bounds
  const lidX = LAPTOP_X - 18 // 110
  const lidY = LAPTOP_Y - 28 // 136
  const lidW = LAPTOP_W + 36 // 1116
  const lidH = LAPTOP_H + 50 // 850 (28 top bezel + 22 bottom chin)
  const lidBottomY = lidY + lidH // 986

  // MacBook metallic base underneath lid
  const baseX = lidX - 64 // 46
  const baseW = lidW + 128 // 1244
  const baseY = lidBottomY // 986
  const baseH = 28

  // Smartphone outer body bounds
  const phoneX = MOBILE_X - 16 // 1379
  const phoneY = MOBILE_Y - 16 // 148
  const phoneW = MOBILE_W + 32 // 442
  const phoneH = MOBILE_H + 32 // 852

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${CANVAS_W}px;
    height: ${CANVAS_H}px;
    overflow: hidden;
    background: transparent;
    font-family: "Noto Sans", "Ubuntu", "Liberation Sans", system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
</style>
</head>
<body>
<svg width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <!-- Studio background gradient (#0b1120 to #111827) -->
    <linearGradient id="studioBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0b1120" />
      <stop offset="55%" stop-color="#0e1628" />
      <stop offset="100%" stop-color="#111827" />
    </linearGradient>

    <!-- Subtle ambient radial glows behind the devices -->
    <radialGradient id="laptopGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.16" />
      <stop offset="55%" stop-color="#0ea5e9" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#0b1120" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="mobileGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.18" />
      <stop offset="55%" stop-color="#38bdf8" stop-opacity="0.07" />
      <stop offset="100%" stop-color="#111827" stop-opacity="0" />
    </radialGradient>

    <!-- MacBook metallic lid & bezel gradients -->
    <linearGradient id="lidOuter" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#475569" />
      <stop offset="30%" stop-color="#272d3a" />
      <stop offset="70%" stop-color="#1e2430" />
      <stop offset="100%" stop-color="#334155" />
    </linearGradient>
    <linearGradient id="macBaseDeck" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#334155" />
      <stop offset="5%" stop-color="#94a3b8" />
      <stop offset="14%" stop-color="#cbd5e1" />
      <stop offset="50%" stop-color="#94a3b8" />
      <stop offset="86%" stop-color="#cbd5e1" />
      <stop offset="95%" stop-color="#94a3b8" />
      <stop offset="100%" stop-color="#334155" />
    </linearGradient>
    <linearGradient id="macBaseUnder" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#64748b" />
      <stop offset="55%" stop-color="#334155" />
      <stop offset="100%" stop-color="#1e293b" />
    </linearGradient>
    <linearGradient id="macNotch" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#1e293b" />
      <stop offset="50%" stop-color="#334155" />
      <stop offset="100%" stop-color="#1e293b" />
    </linearGradient>

    <!-- Flagship Smartphone titanium metallic frame gradients -->
    <linearGradient id="phoneTitanium" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#94a3b8" />
      <stop offset="22%" stop-color="#475569" />
      <stop offset="52%" stop-color="#64748b" />
      <stop offset="78%" stop-color="#334155" />
      <stop offset="100%" stop-color="#94a3b8" />
    </linearGradient>
    <linearGradient id="phoneButton" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#94a3b8" />
      <stop offset="50%" stop-color="#475569" />
      <stop offset="100%" stop-color="#64748b" />
    </linearGradient>

    <!-- Soft drop shadows for both devices -->
    <filter id="deviceShadow" x="-15%" y="-15%" width="130%" height="135%">
      <feDropShadow dx="0" dy="22" stdDeviation="24" flood-color="#020617" flood-opacity="0.72" />
    </filter>
    <filter id="baseShadow" x="-10%" y="-40%" width="120%" height="260%">
      <feGaussianBlur stdDeviation="16" />
    </filter>

    <!-- Screen cutout mask: white = visible overlay, black = 100% transparent video window -->
    <mask id="screenCutouts">
      <rect x="0" y="0" width="${CANVAS_W}" height="${CANVAS_H}" fill="white" />
      <!-- Laptop screen cutout (subtle 6px rounded corners) -->
      <rect x="${LAPTOP_X}" y="${LAPTOP_Y}" width="${LAPTOP_W}" height="${LAPTOP_H}" rx="6" ry="6" fill="black" />
      <!-- Mobile screen cutout (smooth 38px flagship rounded corners) -->
      <rect x="${MOBILE_X}" y="${MOBILE_Y}" width="${MOBILE_W}" height="${MOBILE_H}" rx="38" ry="38" fill="black" />
    </mask>
  </defs>

  <!-- Masked studio backdrop + hardware shells (cut out transparently over both screens) -->
  <g mask="url(#screenCutouts)">
    <!-- Studio gradient background -->
    <rect x="0" y="0" width="${CANVAS_W}" height="${CANVAS_H}" fill="url(#studioBg)" />

    <!-- Ambient studio glows behind Laptop and Mobile -->
    <ellipse cx="${laptopCenterX}" cy="560" rx="680" ry="440" fill="url(#laptopGlow)" />
    <ellipse cx="${mobileCenterX}" cy="570" rx="340" ry="440" fill="url(#mobileGlow)" />

    <!-- Top header typography -->
    <text x="${CANVAS_W / 2}" y="54" text-anchor="middle" fill="#f8fafc" font-size="30" font-weight="700" letter-spacing="-0.3">
      FastDrop — Local P2P File Transfer
    </text>

    <!-- Minimal labels above each device -->
    <text x="${laptopCenterX}" y="110" text-anchor="middle" fill="#94a3b8" font-size="18" font-weight="500" letter-spacing="0.4">
      Laptop
    </text>
    <text x="${mobileCenterX}" y="110" text-anchor="middle" fill="#94a3b8" font-size="18" font-weight="500" letter-spacing="0.4">
      Mobile
    </text>

    <!-- ===== LEFT: MACBOOK-STYLE LAPTOP MOCKUP ===== -->
    <!-- Ground contact shadow beneath base -->
    <ellipse cx="${laptopCenterX}" cy="${baseY + baseH + 14}" rx="590" ry="20" fill="#020617" opacity="0.72" filter="url(#baseShadow)" />

    <!-- Outer metallic lid with rounded top corners -->
    <g filter="url(#deviceShadow)">
      <path d="
        M ${lidX + 24} ${lidY}
        H ${lidX + lidW - 24}
        Q ${lidX + lidW} ${lidY} ${lidX + lidW} ${lidY + 24}
        V ${lidBottomY}
        H ${lidX}
        V ${lidY + 24}
        Q ${lidX} ${lidY} ${lidX + 24} ${lidY}
        Z"
        fill="url(#lidOuter)" />
    </g>

    <!-- Inner glossy black glass bezel -->
    <path d="
      M ${lidX + 21} ${lidY + 3}
      H ${lidX + lidW - 21}
      Q ${lidX + lidW - 3} ${lidY + 3} ${lidX + lidW - 3} ${lidY + 21}
      V ${lidBottomY - 2}
      H ${lidX + 3}
      V ${lidY + 21}
      Q ${lidX + 3} ${lidY + 3} ${lidX + 21} ${lidY + 3}
      Z"
      fill="#05070c" />

    <!-- Subtle top lid highlight -->
    <path d="M ${lidX + 24} ${lidY + 1} H ${lidX + lidW - 24}" stroke="#94a3b8" stroke-opacity="0.35" stroke-width="1.5" fill="none" />

    <!-- Sleek metallic aluminum base / hinge lip -->
    <!-- Top aluminum deck lip -->
    <path d="
      M ${baseX + 4} ${baseY}
      H ${baseX + baseW - 4}
      Q ${baseX + baseW} ${baseY} ${baseX + baseW} ${baseY + 4}
      V ${baseY + 12}
      H ${baseX}
      V ${baseY + 4}
      Q ${baseX} ${baseY} ${baseX + 4} ${baseY}
      Z"
      fill="url(#macBaseDeck)" />
    <!-- Tapered lower metallic chassis -->
    <path d="
      M ${baseX} ${baseY + 12}
      H ${baseX + baseW}
      C ${baseX + baseW - 8} ${baseY + baseH}, ${baseX + baseW - 36} ${baseY + baseH}, ${baseX + baseW - 60} ${baseY + baseH}
      H ${baseX + 60}
      C ${baseX + 36} ${baseY + baseH}, ${baseX + 8} ${baseY + baseH}, ${baseX} ${baseY + 12}
      Z"
      fill="url(#macBaseUnder)" />
    <!-- Hinge seam line -->
    <rect x="${lidX + 80}" y="${baseY}" width="${lidW - 160}" height="2.5" fill="#090d16" opacity="0.85" />
    <!-- Centered thumb opening notch -->
    <path d="
      M ${laptopCenterX - 78} ${baseY}
      H ${laptopCenterX + 78}
      V ${baseY + 4}
      Q ${laptopCenterX + 78} ${baseY + 10} ${laptopCenterX + 68} ${baseY + 10}
      H ${laptopCenterX - 68}
      Q ${laptopCenterX - 78} ${baseY + 10} ${laptopCenterX - 78} ${baseY + 4}
      Z"
      fill="url(#macNotch)" />
    <!-- Subtle dark rubber feet -->
    <rect x="${baseX + 96}" y="${baseY + baseH}" width="54" height="4" rx="2" fill="#0f172a" />
    <rect x="${baseX + baseW - 150}" y="${baseY + baseH}" width="54" height="4" rx="2" fill="#0f172a" />

    <!-- ===== RIGHT: FLAGSHIP SMARTPHONE MOCKUP ===== -->
    <!-- Ground contact shadow beneath phone -->
    <ellipse cx="${mobileCenterX}" cy="${phoneY + phoneH + 18}" rx="200" ry="18" fill="#020617" opacity="0.68" filter="url(#baseShadow)" />

    <!-- Side hardware buttons (left: action + vol up + vol down; right: power) -->
    <rect x="${phoneX - 4}" y="${phoneY + 116}" width="5" height="30" rx="2" fill="url(#phoneButton)" />
    <rect x="${phoneX - 4}" y="${phoneY + 170}" width="5" height="58" rx="2" fill="url(#phoneButton)" />
    <rect x="${phoneX - 4}" y="${phoneY + 242}" width="5" height="58" rx="2" fill="url(#phoneButton)" />
    <rect x="${phoneX + phoneW - 1}" y="${phoneY + 195}" width="5" height="84" rx="2" fill="url(#phoneButton)" />

    <!-- Outer metallic smartphone frame -->
    <g filter="url(#deviceShadow)">
      <rect x="${phoneX}" y="${phoneY}" width="${phoneW}" height="${phoneH}" rx="52" ry="52" fill="url(#phoneTitanium)" />
    </g>

    <!-- Thin chamfered dark titanium inner rim -->
    <rect x="${phoneX + 3}" y="${phoneY + 3}" width="${phoneW - 6}" height="${phoneH - 6}" rx="49" ry="49" fill="#0f172a" />

    <!-- Glossy black OLED front glass bezel -->
    <rect x="${phoneX + 6}" y="${phoneY + 6}" width="${phoneW - 12}" height="${phoneH - 12}" rx="46" ry="46" fill="#05070c" />

    <!-- Subtle metallic specular highlight around phone rim -->
    <rect x="${phoneX + 1}" y="${phoneY + 1}" width="${phoneW - 2}" height="${phoneH - 2}" rx="51" ry="51" fill="none" stroke="#e2e8f0" stroke-opacity="0.22" stroke-width="1.5" />
  </g>

  <!-- ===== FOREGROUND HARDWARE DETAILS (DRAWN ABOVE SCREEN CUTOUTS) ===== -->
  <!-- MacBook subtle top-center webcam dot -->
  <circle cx="${laptopCenterX}" cy="${lidY + 15}" r="4.5" fill="#111827" stroke="#334155" stroke-width="1" />
  <circle cx="${laptopCenterX}" cy="${lidY + 15}" r="2" fill="#1e293b" />
  <circle cx="${laptopCenterX - 0.7}" cy="${lidY + 14.3}" r="0.7" fill="#60a5fa" opacity="0.65" />

  <!-- Subtle inner glass edge around Laptop screen -->
  <rect x="${LAPTOP_X}" y="${LAPTOP_Y}" width="${LAPTOP_W}" height="${LAPTOP_H}" rx="6" ry="6" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1" />

  <!-- Smartphone subtle Dynamic Island / speaker pill -->
  <rect x="${mobileCenterX - 48}" y="${MOBILE_Y + 6}" width="96" height="20" rx="10" ry="10" fill="#020617" stroke="#1e293b" stroke-width="0.8" />
  <rect x="${mobileCenterX - 24}" y="${MOBILE_Y + 14}" width="24" height="3.5" rx="1.75" fill="#1e293b" />
  <circle cx="${mobileCenterX + 26}" cy="${MOBILE_Y + 16}" r="4.2" fill="#0f172a" stroke="#1e293b" stroke-width="1" />
  <circle cx="${mobileCenterX + 26}" cy="${MOBILE_Y + 16}" r="1.8" fill="#1d4ed8" opacity="0.55" />

  <!-- Smartphone bottom home indicator bar -->
  <rect x="${mobileCenterX - 66}" y="${MOBILE_Y + MOBILE_H - 12}" width="132" height="4.5" rx="2.25" fill="#ffffff" fill-opacity="0.42" />

  <!-- Subtle inner glass edge around Smartphone screen -->
  <rect x="${MOBILE_X}" y="${MOBILE_Y}" width="${MOBILE_W}" height="${MOBILE_H}" rx="38" ry="38" fill="none" stroke="#ffffff" stroke-opacity="0.10" stroke-width="1.2" />
</svg>
</body>
</html>`
}

async function generateDeviceOverlayPng(overlayPath) {
  const browser = await chromium.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  try {
    const page = await browser.newPage({
      viewport: { width: CANVAS_W, height: CANVAS_H },
      deviceScaleFactor: 1,
    })
    await page.setContent(buildDeviceOverlayHtml(), { waitUntil: 'load' })
    await page.screenshot({
      path: overlayPath,
      type: 'png',
      omitBackground: true,
    })
  } finally {
    await browser.close()
  }
}

// Self-wrap in `firebase emulators:exec` when invoked directly so emulators
// start before recording and shut down cleanly afterward without polluting production data.
if (!process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
  const firebaseBin = join(PROJECT_ROOT, 'node_modules', '.bin', 'firebase')
  console.log('[Demo] Launching inside Firebase Auth + RTDB Emulators…')
  try {
    execFileSync(
      firebaseBin,
      [
        'emulators:exec',
        '--only',
        'auth,database',
        '--project',
        'demo-fastdrop',
        `node ${join(PROJECT_ROOT, 'scripts', 'record-demo.mjs')}`,
      ],
      { cwd: PROJECT_ROOT, stdio: 'inherit' },
    )
  } finally {
    for (const logFile of ['database-debug.log', 'firebase-debug.log', 'ui-debug.log']) {
      rmSync(join(PROJECT_ROOT, logFile), { force: true })
    }
  }
  process.exit(0)
}

async function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true })

  // Non-hidden workspace temp dir so Snap-confined Chromium can write profiles, videos, and read dummy file
  const baseTmp = join(PROJECT_ROOT, 'demo-tmp-run')
  mkdirSync(baseTmp, { recursive: true })
  const workDir = mkdtempSync(join(baseTmp, 'rec-'))
  const hostProfileDir = join(workDir, 'host-profile')
  const guestProfileDir = join(workDir, 'guest-profile')
  const hostVideoDir = join(workDir, 'video-host')
  const guestVideoDir = join(workDir, 'video-guest')
  const overlayPngPath = join(workDir, 'overlay.png')
  mkdirSync(hostVideoDir, { recursive: true })
  mkdirSync(guestVideoDir, { recursive: true })

  const distDemoDir = join(workDir, 'dist-demo')
  const dummyFilePath = join(workDir, DUMMY_FILE_NAME)

  let staticServer = null
  let hostContext = null
  let guestContext = null

  try {
    console.log(`[Demo] Generating ${DUMMY_FILE_SIZE_MB} MB dummy file (${DUMMY_FILE_NAME})…`)
    writeFileSync(dummyFilePath, randomBytes(DUMMY_FILE_SIZE_MB * 1024 * 1024))

    console.log('[Demo] Building clean emulator-mode bundle for fast recording…')
    const viteBin = join(PROJECT_ROOT, 'node_modules', '.bin', 'vite')
    execFileSync(viteBin, ['build', '--mode', 'development', '--outDir', distDemoDir], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        VITE_USE_FIREBASE_EMULATORS: 'true',
        VITE_HIDE_EMULATOR_BADGE: 'true',
      },
      stdio: 'pipe',
    })

    const started = await startStaticServer(distDemoDir)
    staticServer = started.server
    const appUrl = started.url
    console.log(`[Demo] Static server ready at ${appUrl}`)

    const commonArgs = [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
    ]

    console.log('[Demo] Launching synchronized Laptop (1160x860) and Mobile (430x860) contexts…')
    hostContext = await chromium.launchPersistentContext(hostProfileDir, {
      executablePath: CHROMIUM_PATH,
      headless: true,
      viewport: { width: 1160, height: 860 },
      deviceScaleFactor: 1,
      recordVideo: {
        dir: hostVideoDir,
        size: { width: 1160, height: 860 },
      },
      args: commonArgs,
    })

    const hostRecordStartMs = performance.now()
    const hostPage = hostContext.pages()[0] ?? (await hostContext.newPage())
    const hostVideo = hostPage.video()
    hostPage.on('pageerror', (err) => console.error('[Host pageerror]', err))

    guestContext = await chromium.launchPersistentContext(guestProfileDir, {
      executablePath: CHROMIUM_PATH,
      headless: true,
      acceptDownloads: true,
      viewport: { width: 430, height: 860 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      recordVideo: {
        dir: guestVideoDir,
        size: { width: 430, height: 860 },
      },
      args: commonArgs,
    })

    // Emulate real mobile browser (no desktop showSaveFilePicker) + subtle top safe-area inset for Dynamic Island
    await guestContext.addInitScript(() => {
      try {
        delete window.showSaveFilePicker
      } catch {
        // ignore
      }
      window.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.textContent = 'body { padding-top: 14px; padding-bottom: 12px; }'
        document.head.appendChild(style)
      })
    })

    const guestRecordStartMs = performance.now()
    const guestPage = guestContext.pages()[0] ?? (await guestContext.newPage())
    const guestVideo = guestPage.video()
    guestPage.on('pageerror', (err) => console.error('[Guest pageerror]', err))
    guestPage.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        console.error(`[Guest console.${msg.type()}] ${msg.text()}`)
      }
    })
    guestPage.on('requestfailed', (req) => {
      console.error(`[Guest requestfailed] ${req.url()} ${req.failure()?.errorText}`)
    })

    // Navigate both screens; wait for Laptop to show its room code and Mobile to render the Join input
    await Promise.all([
      hostPage.goto(appUrl, { waitUntil: 'domcontentloaded' }),
      guestPage.goto(appUrl, { waitUntil: 'domcontentloaded' }),
    ])

    await Promise.all([
      hostPage.waitForFunction(
        () => {
          const code =
            document
              .querySelector('[data-testid="room-code-display"]')
              ?.getAttribute('data-room-code') ?? ''
          return /^[0-9]{6}$/.test(code)
        },
        undefined,
        { timeout: 25000 },
      ),
      guestPage.waitForFunction(
        () => {
          const code =
            document
              .querySelector('[data-testid="room-code-display"]')
              ?.getAttribute('data-room-code') ?? ''
          return /^[0-9]{6}$/.test(code)
        },
        undefined,
        { timeout: 25000 },
      ).catch(async (err) => {
        const txt = await guestPage.evaluate(() => document.body?.innerText ?? '(empty)').catch(() => '(err)')
        console.error('[Demo] Guest page text on timeout:\n' + txt)
        throw err
      }),
    ])

    // Synchronized t = 0.0s mark (both apps loaded cleanly, Laptop showing 6-digit room code + QR)
    const syncStartMs = performance.now()
    const elapsedSec = () => (performance.now() - syncStartMs) / 1000
    const waitUntilSec = async (targetSec) => {
      const remaining = targetSec * 1000 - (performance.now() - syncStartMs)
      if (remaining > 0) {
        await sleep(remaining)
      }
    }

    const roomCode = await hostPage
      .locator('[data-testid="room-code-display"]')
      .getAttribute('data-room-code')
    console.log(`[Demo] t=0.0s — Synced start. Laptop room code: ${roomCode}`)

    // === 0–5s: Open & Room Code ===
    await waitUntilSec(2.8)
    await smoothScrollTo(guestPage, '[data-testid="join-code-input"]')
    await waitUntilSec(4.6)

    // === 5–10s: Pairing ===
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Typing room code on Mobile…`)
    const joinInput = guestPage.locator('[data-testid="join-code-input"]')
    await joinInput.click()
    await sleep(300)
    await joinInput.pressSequentially(roomCode, { delay: 120 })

    await Promise.all([
      hostPage.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="connection-status"]')
            ?.textContent?.includes('Connected'),
        undefined,
        { timeout: 15000 },
      ),
      guestPage.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="connection-status"]')
            ?.textContent?.includes('Connected'),
        undefined,
        { timeout: 15000 },
      ),
    ])

    await Promise.all([
      hostPage.waitForSelector('[data-testid="route-badge"]', { timeout: 5000 }).catch(() => {}),
      guestPage.waitForSelector('[data-testid="route-badge"]', { timeout: 5000 }).catch(() => {}),
    ])
    await smoothScrollTop(guestPage)
    await smoothScrollTop(hostPage)
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Connected! Holding briefly…`)
    await waitUntilSec(9.8)

    // === 10–21s: Live File Transfer ===
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Laptop selecting ${DUMMY_FILE_NAME}…`)
    await hostPage.locator('[data-testid="file-input"]').setInputFiles(dummyFilePath)

    await guestPage.waitForSelector('[data-testid="accept-opfs-btn"]', { timeout: 10000 })
    await smoothScrollTo(guestPage, '[data-testid="transfer-item-receive"]')
    await smoothScrollTo(hostPage, '[data-testid="transfer-item-send"]')

    // Pause ~1.1s so the incoming transfer prompt is readable before tapping Accept
    await sleep(1100)
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Mobile tapping Accept…`)
    await guestPage.locator('[data-testid="accept-opfs-btn"]').click()

    const txPoll = setInterval(async () => {
      try {
        const hs = await hostPage.locator('[data-testid="transfer-item-send"]').first().textContent()
        const gs = await guestPage.locator('[data-testid="transfer-item-receive"]').first().textContent()
        console.log(`[Demo tx] host="${hs?.replace(/\s+/g, ' ').trim()}" | guest="${gs?.replace(/\s+/g, ' ').trim()}"`)
      } catch {
        // ignore
      }
    }, 3000)

    try {
      await Promise.all([
        hostPage.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="transfer-item-send"]')
              ?.getAttribute('data-transfer-status') === 'completed',
          undefined,
          { timeout: 30000 },
        ),
        guestPage.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="transfer-item-receive"]')
              ?.getAttribute('data-transfer-status') === 'completed',
          undefined,
          { timeout: 30000 },
        ),
      ])
    } finally {
      clearInterval(txPoll)
    }
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Transfer completed!`)

    // Pause briefly to show completed state, then trigger Save on Mobile
    await sleep(600)
    const downloadPromise = guestPage.waitForEvent('download', { timeout: 10000 }).catch(() => null)
    await guestPage.locator('[data-testid="save-file-btn"]').click()
    await downloadPromise
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Triggered Save on Mobile.`)
    await waitUntilSec(Math.max(elapsedSec() + 0.4, 20.5))

    // === 21–27s: Quick Clipboard / Link Share ===
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Opening Quick Clipboard on both screens…`)
    await guestPage.locator('[data-testid="clipboard-toggle"]').click()
    await hostPage.locator('[data-testid="clipboard-toggle"]').click()
    await sleep(300)
    await smoothScrollTo(guestPage, '[data-testid="clipboard-input"]')
    await smoothScrollTo(hostPage, '[data-testid="clipboard-input"]')
    await sleep(350)

    const demoLink = 'https://fastdrop.app/docs/lan-transfer'
    const guestClipInput = guestPage.locator('[data-testid="clipboard-input"]')
    await guestClipInput.click()
    await guestClipInput.pressSequentially(demoLink, { delay: 42 })
    await sleep(250)
    await guestPage.locator('[data-testid="clipboard-send-btn"]').click()

    await hostPage.waitForFunction(
      (txt) =>
        document
          .querySelector('[data-testid="clipboard-list"]')
          ?.textContent?.includes(txt),
      demoLink,
      { timeout: 8000 },
    )
    await smoothScrollTo(hostPage, '[data-testid="clipboard-list"]')
    await sleep(750)
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Laptop clicking Copy on received link…`)
    await hostPage.locator('[data-testid="clipboard-copy-btn"]').first().click()
    await sleep(800)

    // === 27–30s: Outro hold ===
    const targetEndSec = Math.min(29.0, Math.max(27.5, elapsedSec() + 1.3))
    console.log(`[Demo] t=${elapsedSec().toFixed(1)}s — Holding clean outro until ${targetEndSec.toFixed(1)}s…`)
    await waitUntilSec(targetEndSec)

    const finalDurationSec = Math.min(29.5, elapsedSec())
    const hostTrimStart = Math.max(0, (syncStartMs - hostRecordStartMs) / 1000)
    const guestTrimStart = Math.max(0, (syncStartMs - guestRecordStartMs) / 1000)

    const hostWebmPath = await hostVideo?.path()
    const guestWebmPath = await guestVideo?.path()
    await hostContext.close()
    hostContext = null
    await guestContext.close()
    guestContext = null

    if (!hostWebmPath || !guestWebmPath || !existsSync(hostWebmPath) || !existsSync(guestWebmPath)) {
      throw new Error('Playwright failed to produce both .webm recordings.')
    }

    console.log('[Demo] Generating transparent 1920x1080 hardware device mockup overlay.png…')
    await generateDeviceOverlayPng(overlayPngPath)

    const hostRawDur = getMediaDurationSec(hostWebmPath)
    const guestRawDur = getMediaDurationSec(guestWebmPath)
    const usableDuration = Math.min(
      finalDurationSec,
      Math.max(1, hostRawDur - hostTrimStart),
      Math.max(1, guestRawDur - guestTrimStart),
    )
    const fadeStart = Math.max(0, usableDuration - 0.5)

    console.log(
      `[Demo] Compositing 1920x1080 device-framed MP4 (duration=${usableDuration.toFixed(2)}s, hostTrim=${hostTrimStart.toFixed(2)}s, guestTrim=${guestTrimStart.toFixed(2)}s)…`,
    )

    // Layer stack:
    // 1. Dark base canvas (behind transparent cutouts)
    // 2. Laptop video scaled cleanly into MacBook screen cutout (1080x800 @ 128,164)
    // 3. Mobile video scaled cleanly into Smartphone rounded cutout (410x820 @ 1395,164)
    // 4. Transparent 1920x1080 hardware device mockup PNG overlay on top (masks rounded corners + renders studio backdrop, bezels, base, Dynamic Island, home indicator, title, and labels)
    // 5. Smooth 0.5s fade-out at end
    const filterComplex = [
      `color=c=#09090b:s=${CANVAS_W}x${CANVAS_H}:r=30:d=${usableDuration.toFixed(3)}[base]`,
      `[0:v]fps=30,scale=${LAPTOP_W}:${LAPTOP_H}:flags=lanczos,setpts=PTS-STARTPTS[left]`,
      `[1:v]fps=30,scale=${MOBILE_W}:${MOBILE_H}:flags=lanczos,setpts=PTS-STARTPTS[right]`,
      `[base][left]overlay=${LAPTOP_X}:${LAPTOP_Y}:shortest=1[stage1]`,
      `[stage1][right]overlay=${MOBILE_X}:${MOBILE_Y}:shortest=1[stage2]`,
      `[stage2][2:v]overlay=0:0:shortest=1[comp]`,
      `[comp]fade=t=out:st=${fadeStart.toFixed(3)}:d=0.5,format=yuv420p[outv]`,
    ].join(';')

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-ss',
        hostTrimStart.toFixed(3),
        '-t',
        usableDuration.toFixed(3),
        '-i',
        hostWebmPath,
        '-ss',
        guestTrimStart.toFixed(3),
        '-t',
        usableDuration.toFixed(3),
        '-i',
        guestWebmPath,
        '-loop',
        '1',
        '-t',
        usableDuration.toFixed(3),
        '-i',
        overlayPngPath,
        '-filter_complex',
        filterComplex,
        '-map',
        '[outv]',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '30',
        '-movflags',
        '+faststart',
        '-an',
        OUTPUT_VIDEO,
      ],
      { stdio: 'inherit' },
    )

    console.log(`[Demo] Rendered ${OUTPUT_VIDEO}`)

    // Verify final MP4 using ffprobe
    const probeJson = execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,pix_fmt,avg_frame_rate:format=duration,size',
        '-of',
        'json',
        OUTPUT_VIDEO,
      ],
      { encoding: 'utf8' },
    )
    console.log('[Demo] ffprobe verification:\n' + probeJson)
  } finally {
    if (hostContext) await hostContext.close().catch(() => {})
    if (guestContext) await guestContext.close().catch(() => {})
    if (staticServer) staticServer.close()
    rmSync(workDir, { recursive: true, force: true })
    rmSync(baseTmp, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('[Demo] Failed:', err)
  process.exit(1)
})
