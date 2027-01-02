import { Intervals } from "../lib/ConsecutiveIntegerSet"

export interface VnGlobalSaveData {
  seenCommands: Intervals
  saves: VnSaveSlotData[]
}

export interface VnSaveSlotData {
  timestamp: number
  path: number[]
}

// Prefixed because localStorage is origin-wide and ids are the author's to choose.
const saveKey = (id: string): string => `vn-save-${id}`

export function saveToLocalStorage(id: string, save: VnGlobalSaveData): void {
  const key = saveKey(id)
  const data = JSON.stringify(save)
  window.localStorage.setItem(key, data)
}

export function loadFromLocalStorage(id: string): VnGlobalSaveData {
  const key = saveKey(id)
  const data = window.localStorage.getItem(key)
  if (data === null) throw new Error("Could not load save data for " + key)
  return JSON.parse(data)
}

// Afterwards `to` holds exactly what `from` held, including nothing. Ids are reusable, so a save left behind
// would be inherited by the next project to claim the id.
export function moveSaveData(from: string, to: string): void {
  const data = window.localStorage.getItem(saveKey(from))
  if (data === null) {
    deleteSaveData(to)
    return
  }
  window.localStorage.setItem(saveKey(to), data)
  deleteSaveData(from)
}

export function deleteSaveData(id: string): void {
  window.localStorage.removeItem(saveKey(id))
}

// Swallows a corrupt save as well as a missing one.
export function loadSaveData(id: string): VnGlobalSaveData | undefined {
  try {
    return loadFromLocalStorage(id)
  } catch (e) {
    return undefined
  }
}
