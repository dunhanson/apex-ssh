type DraftFields = {
  github: 'owner' | 'repository'
  postgresql: 'host' | 'port' | 'database' | 'user'
  mysql: 'host' | 'port' | 'database' | 'user'
}

type Backend = keyof DraftFields
type Draft<T extends Backend> = Record<DraftFields[T], string>

const fields: { [T in Backend]: readonly DraftFields[T][] } = {
  github: ['owner', 'repository'],
  postgresql: ['host', 'port', 'database', 'user'],
  mysql: ['host', 'port', 'database', 'user']
}

function selectFields<T extends Backend>(backend: T, value: Partial<Draft<T>>): Draft<T> {
  return Object.fromEntries(fields[backend].map((field) => {
    const entry = value?.[field]
    return [field, typeof entry === 'string' ? entry : '']
  })) as Draft<T>
}

export function readConnectionDraft<T extends Backend>(backend: T): Draft<T> | null {
  try {
    const raw = localStorage.getItem(`apex.sync.connection-draft.${backend}`)
    return raw === null ? null : selectFields(backend, JSON.parse(raw))
  } catch {
    return null
  }
}

export function saveConnectionDraft<T extends Backend>(backend: T, draft: Draft<T> | null): void {
  const key = `apex.sync.connection-draft.${backend}`
  if (draft) localStorage.setItem(key, JSON.stringify(selectFields(backend, draft)))
  else localStorage.removeItem(key)
}
