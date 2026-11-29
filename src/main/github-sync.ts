import { decryptSyncRecord, type SyncRecordEnvelope, type SyncRecordKind } from './sync-record-crypto'

export interface GitHubSyncConnection {
  owner: string
  repository: string
}

export interface GitHubSyncRow {
  recordId: string
  kind: SyncRecordKind
  updatedAt: number
  deleted: boolean
  envelope: SyncRecordEnvelope
}

export class GitHubSyncError extends Error {
  constructor(message: string, readonly status?: number) { super(message) }
}

const retryAt = new Map<string, number>()

const prefix = 'apex-sync/'
const manifestPath = `${prefix}manifest.json`
const keyCheckPath = `${prefix}key-check.json`
export const gitHubKeyCheckId = 'apex-github-key-check-v1'
const manifest = { format: 'apex-github-sync', version: 1, recordEncryption: 'apex-sync-record-v1' }
const recordPath = /^apex-sync\/records\/(host|password|key)\/([a-zA-Z0-9_-]{1,240})\.json$/
const shaPattern = /^[a-f0-9]{40}$/

interface TreeEntry { path: string; type: string; mode: string; sha: string; size?: number }
interface TreeChange { path: string; mode: '100644'; type: 'blob'; sha: string | null }

export class GitHubSyncRepository {
  private base: string
  private branch = ''
  private head = ''
  private tree = ''
  private files = new Map<string, TreeEntry>()

  constructor(connection: GitHubSyncConnection, private token: string, private request = fetch) {
    this.base = `https://api.github.com/repos/${encodeURIComponent(connection.owner)}/${encodeURIComponent(connection.repository)}`
  }

  get commitSha(): string { return this.head }

  private async api<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const next = retryAt.get(this.base) ?? 0
    if (next > Date.now()) throw new GitHubSyncError(`GitHub 请求受限，请在 ${Math.ceil((next - Date.now()) / 1000)} 秒后重试。`)
    if (next) retryAt.delete(this.base)
    let response: Response
    try {
      response = await this.request(`${this.base}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Apex-SSH',
          'Content-Type': 'application/json'
        },
        body: body && JSON.stringify(body)
      })
    } catch {
      throw new GitHubSyncError('无法连接 GitHub，请检查网络后重试。')
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('retry-after'))
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
      if (response.status === 429 || (response.status === 403 && (retryAfter > 0 || response.headers.get('x-ratelimit-remaining') === '0'))) {
        const seconds = Math.max(1, retryAfter || Math.ceil((reset - Date.now()) / 1000) || 60)
        retryAt.set(this.base, Date.now() + seconds * 1000)
        throw new GitHubSyncError(`GitHub 请求受限，请在 ${seconds} 秒后重试。`, response.status)
      }
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new GitHubSyncError('无法访问 GitHub 仓库，请检查仓库、访问令牌和权限。')
      }
      if (response.status === 409 || response.status === 422) {
        throw new GitHubSyncError('GitHub 拒绝写入。请检查仓库是否已初始化、默认分支是否允许写入，再重试。', response.status)
      }
      throw new GitHubSyncError('GitHub 请求失败，请稍后重试。')
    }
    return await response.json() as T
  }

  private refPath(): string {
    return this.branch.split('/').map(encodeURIComponent).join('/')
  }

  private async readHead(): Promise<string> {
    const ref = await this.api<{ object: { sha: string } }>(`/git/ref/heads/${this.refPath()}`)
    if (!shaPattern.test(ref.object?.sha)) throw new GitHubSyncError('GitHub 分支状态无效。')
    return ref.object.sha
  }

  async inspect(initialize = false): Promise<{ needsKey: boolean }> {
    const repository = await this.api<{ private: boolean; archived: boolean; default_branch: string }>('')
    if (repository.private !== true) throw new GitHubSyncError('请选择 GitHub 私有仓库。')
    if (repository.archived) throw new GitHubSyncError('仓库已归档，无法同步。')
    if (!repository.default_branch) throw new GitHubSyncError('请先为私有仓库创建 README，再测试连接。')
    this.branch = repository.default_branch
    try {
      this.head = await this.readHead()
    } catch (error) {
      if (initialize && error instanceof GitHubSyncError && error.status === 409) {
        await this.api(`/contents/${manifestPath}`, 'PUT', {
          message: 'Initialize Apex SSH sync',
          content: Buffer.from(JSON.stringify(manifest), 'utf8').toString('base64')
        })
        return this.inspect()
      }
      throw error
    }
    const commit = await this.api<{ tree: { sha: string } }>(`/git/commits/${this.head}`)
    this.tree = commit.tree?.sha
    if (!shaPattern.test(this.tree)) throw new GitHubSyncError('GitHub 提交状态无效。')
    const listing = await this.api<{ truncated: boolean; tree: TreeEntry[] }>(`/git/trees/${this.tree}?recursive=1`)
    if (listing.truncated) throw new GitHubSyncError('仓库文件过多，请使用专用的私有仓库。')
    this.files = new Map(listing.tree.filter(entry => entry.path === 'apex-sync' || entry.path.startsWith(prefix)).map(entry => [entry.path, entry]))
    const foundManifest = this.files.has(manifestPath)
    if (foundManifest) {
      const value = await this.readJson(manifestPath) as Partial<typeof manifest> | null
      if (value?.format !== manifest.format || value.version !== manifest.version || value.recordEncryption !== manifest.recordEncryption) {
        throw new GitHubSyncError('同步目录格式不兼容，请检查仓库或升级 Apex SSH。')
      }
    } else if (this.files.size) {
      throw new GitHubSyncError('仓库已有无法识别的 apex-sync 目录。')
    }
    if (this.recordFiles().length && !this.files.has(keyCheckPath)) throw new GitHubSyncError('仓库缺少同步密钥校验文件。')
    if (initialize && !foundManifest) {
      await this.write(new Map())
      return this.inspect()
    }
    return { needsKey: this.files.has(keyCheckPath) }
  }

  async testWrite(): Promise<void> {
    // 检查 Contents 写权限，不更新分支或创建提交。
    await this.createBlob(manifest)
  }

  private async readJson(path: string): Promise<unknown> {
    const entry = this.files.get(path)
    if (entry?.type !== 'blob' || entry.mode !== '100644' || !shaPattern.test(entry.sha) || (entry.size ?? 0) > 9 * 1024 * 1024) {
      throw new GitHubSyncError('同步文件格式无效。')
    }
    const blob = await this.api<{ encoding: string; content: string }>(`/git/blobs/${entry.sha}`)
    try {
      if (blob.encoding !== 'base64') throw new Error()
      return JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) as unknown
    } catch {
      throw new GitHubSyncError('同步文件格式无效。')
    }
  }

  async verifyKey(key: string): Promise<void> {
    if (!this.files.has(keyCheckPath)) return
    const envelope = await this.readJson(keyCheckPath)
    try {
      const value = await decryptSyncRecord(gitHubKeyCheckId, 'key', envelope, key)
      if (value.data === gitHubKeyCheckId) return
    } catch { /* invalid key or authenticated check */ }
    throw new GitHubSyncError('同步密钥校验失败，请输入该仓库原来的同步密钥。')
  }

  private recordFiles(): string[] {
    return [...this.files.keys()].filter(path => recordPath.test(path))
  }

  async readRecords(key: string): Promise<{ rows: Map<string, GitHubSyncRow>; skipped: Set<string> }> {
    const rows = new Map<string, GitHubSyncRow>()
    const skipped = new Set<string>()
    for (const path of this.recordFiles()) {
      const [, rawKind, id] = recordPath.exec(path)!
      const kind = rawKind as SyncRecordKind
      const recordId = `${kind}:${id}`
      const envelope = await this.readJson(path).catch(error => {
        if (error instanceof GitHubSyncError && error.message === '同步文件格式无效。') return null
        throw error
      }) as SyncRecordEnvelope | null
      try {
        const payload = await decryptSyncRecord(recordId, kind, envelope, key)
        rows.set(recordId, { recordId, kind, updatedAt: payload.updatedAt, deleted: payload.data === null, envelope: envelope! })
      } catch { skipped.add(recordId) }
    }
    return { rows, skipped }
  }

  private async createBlob(data: unknown): Promise<string> {
    const { sha } = await this.api<{ sha: string }>('/git/blobs', 'POST', { content: JSON.stringify(data), encoding: 'utf-8' })
    if (!shaPattern.test(sha)) throw new GitHubSyncError('GitHub 文件写入结果无效。')
    return sha
  }

  async write(records: Map<string, SyncRecordEnvelope>, keyCheck?: SyncRecordEnvelope, clear = false): Promise<void> {
    const pending = new Map<string, unknown>()
    if (!this.files.has(manifestPath)) pending.set(manifestPath, manifest)
    if (keyCheck) pending.set(keyCheckPath, keyCheck)
    for (const [recordId, envelope] of records) {
      const path = `${prefix}records/${recordId.replace(':', '/')}.json`
      if (!recordPath.test(path)) throw new GitHubSyncError('本机同步记录标识无效。')
      pending.set(path, envelope)
    }
    const changes: TreeChange[] = []
    if (clear) {
      for (const [path, entry] of this.files) {
        if (path.startsWith(`${prefix}records/`) && entry.type !== 'tree') {
          changes.push({ path, mode: '100644', type: 'blob', sha: null })
        }
      }
    }
    for (const [path, data] of pending) {
      changes.push({ path, mode: '100644', type: 'blob', sha: await this.createBlob(data) })
    }
    if (changes.length === 0) return
    const { sha: tree } = await this.api<{ sha: string }>('/git/trees', 'POST', { base_tree: this.tree, tree: changes })
    const { sha: commit } = await this.api<{ sha: string }>('/git/commits', 'POST', {
      message: clear ? 'Clear Apex SSH sync data' : keyCheck && this.files.has(keyCheckPath) ? 'Rotate Apex SSH sync key' : 'Sync Apex SSH records',
      tree,
      parents: [this.head]
    })
    if (!shaPattern.test(commit)) throw new GitHubSyncError('GitHub 提交结果无效。')
    if (await this.readHead() !== this.head) throw new GitHubSyncError('GitHub 有新提交，请重新同步。')
    try {
      await this.api(`/git/refs/heads/${this.refPath()}`, 'PATCH', { sha: commit, force: false })
    } catch (error) {
      // 响应丢失时检查分支是否已经更新，避免误报轮换密钥失败。
      const actual = await this.readHead().catch(() => '')
      if (actual && actual !== this.head && actual !== commit) {
        throw new GitHubSyncError('GitHub 有新提交，请重新同步。')
      }
      if (actual !== commit) throw error
    }
    this.head = commit
  }
}
