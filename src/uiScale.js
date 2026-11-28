export const UI_SCALES = [0.6, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25]

export const DEFAULT_UI_SCALE = 0.75

const UI_SCALE_KEY = 'speakerspice:uiScale'

export function loadUiScale() {
  try {
    const v = Number(localStorage.getItem(UI_SCALE_KEY))
    if (UI_SCALES.includes(v)) return v
  } catch {  }
  return DEFAULT_UI_SCALE
}

export function applyUiScale(scale, root = globalThis.document?.documentElement) {
  if (!root) return
  root.style.setProperty('--ui-zoom', String(scale))
}

export function saveUiScale(scale) {
  try { localStorage.setItem(UI_SCALE_KEY, String(scale)) } catch {  }
  applyUiScale(scale)
}

export function followUiScale() {
  globalThis.addEventListener?.('storage', (e) => {
    if (e.key === UI_SCALE_KEY) applyUiScale(loadUiScale())
  })
}

export function uiZoom() {
  const v = Number(globalThis.document?.documentElement.style.getPropertyValue('--ui-zoom'))
  return v > 0 ? v : 1
}

export const toCss = (px) => px / uiZoom()
