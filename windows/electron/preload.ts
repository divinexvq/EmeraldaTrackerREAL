import { contextBridge, ipcRenderer } from 'electron'

const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

contextBridge.exposeInMainWorld('api', {
  http: invoke('http'),
  readData: invoke('readData'),
  writeData: invoke('writeData'),
  readCache: invoke('readCache'),
  writeCache: invoke('writeCache'),
  getSecret: invoke('getSecret'),
  setSecret: invoke('setSecret'),
  dataFolder: invoke('dataFolder'),
  showInFolder: invoke('showInFolder'),
  openExternal: invoke('openExternal'),
  saveText: invoke('saveText'),
  openText: invoke('openText'),
  ebaySearch: invoke('ebaySearch'),
  ebaySignIn: invoke('ebaySignIn'),
  ebaySignOut: invoke('ebaySignOut'),
  updateStatus: invoke('updateStatus'),
  checkForUpdates: invoke('checkForUpdates'),
  installUpdate: invoke('installUpdate'),
  onUpdateStatus: (callback: (status: unknown) => void) => ipcRenderer.on('updateStatus', (_event, status) => callback(status)),
  phoneStart: invoke('phoneStart'),
  phoneStop: invoke('phoneStop'),
  onPhonePhoto: (callback: (photo: unknown) => void) => ipcRenderer.on('phonePhoto', (_event, photo) => callback(photo)),
  appInfo: invoke('appInfo'),
  onShortcut: (callback: (name: string) => void) => ipcRenderer.on('shortcut', (_event, name) => callback(name))
})
