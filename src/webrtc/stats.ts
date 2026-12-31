export type PeerNetworkRoute = 'local' | 'direct' | 'unknown'

export interface ConnectionPathStats {
  route: PeerNetworkRoute
  localCandidateType: string | null
  remoteCandidateType: string | null
  remoteAddress: string | null
}

interface RawIceCandidateStats {
  id: string
  type: string
  candidateType?: string
  address?: string
  ip?: string
}

interface RawCandidatePairStats {
  id: string
  type: string
  state?: string
  nominated?: boolean
  selected?: boolean
  localCandidateId?: string
  remoteCandidateId?: string
}

interface RawTransportStats {
  type: string
  selectedCandidatePairId?: string
}

export function isPrivateOrMdnsAddress(rawAddress: string | null | undefined): boolean {
  if (!rawAddress) return false
  const addr = rawAddress.trim().toLowerCase().replace(/^\[|\]$/g, '')

  if (addr.endsWith('.local')) {
    return true
  }

  // IPv4 checks
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr)
  if (ipv4Match) {
    const a = Number(ipv4Match[1])
    const b = Number(ipv4Match[2])
    if (a === 10) return true // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
    if (a === 192 && b === 168) return true // 192.168.0.0/16
    if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local
    if (a === 127) return true // 127.0.0.0/8 loopback
    return false
  }

  // IPv6 checks
  if (addr === '::1') return true
  if (addr.startsWith('fe80:')) return true // link-local fe80::/10
  if (addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) {
    return true
  }
  if (addr.startsWith('fc') || addr.startsWith('fd')) return true // ULA fc00::/7

  return false
}

export function classifyCandidatePair(
  localType: string | null,
  remoteType: string | null,
  remoteAddress: string | null,
): PeerNetworkRoute {
  if (!localType && !remoteType && !remoteAddress) {
    return 'unknown'
  }
  if (localType === 'host' && remoteType === 'host') {
    return 'local'
  }
  if (isPrivateOrMdnsAddress(remoteAddress)) {
    return 'local'
  }
  // Never label prflx as remote without checking address; if address is missing on prflx,
  // check if local is host + remote address unavailable vs clearly public.
  // Per spec: Local LAN P2P if both host or selected remote address is private/mDNS .local;
  // Direct P2P for all other cases.
  return 'direct'
}

export async function inspectConnectionPath(
  pc: RTCPeerConnection,
): Promise<ConnectionPathStats> {
  try {
    const stats = await pc.getStats()
    let selectedPairId: string | null = null
    const pairs = new Map<string, RawCandidatePairStats>()
    const localCandidates = new Map<string, RawIceCandidateStats>()
    const remoteCandidates = new Map<string, RawIceCandidateStats>()

    stats.forEach((report: unknown) => {
      if (typeof report !== 'object' || report === null) return
      const rec = report as Record<string, unknown>
      const type = rec['type']
      const id = rec['id']

      if (type === 'transport') {
        const t = rec as unknown as RawTransportStats
        if (typeof t.selectedCandidatePairId === 'string') {
          selectedPairId = t.selectedCandidatePairId
        }
      } else if (type === 'candidate-pair' && typeof id === 'string') {
        pairs.set(id, rec as unknown as RawCandidatePairStats)
      } else if (type === 'local-candidate' && typeof id === 'string') {
        localCandidates.set(id, rec as unknown as RawIceCandidateStats)
      } else if (type === 'remote-candidate' && typeof id === 'string') {
        remoteCandidates.set(id, rec as unknown as RawIceCandidateStats)
      }
    })

    let activePair: RawCandidatePairStats | undefined
    if (selectedPairId) {
      activePair = pairs.get(selectedPairId)
    }
    if (!activePair) {
      for (const pair of pairs.values()) {
        if (pair.state === 'succeeded' && (pair.nominated || pair.selected)) {
          activePair = pair
          break
        }
      }
    }
    if (!activePair) {
      for (const pair of pairs.values()) {
        if (pair.state === 'succeeded') {
          activePair = pair
          break
        }
      }
    }

    if (!activePair) {
      return {
        route: 'unknown',
        localCandidateType: null,
        remoteCandidateType: null,
        remoteAddress: null,
      }
    }

    const local = activePair.localCandidateId
      ? localCandidates.get(activePair.localCandidateId)
      : undefined
    const remote = activePair.remoteCandidateId
      ? remoteCandidates.get(activePair.remoteCandidateId)
      : undefined

    const localCandidateType = local?.candidateType ?? null
    const remoteCandidateType = remote?.candidateType ?? null
    const remoteAddress = remote?.address ?? remote?.ip ?? null

    return {
      route: classifyCandidatePair(
        localCandidateType,
        remoteCandidateType,
        remoteAddress,
      ),
      localCandidateType,
      remoteCandidateType,
      remoteAddress,
    }
  } catch {
    return {
      route: 'unknown',
      localCandidateType: null,
      remoteCandidateType: null,
      remoteAddress: null,
    }
  }
}
