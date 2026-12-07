type ResolvedTheme = 'light' | 'dark'

const listeners = new Set<() => void>()
let current: ResolvedTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'

function applyTheme(theme: ResolvedTheme): void {
  current = theme
  document.documentElement.dataset.theme = theme
  listeners.forEach(listener => listener())
}

let receivedUpdate = false
window.api.theme.onChanged(theme => {
  receivedUpdate = true
  applyTheme(theme)
})
void window.api.theme.get().then(theme => {
  if (!receivedUpdate) applyTheme(theme)
})

export function getResolvedTheme(): ResolvedTheme {
  return current
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
