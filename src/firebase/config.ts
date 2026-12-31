import { initializeApp, getApps, type FirebaseApp, type FirebaseOptions } from 'firebase/app'
import {
  browserLocalPersistence,
  connectAuthEmulator,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  signInAnonymously,
  type Auth,
} from 'firebase/auth'
import {
  getDatabase,
  connectDatabaseEmulator,
  type Database,
} from 'firebase/database'

export interface FirebaseServices {
  app: FirebaseApp
  auth: Auth
  db: Database
  usingEmulators: boolean
}

let cachedServices: FirebaseServices | null = null
let emulatorsConnected = false

function isEmulatorMode(): boolean {
  return import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true'
}

function getEmulatorHost(): string {
  const configured = import.meta.env.VITE_FIREBASE_EMULATOR_HOST
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim()
  }
  if (typeof window !== 'undefined' && window.location.hostname) {
    return window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname
  }
  return '127.0.0.1'
}

function buildFirebaseConfig(useEmulators: boolean): FirebaseOptions {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY
  const authDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN
  const databaseURL = import.meta.env.VITE_FIREBASE_DATABASE_URL
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID
  const storageBucket = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET
  const messagingSenderId = import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID
  const appId = import.meta.env.VITE_FIREBASE_APP_ID

  if (useEmulators) {
    const resolvedProjectId = projectId || 'demo-fastdrop'
    const host = getEmulatorHost()
    return {
      apiKey: apiKey || 'demo-fastdrop-api-key',
      authDomain: authDomain || `${resolvedProjectId}.firebaseapp.com`,
      databaseURL:
        databaseURL || `http://${host}:9000/?ns=${resolvedProjectId}-default-rtdb`,
      projectId: resolvedProjectId,
      storageBucket: storageBucket || `${resolvedProjectId}.appspot.com`,
      messagingSenderId: messagingSenderId || '000000000000',
      appId: appId || '1:000000000000:web:0000000000000000000000',
    }
  }

  const missing: string[] = []
  if (!apiKey) missing.push('VITE_FIREBASE_API_KEY')
  if (!databaseURL) missing.push('VITE_FIREBASE_DATABASE_URL')
  if (!projectId) missing.push('VITE_FIREBASE_PROJECT_ID')
  if (!appId) missing.push('VITE_FIREBASE_APP_ID')

  if (missing.length > 0) {
    throw new Error(
      `Missing Firebase configuration (${missing.join(', ')}). Copy .env.example to .env.local and add your Firebase Web App credentials, or set VITE_USE_FIREBASE_EMULATORS=true for local development.`,
    )
  }

  return {
    apiKey,
    authDomain,
    databaseURL,
    projectId,
    storageBucket,
    messagingSenderId,
    appId,
  }
}

export function getFirebaseServices(): FirebaseServices {
  if (cachedServices) {
    return cachedServices
  }

  const usingEmulators = isEmulatorMode()
  const config = buildFirebaseConfig(usingEmulators)
  const existingApps = getApps()
  const app = existingApps.length > 0 && existingApps[0] ? existingApps[0] : initializeApp(config)
  // Use initializeAuth without popupRedirectResolver so mobile browsers never block
  // Anonymous Auth waiting for external https://apis.google.com/js/api.js scripts.
  let auth: Auth
  try {
    auth = initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    })
  } catch {
    auth = getAuth(app)
  }
  const db = getDatabase(app)

  if (usingEmulators && !emulatorsConnected) {
    const host = getEmulatorHost()
    connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true })
    connectDatabaseEmulator(db, host, 9000)
    emulatorsConnected = true
  }

  cachedServices = { app, auth, db, usingEmulators }
  return cachedServices
}

let pendingAuthPromise: Promise<string> | null = null

export async function ensureAnonymousAuth(auth: Auth): Promise<string> {
  if (auth.currentUser) {
    return auth.currentUser.uid
  }
  if (!pendingAuthPromise) {
    pendingAuthPromise = signInAnonymously(auth)
      .then((credential) => credential.user.uid)
      .finally(() => {
        pendingAuthPromise = null
      })
  }
  return pendingAuthPromise
}
