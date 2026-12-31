import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { get, ref, remove, set, type Database } from 'firebase/database'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  ROOM_TTL_MS,
  SignalingError,
  cleanupHostRoom,
  createRoom,
  joinRoom,
  publishAnswer,
  publishIceCandidate,
  publishOffer,
} from '../src/firebase/signaling'

const PROJECT_ID = 'demo-fastdrop-rules'
const DB_URL = `http://127.0.0.1:9000/?ns=${PROJECT_ID}-default-rtdb`

let testEnv: RulesTestEnvironment

function asDb(ctx: ReturnType<RulesTestEnvironment['authenticatedContext']>): Database {
  return ctx.database(DB_URL) as unknown as Database
}

beforeAll(async () => {
  const rules = readFileSync(resolve(process.cwd(), 'database.rules.json'), 'utf8')
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: {
      host: '127.0.0.1',
      port: 9000,
      rules,
    },
  })
})

beforeEach(async () => {
  await testEnv.clearDatabase()
})

afterAll(async () => {
  await testEnv.cleanup()
})

describe('Firebase RTDB Security Rules & Signaling Lifecycle', () => {
  it('denies all unauthenticated reads and writes', async () => {
    const anon = testEnv.unauthenticatedContext()
    const db = asDb(anon)

    await assertFails(get(ref(db, 'rooms')))
    await assertFails(get(ref(db, 'rooms/123456')))
    await assertFails(
      set(ref(db, 'rooms/123456'), {
        hostUid: 'unauth',
        createdAt: Date.now(),
      }),
    )
  })

  it('prevents listing rooms and rejects non-6-digit room codes', async () => {
    const host = asDb(testEnv.authenticatedContext('host-1'))
    await assertFails(get(ref(host, 'rooms')))
    await assertFails(get(ref(host, 'rooms/abc123')))
    await assertFails(get(ref(host, 'rooms/12345')))
    await assertFails(get(ref(host, 'rooms/1234567')))
  })

  it('creates room with transaction, retries on collision, and lets one guest claim guestUid', async () => {
    const host1Db = asDb(testEnv.authenticatedContext('host-1'))
    const host2Db = asDb(testEnv.authenticatedContext('host-2'))
    const guest1Db = asDb(testEnv.authenticatedContext('guest-1'))
    const intruderDb = asDb(testEnv.authenticatedContext('intruder-1'))

    const room1 = await createRoom(host1Db, 'host-1', {
      codeGenerator: () => '111222',
    })
    expect(room1.code).toBe('111222')

    // Host 2 tries colliding code '111222' first, then falls back to '333444'
    const codes = ['111222', '333444']
    let idx = 0
    const room2 = await createRoom(host2Db, 'host-2', {
      codeGenerator: () => codes[idx++] ?? '999999',
    })
    expect(room2.code).toBe('333444')

    // Guest 1 claims room 111222
    const joined = await joinRoom(guest1Db, '111222', 'guest-1')
    expect(joined.code).toBe('111222')
    expect(joined.role).toBe('guest')

    // Intruder cannot read claimed room or overwrite guestUid
    await assertFails(get(ref(intruderDb, 'rooms/111222')))
    await assertFails(set(ref(intruderDb, 'rooms/111222/guestUid'), 'intruder-1'))

    // Intruder calling joinRoom gets ROOM_FULL
    await expect(joinRoom(intruderDb, '111222', 'intruder-1')).rejects.toMatchObject({
      name: 'SignalingError',
      code: 'ROOM_FULL',
    })

    // Host cannot join own room as guest
    await expect(joinRoom(host2Db, '333444', 'host-2')).rejects.toMatchObject({
      name: 'SignalingError',
      code: 'SELF_JOIN',
    })
  })

  it('enforces role-based signaling writes and supports ICE restart generations in the same room', async () => {
    const hostDb = asDb(testEnv.authenticatedContext('host-1'))
    const guestDb = asDb(testEnv.authenticatedContext('guest-1'))

    await createRoom(hostDb, 'host-1', { codeGenerator: () => '555666' })
    await joinRoom(guestDb, '555666', 'guest-1')

    // Host publishes offer gen 0 and candidate
    await assertSucceeds(publishOffer(hostDb, '555666', 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n', 0))
    await assertSucceeds(
      publishIceCandidate(
        hostDb,
        '555666',
        'host',
        { candidate: 'candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 },
        0,
      ),
    )

    // Guest cannot overwrite offer or hostCandidates
    await assertFails(publishOffer(guestDb, '555666', 'spoofed-offer', 0))
    await assertFails(
      publishIceCandidate(guestDb, '555666', 'host', { candidate: 'spoofed' }, 0),
    )

    // Guest publishes answer gen 0 and candidate
    await assertSucceeds(publishAnswer(guestDb, '555666', 'v=0\r\no=- 2 1 IN IP4 127.0.0.1\r\n', 0))
    await assertSucceeds(
      publishIceCandidate(
        guestDb,
        '555666',
        'guest',
        { candidate: 'candidate:2 1 udp 2122260223 192.168.1.11 54322 typ host', sdpMid: '0', sdpMLineIndex: 0 },
        0,
      ),
    )

    // Host cannot overwrite answer or guestCandidates
    await assertFails(publishAnswer(hostDb, '555666', 'spoofed-answer', 0))
    await assertFails(
      publishIceCandidate(hostDb, '555666', 'guest', { candidate: 'spoofed' }, 0),
    )

    // ICE restart reuses the same room with generation 1
    await assertSucceeds(publishOffer(hostDb, '555666', 'v=0\r\nrestarted-offer', 1))
    await assertSucceeds(publishAnswer(guestDb, '555666', 'v=0\r\nrestarted-answer', 1))

    // Rejects unauthorized fields like clipboard or fileData
    await assertFails(set(ref(hostDb, 'rooms/555666/clipboard'), 'secret-text'))
    await assertFails(set(ref(guestDb, 'rooms/555666/fileData'), 'binary-chunk'))

    // Rejects oversized SDP (> 16384 chars)
    await assertFails(publishOffer(hostDb, '555666', 'a'.repeat(17000), 2))

    // Guest cannot delete room, only host can
    await assertFails(remove(ref(guestDb, 'rooms/555666')))
    await cleanupHostRoom(hostDb, '555666')
    const afterCleanup = await get(ref(hostDb, 'rooms/555666'))
    expect(afterCleanup.exists()).toBe(false)
  })

  it('blocks joining expired rooms (>30m) and allows new hosts to overwrite them', async () => {
    const expiredTimestamp = Date.now() - ROOM_TTL_MS - 60_000

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.database(DB_URL) as unknown as Database
      await set(ref(adminDb, 'rooms/777888'), {
        hostUid: 'old-host',
        guestUid: 'old-guest',
        createdAt: expiredTimestamp,
      })
    })

    const guestDb = asDb(testEnv.authenticatedContext('new-guest'))
    const newHostDb = asDb(testEnv.authenticatedContext('new-host'))

    // New guest cannot join expired room
    await expect(joinRoom(guestDb, '777888', 'new-guest')).rejects.toBeInstanceOf(SignalingError)
    await expect(joinRoom(guestDb, '777888', 'new-guest')).rejects.toMatchObject({
      code: 'ROOM_EXPIRED',
    })
    await assertFails(set(ref(guestDb, 'rooms/777888/guestUid'), 'new-guest'))

    // New host CAN overwrite expired room via createRoom transaction
    const reclaimed = await createRoom(newHostDb, 'new-host', {
      codeGenerator: () => '777888',
    })
    expect(reclaimed.code).toBe('777888')

    const snap = await get(ref(newHostDb, 'rooms/777888'))
    const val = snap.val() as Record<string, unknown>
    expect(val['hostUid']).toBe('new-host')
    expect(val['guestUid']).toBeUndefined()
  })
})
