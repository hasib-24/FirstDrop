export class ScreenWakeLockController {
  private sentinel: WakeLockSentinel | null = null
  private wanted = false
  private onStateChange?: (active: boolean) => void

  constructor(onStateChange?: (active: boolean) => void) {
    this.onStateChange = onStateChange
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange)
    }
  }

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === 'visible' && this.wanted && !this.sentinel) {
      void this.acquireInternal()
    }
  }

  async setActive(active: boolean): Promise<void> {
    this.wanted = active
    if (active) {
      await this.acquireInternal()
    } else {
      await this.releaseInternal()
    }
  }

  private async acquireInternal(): Promise<void> {
    if (this.sentinel && !this.sentinel.released) {
      return
    }
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      return
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen')
      this.sentinel = sentinel
      this.onStateChange?.(true)
      sentinel.addEventListener('release', () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null
          this.onStateChange?.(false)
        }
      })
    } catch {
      // Wake Lock may be denied on battery saver or unsupported browsers
      this.onStateChange?.(false)
    }
  }

  private async releaseInternal(): Promise<void> {
    if (!this.sentinel) {
      return
    }
    const current = this.sentinel
    this.sentinel = null
    try {
      await current.release()
    } catch {
      // ignore
    }
    this.onStateChange?.(false)
  }

  destroy(): void {
    this.wanted = false
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange)
    }
    void this.releaseInternal()
  }
}
