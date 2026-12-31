import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const APP_URL = process.env.E2E_APP_URL ?? 'http://127.0.0.1:5173'
const CHROMIUM_PATH = process.env.CHROMIUM_PATH ?? '/snap/bin/chromium'
const TEST_FILE_SIZE_MB = Number(process.env.E2E_FILE_MB ?? '20')

function assert(condition, message) {
  if (!condition) {
    throw new Error(`E2E Assertion Failed: ${message}`)
  }
}

async function listOpfsTempFiles(page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const files = []
    for await (const [name, handle] of root.entries()) {
      if (handle.kind === 'file' && name.startsWith('fastdrop_tmp_')) {
        const f = await handle.getFile()
        files.push({ name, size: f.size })
      }
    }
    return files
  })
}

async function sha256OfOpfsFile(page, fileName) {
  return page.evaluate(async (targetName) => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle(targetName)
    const file = await handle.getFile()
    const buf = await file.arrayBuffer()
    const hashBuffer = await crypto.subtle.digest('SHA-256', buf)
    const bytes = Array.from(new Uint8Array(hashBuffer))
    return {
      size: file.size,
      sha256: bytes.map((b) => b.toString(16).padStart(2, '0')).join(''),
    }
  }, fileName)
}

async function main() {
  // Use a non-hidden temp dir under $HOME so Snap-confined Chromium can both write its persistent profile and read input files
  const baseTmp = join(process.cwd(), 'e2e-tmp-run')
  mkdirSync(baseTmp, { recursive: true })
  const workDir = mkdtempSync(join(baseTmp, 'run-'))
  const hostProfileDir = join(workDir, 'host-profile')
  const guestProfileDir = join(workDir, 'guest-profile')
  const testFilePath = join(workDir, `fastdrop-test-${TEST_FILE_SIZE_MB}mb.bin`)

  console.log(`[E2E] Generating ${TEST_FILE_SIZE_MB} MB binary test file…`)
  const payload = randomBytes(TEST_FILE_SIZE_MB * 1024 * 1024)
  writeFileSync(testFilePath, payload)
  const expectedSha256 = createHash('sha256').update(payload).digest('hex')
  const expectedBytes = payload.byteLength
  console.log(`[E2E] Source file: ${expectedBytes} bytes, SHA-256=${expectedSha256}`)

  let hostContext = null
  let guestContext = null

  try {
    const launchOpts = {
      executablePath: CHROMIUM_PATH,
      headless: true,
      acceptDownloads: true,
      args: [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
      ],
    }

    // Two PERSISTENT browser contexts (not incognito, so OPFS writes to real disk)
    hostContext = await chromium.launchPersistentContext(hostProfileDir, launchOpts)
    guestContext = await chromium.launchPersistentContext(guestProfileDir, launchOpts)

    const hostPage = hostContext.pages()[0] ?? (await hostContext.newPage())
    const guestPage = guestContext.pages()[0] ?? (await guestContext.newPage())

    hostPage.on('pageerror', (err) => console.error('[Host pageerror]', err))
    guestPage.on('pageerror', (err) => console.error('[Guest pageerror]', err))
    hostPage.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[Host console.error]', msg.text())
    })
    guestPage.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[Guest console.error]', msg.text())
    })

    console.log(`[E2E] Opening host & guest at ${APP_URL}…`)
    await hostPage.goto(APP_URL, { waitUntil: 'networkidle' })
    await guestPage.goto(APP_URL, { waitUntil: 'networkidle' })

    // Wait for host room code
    await hostPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="room-code-display"]')
      const code = el?.getAttribute('data-room-code') ?? ''
      return /^[0-9]{6}$/.test(code)
    }, { timeout: 15000 })

    const roomCode = await hostPage
      .locator('[data-testid="room-code-display"]')
      .getAttribute('data-room-code')
    assert(roomCode && /^[0-9]{6}$/.test(roomCode), `Expected 6-digit room code, got ${roomCode}`)
    console.log(`[E2E] Host created room ${roomCode}`)

    // Guest joins via room code input
    await guestPage.locator('[data-testid="join-code-input"]').fill(roomCode)

    // Wait for both peers to connect
    await Promise.all([
      hostPage.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="connection-status"]')
            ?.textContent?.includes('Connected'),
        { timeout: 20000 },
      ),
      guestPage.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="connection-status"]')
            ?.textContent?.includes('Connected'),
        { timeout: 20000 },
      ),
    ])

    await Promise.all([
      hostPage.waitForSelector('[data-testid="route-badge"]', { timeout: 10000 }),
      guestPage.waitForSelector('[data-testid="route-badge"]', { timeout: 10000 }),
    ])

    const hostRouteEl = hostPage.locator('[data-testid="route-badge"]')
    const guestRouteEl = guestPage.locator('[data-testid="route-badge"]')
    const hostRoute = await hostRouteEl.textContent()
    const guestRoute = await guestRouteEl.textContent()
    const hostTitle = await hostRouteEl.getAttribute('title')
    const guestTitle = await guestRouteEl.getAttribute('title')
    console.log(`[E2E] Paired! Host route="${hostRoute?.trim()}" [${hostTitle}], Guest route="${guestRoute?.trim()}" [${guestTitle}]`)
    assert(
      hostRoute?.includes('Local LAN P2P') || guestRoute?.includes('Local LAN P2P'),
      `Expected Local LAN P2P badge on localhost, got host="${hostRoute}" guest="${guestRoute}"`,
    )

    // Test Quick Clipboard over DataChannel
    await hostPage.locator('[data-testid="clipboard-toggle"]').click()
    await guestPage.locator('[data-testid="clipboard-toggle"]').click()
    const testClipText = 'https://fastdrop.local/test-link-42'
    await hostPage.locator('[data-testid="clipboard-input"]').fill(testClipText)
    await hostPage.locator('[data-testid="clipboard-send-btn"]').click()
    await guestPage.waitForFunction(
      (txt) =>
        document
          .querySelector('[data-testid="clipboard-list"]')
          ?.textContent?.includes(txt),
      testClipText,
      { timeout: 10000 },
    )
    console.log('[E2E] Quick Clipboard link sync verified over DataChannel.')

    // Host enqueues test binary file
    await hostPage.locator('[data-testid="file-input"]').setInputFiles(testFilePath)

    // Verify receiver sees incoming transfer awaiting acceptance (zero bytes sent before Accept)
    await guestPage.waitForSelector('[data-testid="accept-opfs-btn"]', { timeout: 10000 })
    const preAcceptStatus = await hostPage
      .locator('[data-testid="transfer-item-send"]')
      .first()
      .getAttribute('data-transfer-status')
    assert(
      preAcceptStatus === 'awaiting_acceptance',
      `Expected sender status awaiting_acceptance before receiver tap, got ${preAcceptStatus}`,
    )
    console.log('[E2E] Verified zero data sent before receiver taps Accept.')

    // Receiver taps Accept (OPFS) and measure localhost transfer throughput
    const startMs = Date.now()
    await guestPage.locator('[data-testid="accept-opfs-btn"]').click()

    const pollProgress = setInterval(async () => {
      try {
        const hostText = await hostPage.locator('[data-testid="transfer-item-send"]').first().textContent()
        const hostStatus = await hostPage.locator('[data-testid="transfer-item-send"]').first().getAttribute('data-transfer-status')
        const guestText = await guestPage.locator('[data-testid="transfer-item-receive"]').first().textContent()
        const guestStatus = await guestPage.locator('[data-testid="transfer-item-receive"]').first().getAttribute('data-transfer-status')
        console.log(`[E2E progress] host(${hostStatus}): ${hostText?.replace(/\s+/g, ' ').trim()} | guest(${guestStatus}): ${guestText?.replace(/\s+/g, ' ').trim()}`)
      } catch {
        // ignore
      }
    }, 2000)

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
      clearInterval(pollProgress)
    }
    const elapsedSec = (Date.now() - startMs) / 1000
    const localhostMbps = expectedBytes / (1024 * 1024) / Math.max(elapsedSec, 0.001)
    console.log(
      `[E2E] Transfer completed in ${elapsedSec.toFixed(2)}s (${localhostMbps.toFixed(1)} MB/s — localhost loopback only, not real Wi-Fi).`,
    )

    // Verify OPFS storage backend & SHA-256 byte integrity
    const backendBadge = await guestPage
      .locator('[data-testid="storage-backend-badge"]')
      .first()
      .textContent()
    console.log(`[E2E] Receiver storage backend: ${backendBadge?.trim()}`)
    assert(
      backendBadge?.includes('OPFS Disk Stream'),
      `Expected OPFS Disk Stream backend, got "${backendBadge}"`,
    )

    const opfsBeforeSave = await listOpfsTempFiles(guestPage)
    assert(
      opfsBeforeSave.length === 1,
      `Expected 1 OPFS temp file after transfer, found ${opfsBeforeSave.length}`,
    )
    const stagedFile = opfsBeforeSave[0]
    const verified = await sha256OfOpfsFile(guestPage, stagedFile.name)
    console.log(
      `[E2E] OPFS file verified: ${stagedFile.name} (${verified.size} bytes, SHA-256=${verified.sha256})`,
    )
    assert(
      verified.size === expectedBytes,
      `Byte size mismatch: expected ${expectedBytes}, got ${verified.size}`,
    )
    assert(
      verified.sha256 === expectedSha256,
      `SHA-256 mismatch: expected ${expectedSha256}, got ${verified.sha256}`,
    )

    // Click Save button -> confirm download fires AND OPFS file is NOT deleted right after Save
    const [download] = await Promise.all([
      guestPage.waitForEvent('download', { timeout: 15000 }),
      guestPage.locator('[data-testid="save-file-btn"]').click(),
    ])
    console.log(`[E2E] Save button triggered download: ${download.suggestedFilename()}`)

    const opfsAfterSave = await listOpfsTempFiles(guestPage)
    assert(
      opfsAfterSave.length === 1,
      `OPFS file must NOT be deleted immediately after clicking Save (found ${opfsAfterSave.length})`,
    )

    // Multi-tab Web Lock check: open Tab 2 in same guest context; Tab 2's page-load cleanup must NOT delete Tab 1's active OPFS file!
    const guestTab2 = await guestContext.newPage()
    await guestTab2.goto(APP_URL, { waitUntil: 'networkidle' })
    await guestTab2.waitForTimeout(600)
    const opfsWithTwoTabs = await listOpfsTempFiles(guestTab2)
    assert(
      opfsWithTwoTabs.length === 1,
      `Second tab must NOT delete OPFS file owned by first tab (found ${opfsWithTwoTabs.length})`,
    )
    console.log('[E2E] Multi-tab Web Lock protection verified (Tab 2 preserved Tab 1 OPFS file).')

    // Close Tab 1 (releasing its Web Lock), then reload Tab 2 -> next page load MUST clean up the stale OPFS file!
    await guestPage.close()
    await guestTab2.reload({ waitUntil: 'networkidle' })
    await guestTab2.waitForFunction(
      async () => {
        const root = await navigator.storage.getDirectory()
        for await (const [name] of root.entries()) {
          if (name.startsWith('fastdrop_tmp_')) return false
        }
        return true
      },
      { timeout: 10000 },
    )
    const opfsAfterReload = await listOpfsTempFiles(guestTab2)
    assert(
      opfsAfterReload.length === 0,
      `Expected 0 OPFS temp files after next page load cleanup, found ${opfsAfterReload.length}`,
    )
    console.log('[E2E] Next-page-load OPFS cleanup verified (0 stale files remaining).')
    console.log('[E2E] ALL E2E CHECKS PASSED!')
  } finally {
    if (hostContext) await hostContext.close().catch(() => {})
    if (guestContext) await guestContext.close().catch(() => {})
    rmSync(workDir, { recursive: true, force: true })
    rmSync(join(process.cwd(), 'e2e-tmp-run'), { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
