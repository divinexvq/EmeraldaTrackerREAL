import { bridge, UpdateStatus } from './bridge'
import { Observable } from './util'

class Updates extends Observable {
  status: UpdateStatus = { state: 'idle', current: 0 }

  start() {
    bridge.onUpdateStatus((status) => { this.status = status; this.changed() })
    bridge.updateStatus().then((status) => { this.status = status; this.changed() }).catch(() => undefined)
  }

  async check() {
    this.status = await bridge.checkForUpdates()
    this.changed()
    return this.status
  }

  async install() {
    this.status = await bridge.installUpdate()
    this.changed()
  }
}

export const updates = new Updates()
