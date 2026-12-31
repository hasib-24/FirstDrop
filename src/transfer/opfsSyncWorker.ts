/// <reference lib="webworker" />

type WorkerRequest =
  | { id: number; type: 'open'; fileName: string }
  | { id: number; type: 'write'; chunk: ArrayBuffer }
  | { id: number; type: 'close' }
  | { id: number; type: 'abort' }

type WorkerResponse =
  | { id: number; ok: true; bytesWritten?: number }
  | { id: number; ok: false; error: string }

let accessHandle: FileSystemSyncAccessHandle | null = null
let activeFileName: string | null = null
let writeOffset = 0

function reply(msg: WorkerResponse): void {
  self.postMessage(msg)
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data
  try {
    switch (req.type) {
      case 'open': {
        const root = await navigator.storage.getDirectory()
        const handle = await root.getFileHandle(req.fileName, {
          create: true,
        })
        accessHandle = await handle.createSyncAccessHandle()
        accessHandle.truncate(0)
        activeFileName = req.fileName
        writeOffset = 0
        reply({ id: req.id, ok: true, bytesWritten: 0 })
        break
      }
      case 'write': {
        if (!accessHandle) {
          throw new Error('SyncAccessHandle is not open')
        }
        const bytes = new Uint8Array(req.chunk)
        const written = accessHandle.write(bytes, { at: writeOffset })
        writeOffset += written
        reply({ id: req.id, ok: true, bytesWritten: writeOffset })
        break
      }
      case 'close': {
        if (accessHandle) {
          accessHandle.flush()
          accessHandle.close()
          accessHandle = null
        }
        reply({ id: req.id, ok: true, bytesWritten: writeOffset })
        break
      }
      case 'abort': {
        if (accessHandle) {
          try {
            accessHandle.close()
          } catch {
            // ignore
          }
          accessHandle = null
        }
        if (activeFileName) {
          try {
            const root = await navigator.storage.getDirectory()
            await root.removeEntry(activeFileName)
          } catch {
            // ignore
          }
          activeFileName = null
        }
        reply({ id: req.id, ok: true, bytesWritten: 0 })
        break
      }
    }
  } catch (err: unknown) {
    reply({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'OPFS worker error',
    })
  }
}
