const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

async function gitFixture() {
  const sha = value => createHash('sha1').update(JSON.stringify(value)).digest('hex')
  const blobs = new Map()
  const trees = new Map()
  const commits = new Map()
  const readme = sha('unrelated file')
  blobs.set(readme, 'unrelated file')
  const root = [{ path: 'README.md', type: 'blob', mode: '100644', sha: readme }]
  trees.set(sha(root), root)
  let head = sha('first commit')
  let race = false
  let published = 0
  commits.set(head, { tree: { sha: sha(root) }, parent: null })
  const contents = () => trees.get(commits.get(head).tree.sha)
  const server = http.createServer(async (req, res) => {
    const respond = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.headers.authorization !== 'Bearer fixture_token') return respond({}, 401)
    const pathname = new URL(req.url, 'http://localhost').pathname.replace('/repos/test-owner/fixture-repo', '')
    const raw = []
    for await (const chunk of req) raw.push(chunk)
    const body = raw.length ? JSON.parse(Buffer.concat(raw)) : null
    const key = pathname.split('/').at(-1)
    if (pathname === '') return respond({ private: true, default_branch: 'main' })
    if (pathname === '/git/ref/heads/main') return respond({ object: { sha: head } })
    if (pathname === '/git/refs/heads/main') {
      if (race) {
        race = false
        const other = sha(['concurrent', head])
        commits.set(other, { tree: commits.get(head).tree, parent: head })
        head = other
      }
      if (body.force !== false || commits.get(body.sha).parent !== head) return respond({}, 422)
      head = body.sha
      published++
      return respond({ object: { sha: head } })
    }
    if (pathname === '/git/blobs') {
      const blob = sha(body.content)
      blobs.set(blob, body.content)
      return respond({ sha: blob })
    }
    if (pathname === '/git/trees') {
      const entries = new Map(trees.get(body.base_tree).map(entry => [entry.path, entry]))
      for (const entry of body.tree) {
        if (entry.sha) entries.set(entry.path, entry)
        else entries.delete(entry.path)
      }
      const tree = [...entries.values()]
      trees.set(sha(tree), tree)
      return respond({ sha: sha(tree) })
    }
    if (pathname === '/git/commits') {
      commits.set(sha(body), { tree: { sha: body.tree }, parent: body.parents[0] })
      return respond({ sha: sha(body) })
    }
    if (pathname.startsWith('/git/blobs/')) return respond({ encoding: 'base64', content: Buffer.from(blobs.get(key)).toString('base64') })
    if (pathname.startsWith('/git/trees/')) return respond({ truncated: false, tree: trees.get(key) })
    if (pathname.startsWith('/git/commits/')) return respond(commits.get(key))
    return respond({}, 404)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
    published: () => published,
    race: () => { race = true },
    contents: () => contents().map(entry => [entry.path, blobs.get(entry.sha)])
  }
}

async function main() {
  const fixture = await gitFixture()
  const artifacts = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-github-sync-'))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const apps = new Set()
  const launch = async name => {
    const app = await electron.launch({
      executablePath: require('electron'),
      args: [path.resolve(__dirname, '..'), `--user-data-dir=${path.join(artifacts, name)}`], env
    })
    apps.add(app)
    await app.evaluate((_electron, origin) => {
      const nativeFetch = globalThis.fetch
      globalThis.fetch = (url, options) => nativeFetch(String(url).replace(/^https:\/\/api\.github\.com(?=\/repos\/test-owner\/fixture-repo)/, origin), options)
    }, fixture.origin)
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('tab', { name: '同步', exact: true }).click()
    return { app, page }
  }
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  const status = (page, text) => page.locator('.sync-status-card').getByText(text, { exact: false }).waitFor({ timeout: 12000 })
  const connect = async page => {
    await page.getByLabel('仓库所有者').fill('test-owner')
    await page.getByLabel('仓库名称').fill('fixture-repo')
    await page.getByLabel('访问令牌').fill('fixture_token')
    await button(page, '测试连接').click()
    await page.getByText('连接成功，仓库可读写。', { exact: true }).waitFor()
  }
  const action = (page, input) => page.evaluate(input => window.api.cloudSync.github(input), input)
  try {
    const { page: a } = await launch('a')
    assert.equal(await a.getByRole('tab', { name: 'GitHub' }).getAttribute('data-state'), 'active')
    const sshPort = Number(process.env.APEX_SYNC_SSH_PORT)
    const host = await a.evaluate(port => window.api.hosts.add({
      host: port ? '127.0.0.1' : 'sync-fixture.internal', port: port || 2222, username: 'fixture-user', label: '同步验收主机',
      auth: { type: 'password', password: 'test-only-ssh-password' }
    }), sshPort)
    await connect(a)
    assert.equal(fixture.published(), 1)
    await button(a, '立即同步').click()
    await status(a, '同步完成，已同步 1 台主机')
    const key = await a.getByLabel('密钥内容', { exact: true }).inputValue()
    assert.equal(key.length, 24)
    await button(a, '复制密钥').click()
    assert.equal(await a.getByLabel('密钥内容', { exact: true }).inputValue(), '')
    assert.equal(fixture.published(), 2)
    const snapshot = JSON.stringify(fixture.contents())
    for (const secret of [key, 'fixture_token', host.host, 'fixture-user', 'test-only-ssh-password']) assert(!snapshot.includes(secret))
    assert.equal(fixture.contents().filter(([name]) => name.startsWith('apex-sync/records/')).length, 2)
    await a.screenshot({ path: path.join(artifacts, 'github-desktop.png'), scale: 'css' })
    await a.locator('.settings-workspace-content').evaluate(el => { el.scrollTop = 0 })
    await a.screenshot({ path: path.join(artifacts, 'github-tabs.png'), scale: 'css' })

    const { page: b, app: appB } = await launch('b')
    await connect(b)
    assert.match((await action(b, { action: 'import', key: 'wrong-key-12345678' })).error, /校验失败/)
    assert.equal(fixture.published(), 2)
    await b.getByLabel('密钥内容', { exact: true }).fill(key)
    await button(b, '导入密钥').click()
    await status(b, '密钥已校验并保存')
    await button(b, '立即同步').click()
    await status(b, '同步完成，已同步 1 台主机')
    const restored = await b.evaluate(() => window.api.hosts.list())
    assert.equal(restored[0].id, host.id)
    assert.equal(restored[0].host, host.host)
    assert.equal(restored[0].auth.passwordId, `direct-${host.id}`)
    const passwords = await b.evaluate(() => window.api.creds.listPasswords())
    assert(passwords.some(password => password.id === restored[0].auth.passwordId))
    if (sshPort) {
      const connected = await b.evaluate(host => new Promise((resolve, reject) => {
        const session = 'restored-ssh-validation'
        const timer = setTimeout(() => finish('timeout'), 12000)
        const off = window.api.ssh.onStatus(event => {
          if (event.sessionId === session && event.status !== 'connecting') finish(event.status)
        })
        function finish(result) {
          clearTimeout(timer)
          off()
          window.api.ssh.disconnect(session)
          resolve(result)
        }
        window.api.ssh.connect(session, host, { cols: 80, rows: 24 }).catch(reject)
      }), restored[0])
      assert.equal(connected, 'connected')
      console.log('Restored credentials authenticated against local OpenSSH')
    }

    assert.equal(fixture.published(), 2)
    await button(b, '立即同步').click()
    await status(b, '已是最新')
    await appB.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(300, 400)
      win.setContentSize(480, 720)
    })
    assert(await b.locator('.settings-workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth))
    await b.locator('.sync-status-card').scrollIntoViewIfNeeded()
    await b.screenshot({ path: path.join(artifacts, 'github-narrow.png'), scale: 'css' })
    await b.getByRole('tab', { name: '数据库' }).click()
    assert.equal((await action(b, { action: 'state' })).view.active, 'github')
    assert.equal(await b.locator('.sync-status-card > strong').count(), 1)
    assert(await b.locator('.settings-workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth))
    await b.locator('.sync-status-card').scrollIntoViewIfNeeded()
    await b.screenshot({ path: path.join(artifacts, 'database-narrow.png'), scale: 'css' })

    if (process.env.APEX_SYNC_PG_PASSWORD) {
      for (const [id, value] of Object.entries({
        host: '127.0.0.1', port: '55434', database: 'apex_sync_validation', user: 'postgres',
        password: process.env.APEX_SYNC_PG_PASSWORD
      })) await b.locator(`#sync-${id}`).fill(value)
      await button(b, '测试连接').click()
      await b.locator('[data-sonner-toast]').filter({ hasText: /连接/ }).waitFor()
      await button(b, '保存连接').click()
      assert.equal(await b.evaluate(() => window.api.cloudSync.getConnection().then(db => db?.port)), 55434)
      await button(b, '生成密钥').click()
      await button(b, '立即同步').click()
      await b.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click()
      assert.equal((await action(b, { action: 'state' })).view.active, 'github')
      await button(b, '立即同步').click()
      await b.getByRole('alertdialog').getByRole('button', { name: '应用并同步', exact: true }).click()
      await status(b, '同步完成，已同步 1 台主机')
      assert.equal((await action(b, { action: 'state' })).view.active, 'database')
      assert.equal(fixture.published(), 2)
      await b.getByRole('tab', { name: 'GitHub' }).click()
      await button(b, '立即同步').click()
      await b.getByRole('alertdialog').getByRole('button', { name: '应用并同步', exact: true }).click()
      await b.getByText('当前同步方式 · GitHub', { exact: true }).waitFor()
      await status(b, '已是最新')
      assert.equal((await action(b, { action: 'state' })).view.active, 'github')
      assert.equal(fixture.published(), 2)
      console.log('Local PostgreSQL switch, cancel, merge and return passed')
    }

    await a.evaluate(id => window.api.hosts.delete(id), host.id)
    fixture.race()
    assert((await action(a, { action: 'start' })).error)
    assert.equal(fixture.published(), 2)
    assert.equal((await action(a, { action: 'start' })).error, undefined)
    assert.equal(fixture.published(), 3)
    assert.equal((await action(b, { action: 'start' })).error, undefined)
    assert.equal((await b.evaluate(() => window.api.hosts.list())).length, 0)
    await button(a, '更换密钥').click()
    const rotate = a.getByRole('alertdialog')
    assert(await rotate.getByRole('button', { name: '取消', exact: true }).evaluate(el => document.activeElement === el))
    await rotate.getByRole('button', { name: '更换密钥', exact: true }).click()
    await status(a, '密钥已更换')
    const nextKey = await a.getByLabel('密钥内容', { exact: true }).inputValue()
    assert.notEqual(nextKey, key)
    assert.equal(fixture.published(), 4)
    assert.match((await action(b, { action: 'start' })).error, /校验失败/)
    assert.equal((await action(b, { action: 'import', key: nextKey })).error, undefined)
    await button(a, '清空云端').click()
    const clear = a.getByRole('alertdialog')
    await clear.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(fixture.published(), 4)
    await button(a, '清空云端').click()
    await clear.getByRole('button', { name: '清空云端', exact: true }).click()
    await status(a, '云端已清空')
    assert.equal(fixture.published(), 5)
    assert.deepEqual(fixture.contents().map(([name]) => name).sort(), ['README.md', 'apex-sync/key-check.json', 'apex-sync/manifest.json'])
    await appB.close()
    apps.delete(appB)
    const { page: restarted } = await launch('b')
    const loaded = (await action(restarted, { action: 'state' })).view
    assert.equal(loaded.active, 'github')
    assert.equal(loaded.connection.repository, 'fixture-repo')
    assert.equal(loaded.state.hasKey, true)
    console.log(artifacts)
  } finally {
    await Promise.allSettled([...apps].map(app => app.close()))
    fixture.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
