import { net } from 'electron'

const releaseProject = 'https://github.com/dunhanson/apex-ssh/releases'
const releaseApi = 'https://api.github.com/repos/dunhanson/apex-ssh/releases'

export function releaseTag(version: string): string | undefined {
  return /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : undefined
}

export function releasePage(version: string): string | undefined {
  const tag = releaseTag(version)
  return tag ? `${releaseProject}/tag/${tag}` : undefined
}

export async function fetchReleaseBody(version: string): Promise<string | undefined> {
  const tag = releaseTag(version)
  if (!tag) return undefined

  const response = await net.fetch(`${releaseApi}/tags/${tag}`, {
    signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/vnd.github+json' }
  })
  if (!response.ok) throw new Error(`GitHub Releases: HTTP ${response.status}`)
  const data = (await response.json()) as { tag_name?: unknown; body?: unknown }
  return data.tag_name === tag && typeof data.body === 'string' ? data.body : undefined
}
