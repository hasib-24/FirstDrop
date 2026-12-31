# FastDrop (HighSpeedDrop)

**Live App:** [https://highspeeddrop.netlify.app/](https://highspeeddrop.netlify.app/)

Ultra-fast, bidirectional local network (LAN / Wi-Fi / Hotspot) peer-to-peer file transfer between mobile and laptop browsers — no USB cable, no app install, no server upload. Built with native WebRTC DataChannels, OPFS disk streaming, and instant Quick Clipboard.

## Key Architecture

- **Frontend:** Single-page Vite + React + strict TypeScript + Tailwind CSS dark-mode app.
- **Signaling Only (Firebase Spark No-Cost Plan):** Uses Firebase Anonymous Auth and Firebase Realtime Database strictly for 6-digit room pairing, SDP offers/answers, and ICE candidates. File bytes and Quick Clipboard text **never** touch Firebase.
- **Native WebRTC P2P (LAN-First):** Native `RTCPeerConnection` + ordered `RTCDataChannel` (`arraybuffer`) with DTLS encryption, STUN fallback, automatic ICE restart on temporary network glitches (reusing the same room), and live `pc.getStats()` inspection (`Local LAN P2P` vs `Direct P2P`).
- **Crash-Free 1 GB+ Transfers:**
  - Dynamic SCTP chunk sizing (`64 KB` cross-browser default, stepping up to `128 KB` when both peers support it).
  - Dual backpressure: sender SCTP `bufferedAmount` (`4 MB` high-water / `1 MB` `bufferedamountlow` resume with fallback timer) + receiver cumulative disk-write `ack` window (`32 MB` max un-acked).
  - Receiver must explicitly tap **Accept** before any file bytes are transmitted.
  - Streams straight to disk via `showSaveFilePicker` (where available, skipping OPFS to avoid 2x storage), or OPFS (`navigator.storage.getDirectory()` → `createWritable()`, with a Dedicated Worker `createSyncAccessHandle()` fallback for Safari/Firefox), and in-memory Blob fallback with a `> 500 MB` warning only if OPFS is unavailable.
  - Multi-tab-safe OPFS cleanup via Web Locks (`navigator.locks`) on the **next page load only** (never immediately after clicking Save).

---

## 1. Firebase Console Setup (Spark No-Cost Plan)

No Blaze plan or Cloud Functions are required.

1. Open [Firebase Console](https://console.firebase.google.com/) and create a project (or select an existing one).
2. **Register a Web App:** Project Settings → Your apps → Add Web App → copy the `firebaseConfig` values.
3. **Enable Anonymous Authentication:**
   - Build → Authentication → Get Started → Sign-in method → enable **Anonymous**.
4. **Create Realtime Database:**
   - Build → Realtime Database → Create Database → choose a region close to you → start in **Locked mode** (we will deploy `database.rules.json`).
   - Copy the database URL (e.g. `https://<project-id>-default-rtdb.firebaseio.com`).
5. **Configure Environment Variables:**
   ```bash
   cp .env.example .env.local
   ```
   Fill in every `VITE_FIREBASE_*` variable in `.env.local` (including `VITE_FIREBASE_DATABASE_URL`) and keep `VITE_USE_FIREBASE_EMULATORS=false` for production.

---

## 2. Local Development with the Firebase Emulator Suite

Requires Node.js 20+ and Java 17+ (for the Realtime Database Emulator).

```bash
npm install
```

1. **Start Firebase Emulators (Auth + Realtime Database):**
   ```bash
   npm run emulators
   ```
2. **Start Vite Dev Server in Emulator Mode (second terminal):**
   ```bash
   VITE_USE_FIREBASE_EMULATORS=true npm run dev
   ```
3. Open `http://localhost:5173` in two browser windows (or persistent profiles) to pair and test locally.

### Running Tests

- **Protocol & ICE classification unit tests:**
  ```bash
  npm run test:unit
  ```
- **Firebase Security Rules & room lifecycle tests** (runs against the RTDB Emulator):
  ```bash
  npm run test:rules
  ```
- **Type-check & production build:**
  ```bash
  npm run typecheck && npm run build
  ```

---

## 3. Deploy to Firebase Hosting

1. Log in and select your Firebase project:
   ```bash
   npx firebase login
   npx firebase use --add
   ```
2. Build and deploy Hosting + strict Realtime Database rules:
   ```bash
   npm run build
   npx firebase deploy --only hosting,database
   ```

`firebase.json` is pre-configured with SPA rewrites (`** → /index.html`), static asset caching, and `database.rules.json` (which requires authentication, blocks room listing, restricts reads/writes to the host and claimed guest, allows overwriting expired rooms older than 30 minutes, and validates all field types and sizes).

---

## 4. Peak Speed Tips (5 GHz Wi-Fi / Hotspot)

To saturate local Wi-Fi at **20–50+ MB/s** (transferring 1 GB in under 1–2 minutes):

- Connect both your phone and laptop to the **same 5 GHz Wi-Fi band** (avoid 2.4 GHz, which caps near 5–10 MB/s in real conditions).
- If no 5 GHz router is available, enable a **5 GHz Mobile Hotspot** on your phone and connect your laptop directly to it — FastDrop will negotiate a `Local LAN P2P` path directly over the hotspot subnet with zero internet upload usage.
- Keep FastDrop in the **foreground** on mobile during transfers (Screen Wake Lock is automatically requested, though OS battery-saver modes can override it).

---

## 5. Manual Cross-Device Verification Checklist

Localhost E2E tests validate signaling, WebRTC framing, integrity, and OPFS cleanup, but **do not measure real Wi-Fi speeds**. Before releasing, verify on real devices over 5 GHz Wi-Fi / Hotspot:

1. **Android Chrome ↔ Desktop Chrome / Firefox (5 GHz Wi-Fi & 5 GHz Hotspot):**
   - Scan QR code from Android camera → verify automatic pairing and `Local LAN P2P` badge.
   - Transfer a 1 GB video/archive in both directions; confirm sustained speed ≥ 8.5 MB/s (target 20–50+ MB/s), no tab crash, Wake Lock active, and SHA-256 checksum match.
   - Tap **Save** on Android Chrome → confirm downloaded file completes without truncation; reload page and confirm OPFS temp file is cleaned up.
   - Toggle Wi-Fi off/on briefly (or switch AP) to confirm automatic ICE restart recovers or cleanly errors mid-transfer without leaving partial OPFS files on cancel.
2. **iOS Safari ↔ Desktop Chrome / Firefox:**
   - Scan QR code → pair and verify `Local LAN P2P` (mDNS `.local` / `prflx` handling).
   - Accept an incoming file (uses OPFS Dedicated Worker `createSyncAccessHandle()` fallback since Safari omits main-thread `createWritable()`), verify streaming throughput and final **Save** download.
   - Verify Quick Clipboard / Link Share sends URLs bidirectionally with 1-click Copy.
3. **Desktop Firefox ↔ Desktop Chrome:**
   - Verify SCTP chunk size negotiation (64 KB cross-browser safe default or 128 KB when both support it) with zero `RTCDataChannel` message-size errors.
   - Test **Cancel** mid-transfer from both sender and receiver and confirm partial OPFS file is immediately removed.
   - Open two FastDrop tabs in the same browser profile, stage a completed OPFS file in Tab 1, reload Tab 2, and confirm Tab 2 does **not** delete Tab 1's active OPFS file (protected by Web Locks).
