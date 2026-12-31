import { describe, expect, it } from 'vitest'
import {
  CHUNK_HEADER_SIZE,
  HIGH_THROUGHPUT_CHUNK_SIZE,
  SAFE_DEFAULT_CHUNK_SIZE,
  decodeChunkFrame,
  encodeChunkFrame,
  negotiateChunkSize,
  parseControlMessage,
  serializeControlMessage,
} from '../src/transfer/protocol'
import {
  classifyCandidatePair,
  isPrivateOrMdnsAddress,
} from '../src/webrtc/stats'

describe('Binary & Control Framing Protocol', () => {
  it('encodes and decodes binary chunk frames without collision', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 255, 0, 128, 42])
    const frame = encodeChunkFrame(42, payload)
    expect(frame.byteLength).toBe(CHUNK_HEADER_SIZE + payload.byteLength)

    const decoded = decodeChunkFrame(frame)
    expect(decoded).not.toBeNull()
    expect(decoded?.streamId).toBe(42)
    expect(Array.from(decoded?.payload ?? [])).toEqual(Array.from(payload))
  })

  it('rejects malformed binary buffers', () => {
    expect(decodeChunkFrame(new ArrayBuffer(4))).toBeNull()
    const bad = new Uint8Array(16)
    bad[0] = 0x00
    expect(decodeChunkFrame(bad.buffer)).toBeNull()
  })

  it('round-trips control messages with strict validation', () => {
    const rawMeta = serializeControlMessage({
      type: 'meta',
      transferId: 'tx-1',
      streamId: 7,
      name: 'video.mp4',
      size: 1_073_741_824,
      mimeType: 'video/mp4',
    })
    expect(parseControlMessage(rawMeta)).toEqual({
      type: 'meta',
      transferId: 'tx-1',
      streamId: 7,
      name: 'video.mp4',
      size: 1_073_741_824,
      mimeType: 'video/mp4',
    })

    const rawClip = serializeControlMessage({
      type: 'clipboard',
      id: 'c-1',
      text: 'https://example.com',
      timestamp: 123456,
    })
    expect(parseControlMessage(rawClip)).toEqual({
      type: 'clipboard',
      id: 'c-1',
      text: 'https://example.com',
      timestamp: 123456,
    })

    expect(parseControlMessage('not json')).toBeNull()
    expect(parseControlMessage('{"type":"unknown"}')).toBeNull()
  })

  it('negotiates 64 KB default and steps up to 128 KB when both peers support it', () => {
    expect(negotiateChunkSize(undefined, undefined)).toBe(SAFE_DEFAULT_CHUNK_SIZE)
    expect(negotiateChunkSize(262144, undefined)).toBe(SAFE_DEFAULT_CHUNK_SIZE)
    expect(negotiateChunkSize(262144, 65536)).toBe(64512) // floored to 1 KB multiple under 65536 - 8
    expect(negotiateChunkSize(262144, 262144)).toBe(HIGH_THROUGHPUT_CHUNK_SIZE)
    expect(negotiateChunkSize(131080, 262144)).toBe(HIGH_THROUGHPUT_CHUNK_SIZE)
  })
})

describe('ICE Candidate Pair LAN Classification', () => {
  it('identifies private IPv4, IPv6, loopback, and mDNS .local addresses', () => {
    expect(isPrivateOrMdnsAddress('192.168.1.42')).toBe(true)
    expect(isPrivateOrMdnsAddress('10.0.0.5')).toBe(true)
    expect(isPrivateOrMdnsAddress('172.16.0.1')).toBe(true)
    expect(isPrivateOrMdnsAddress('172.31.255.254')).toBe(true)
    expect(isPrivateOrMdnsAddress('169.254.12.34')).toBe(true)
    expect(isPrivateOrMdnsAddress('127.0.0.1')).toBe(true)
    expect(isPrivateOrMdnsAddress('::1')).toBe(true)
    expect(isPrivateOrMdnsAddress('fe80::1')).toBe(true)
    expect(isPrivateOrMdnsAddress('fd12:3456:789a::1')).toBe(true)
    expect(isPrivateOrMdnsAddress('a1b2c3d4-1234.local')).toBe(true)

    expect(isPrivateOrMdnsAddress('8.8.8.8')).toBe(false)
    expect(isPrivateOrMdnsAddress('172.32.0.1')).toBe(false)
    expect(isPrivateOrMdnsAddress('203.0.113.5')).toBe(false)
  })

  it('classifies host+host and prflx with private/mDNS address as Local LAN P2P', () => {
    expect(classifyCandidatePair('host', 'host', null)).toBe('local')
    expect(classifyCandidatePair('host', 'prflx', '192.168.1.25')).toBe('local')
    expect(classifyCandidatePair('prflx', 'prflx', 'uuid-peer.local')).toBe('local')
    expect(classifyCandidatePair('srflx', 'srflx', '203.0.113.99')).toBe('direct')
    expect(classifyCandidatePair('host', 'prflx', '198.51.100.12')).toBe('direct')
  })
})
