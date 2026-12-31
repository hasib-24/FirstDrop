# FastDrop — Work Progress & Resume Guide

**Last Updated:** 2026-12-30  
**Project Directory:** `/home/hasibcucse/Desktop/FirstDrop`  
**Current State:** MVP + Dark/Bright theme toggle complete, type-checked, built, linted, rules-tested, and E2E-verified locally via Firebase Emulators.

---

## 1. Completed Work

### Architecture & Configuration
- Scaffolded Vite + React + strict TypeScript (zero `any`) + Tailwind CSS v4 app ([package.json](package.json), [tsconfig.app.json](tsconfig.app.json), [vite.config.ts](vite.config.ts)).
- Added Firebase Spark-plan deployment & emulator configuration:
  - [firebase.json](firebase.json) (Hosting SPA rewrite, caching headers, database rules, Auth/RTDB/UI emulators)
  - [.firebaserc](.firebaserc) (defaults to `demo-fastdrop` for emulator use)
  - [.env.example](.env.example) (all `VITE_FIREBASE_*` variables + `VITE_USE_FIREBASE_EMULATORS`)
  - [database.rules.json](database.rules.json) (strict auth-only rules, room listing disabled, 6-digit code check, max 2 peers, 30-min expiration & host overwrite, role-locked SDP/candidate writes, type/size validation, blocks clipboard/fileData writes)

### Signaling & Native WebRTC Engine
- [src/firebase/config.ts](src/firebase/config.ts): Modular Firebase v12 Web SDK with Anonymous Auth and automatic Emulator wiring when `VITE_USE_FIREBASE_EMULATORS=true`.
- [src/firebase/signaling.ts](src/firebase/signaling.ts): Transactional room creation with collision retry, `onDisconnect().remove()`, transactional `guestUid` claiming, ICE restart SDP generation tracking, and `.info/connected` signaling monitoring.
- [src/webrtc/peerManager.ts](src/webrtc/peerManager.ts) & [src/webrtc/stats.ts](src/webrtc/stats.ts): Native `RTCPeerConnection` + ordered `RTCDataChannel` (`arraybuffer`), public STUN servers, automatic ICE restart reusing the same room, active P2P continuity when signaling drops, and `pc.getStats()` path badge (`Local LAN P2P` vs `Direct P2P`, handling mDNS `.local` / private IPs without misclassifying `prflx`).

### High-Throughput File Transfer & OPFS Streaming
- [src/transfer/protocol.ts](src/transfer/protocol.ts): Collision-free JSON control protocol (`hello`, `meta`, `accept`, `decline`, `ack`, `eof`, `cancel`, `clipboard`) + 8-byte binary chunk framing + dynamic `pc.sctp?.maxMessageSize` chunk negotiation (`64 KB` safe cross-browser default, `128 KB` when both peers support it).
- [src/transfer/opfs.ts](src/transfer/opfs.ts) & [src/transfer/opfsSyncWorker.ts](src/transfer/opfsSyncWorker.ts):
  - 4-tier receiver storage: `showSaveFilePicker` (direct-to-disk, skips OPFS) → OPFS `createWritable()` with 2 MB write coalescing → Dedicated Worker `createSyncAccessHandle()` fallback (Safari/Firefox) → in-memory Blob fallback with `> 500 MB` warning.
  - Sequential async write queue, immediate partial OPFS cleanup on cancel, and Web Locks (`navigator.locks`) multi-tab-safe OPFS cleanup on **next page load only** (never immediately after clicking Save).
- [src/transfer/transferEngine.ts](src/transfer/transferEngine.ts): Dual backpressure (`MAX_BUFFERED_AMOUNT = 4 MB`, `bufferedAmountLowThreshold = 1 MB` + fallback timer, and receiver disk-write cumulative `ack` window capped at `32 MB` un-acked), explicit receiver **Accept** before any bytes are sent, bidirectional multi-file queue, rolling 1-second speed/ETA telemetry, `120 ms` throttled UI updates, and Quick Clipboard over DataChannel.
- [src/utils/wakeLock.ts](src/utils/wakeLock.ts) & [src/utils/format.ts](src/utils/format.ts): Screen Wake Lock during active transfers (re-acquired on `visibilitychange`) + formatting utilities.

### UI & Theme Toggle
- Single-page mobile-first UI in [src/App.tsx](src/App.tsx), [src/components/StatusHeader.tsx](src/components/StatusHeader.tsx), [src/components/PairingCard.tsx](src/components/PairingCard.tsx), [src/components/TransferQueue.tsx](src/components/TransferQueue.tsx), and [src/components/QuickClipboard.tsx](src/components/QuickClipboard.tsx).
- Added **Dark / Bright theme toggle icon button** (`Sun` / `Moon`) in [src/components/StatusHeader.tsx](src/components/StatusHeader.tsx) with Tailwind v4 class-based dark variant (`@custom-variant dark` in [src/index.css](src/index.css)), `localStorage` persistence (`fastdrop-theme`), and pre-paint init script in [index.html](index.html).

---

## 2. Verification Completed

| Check | Command | Result |
| --- | --- | --- |
| Strict TypeScript | `npm run typecheck` | Passed (0 errors, 0 `any` in `src/` & `tests/`) |
| Production Build | `npm run build` | Passed (`dist/` built cleanly) |
| Linter | `npm run lint` | Passed (0 warnings, 0 errors across 21 files) |
| Protocol & ICE Unit Tests | `npm run test:unit` | Passed (6/6 in [tests/protocol.stats.test.ts](tests/protocol.stats.test.ts)) |
| Firebase Security Rules Tests | `npm run test:rules` | Passed (5/5 in [tests/signaling.rules.test.ts](tests/signaling.rules.test.ts) via RTDB Emulator) |
| Localhost E2E (2 persistent Chromium contexts) | `scripts/e2e-verify.mjs` | Passed: room pairing, `Local LAN P2P`, Quick Clipboard, pre-Accept zero-byte gate, 50 MB OPFS transfer (`4.8 MB/s` avg / `8.4 MB/s` peak on localhost loopback only — not real Wi-Fi), exact SHA-256 match, Save download + post-Save retention, multi-tab Web Lock protection, next-page-load OPFS cleanup |
| Dark / Bright Theme Toggle | Headless Chromium check on `:5173` | Passed: dark → bright → reload persistence → dark verified |

---

## 3. How to Restart Work from This Point

### Option A: Local Development with Firebase Emulators (No Cloud Setup Needed)
Terminal 1 — start Auth (`:9099`), RTDB (`:9000`), and Emulator UI (`:4000`):
```bash
npm run emulators
```
Terminal 2 — start Vite dev server (`http://localhost:5173/`):
```bash
npm run dev:emulators
```
Open `http://localhost:5173/` in two separate browser profiles/windows to pair and test locally.

### Option B: Connect Real Firebase Project (Required for Phone ↔ Laptop Testing)
1. In Firebase Console (Spark no-cost plan): enable **Anonymous Authentication** and create a **Realtime Database**.
2. Copy `.env.example` to `.env.local` and fill in all `VITE_FIREBASE_*` values (keep `VITE_USE_FIREBASE_EMULATORS=false`).
3. Run `npm run dev` (or deploy to Firebase Hosting so mobile browsers get HTTPS for WebRTC/Wake Lock/Clipboard).

### Useful Verification & Deploy Commands
```bash
npm run typecheck && npm run build && npm run lint
npm run test:unit
npm run test:rules
npx firebase login && npx firebase use --add
npx firebase deploy --only hosting,database
```

---

## 4. Next Steps (Pending / Manual)

1. **Create `.env.local`** with real Firebase project credentials (not created yet).
2. **Deploy to Firebase Hosting + Realtime Database rules** (`npx firebase deploy --only hosting,database`) so mobile devices can access FastDrop over HTTPS.
3. **Run manual real-device Wi-Fi / Hotspot tests** (see full checklist in [README.md](README.md)):
   - Android Chrome ↔ Desktop Chrome/Firefox on 5 GHz Wi-Fi & 5 GHz Mobile Hotspot (verify 1 GB transfer speed `>= 8.5 MB/s`, target `20–50+ MB/s`, Wake Lock, and SHA-256 match).
   - iOS Safari ↔ Desktop Chrome/Firefox (verify OPFS Worker `createSyncAccessHandle()` path, mDNS `.local` LAN detection, Save download, and Quick Clipboard).
   - Desktop Firefox ↔ Desktop Chrome (verify chunk negotiation, mid-transfer Cancel cleanup, and ICE restart on brief Wi-Fi drop).
