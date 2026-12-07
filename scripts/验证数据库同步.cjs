const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

const config = (type, port) => ({
  type, port: Number(port), host: type === 'mysql' ? 'localhost' : '127.0.0.1',
  database: 'apex_sync_fixture',
  user: 'apex_fixture', password: process.env.APEX_SYNC_FIXTURE_PASSWORD
})
const mysql = config('mysql', process.env.APEX_SYNC_MYSQL_PORT)
const postgres = config('postgresql', process.env.APEX_SYNC_PG_PORT)
assert(mysql.port && postgres.port && mysql.password, '请配置独立的 PostgreSQL 和 MySQL 测试库')
const call = (page, name, ...args) => page.evaluate(({ name, args }) => window.api.cloudSync[name](...args), { name, args })
const activate = (page, type) => call(page, 'github', { action: 'activate-database', type })

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-database-sync-'))
  const apps = new Set()
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (env.APEX_SYNC_MYSQL_CA_FILE) env.NODE_EXTRA_CA_CERTS = env.APEX_SYNC_MYSQL_CA_FILE
  const launch = async name => {
    const app = await electron.launch({ executablePath: require('electron'), args: [path.resolve(__dirname, '..'), `--user-data-dir=${path.join(root, name)}`], env })
    apps.add(app)
    return { app, page: await app.firstWindow() }
  }
  try {
    const { app, page: a } = await launch('source')
    const { page: b } = await launch('target')
    const host = await a.evaluate(() => window.api.hosts.add({
      host: 'sync-fixture.internal', port: 22, username: 'fixture-user', label: '数据库同步验收主机',
      auth: { type: 'password', password: 'fixture-only-host-password' }
    }))
    const keys = {}
    for (const connection of [postgres, mysql]) {
      const { type } = connection
      assert.equal(await call(a, 'testConnection', connection), null)
      assert.equal(await call(a, 'getConnection', type), null)
      assert.equal(await call(a, 'saveConnection', connection), null)
      const generated = await call(a, 'generateKey', type)
      assert.equal(generated.error, null)
      keys[type] = generated.key
      assert.equal(generated.key.length, 24)
      assert.equal((await activate(a, type)).error, undefined)
      assert.equal((await call(a, 'getState', type)).syncedHostCount, 1)
      assert.equal(await call(b, 'saveConnection', connection), null)
      assert(await call(b, 'setKey', 'incorrect-fixture-sync-key', type))
      assert.equal(await call(b, 'setKey', generated.key, type), null)
      assert.equal((await activate(b, type)).error, undefined)
      const [restored] = await b.evaluate(() => window.api.hosts.list())
      assert.equal(restored.id, host.id)
      assert(restored.auth.passwordId)
    }
    assert.notEqual(keys.mysql, keys.postgresql)
    assert.equal((await call(a, 'getConnection', 'mysql')).port, mysql.port)
    assert.equal((await call(a, 'getConnection', 'postgresql')).port, postgres.port)
    assert.equal((await call(a, 'getState', 'postgresql')).enabled, false)
    assert(await call(a, 'clearRemote', 'postgresql'))
    const rename = (page, label) => page.evaluate(async ({ id, label }) => {
      const [current] = await window.api.hosts.list()
      await window.api.hosts.update(id, {
        host: current.host, port: current.port, username: current.username, label, auth: current.auth
      })
    }, { id: host.id, label })
    await rename(a, '远端改动')
    await rename(b, '本地改动')
    assert.equal(await call(a, 'syncNow', 'mysql'), null)
    assert.equal(await call(b, 'syncNow', 'mysql'), null)
    assert.equal((await call(b, 'getState', 'mysql')).lastResult.conflicts, 1)
    assert.equal(await b.evaluate(async () => (await window.api.hosts.list())[0].label), '远端改动')
    await a.evaluate(id => window.api.hosts.delete(id), host.id)
    assert.equal(await call(a, 'syncNow', 'mysql'), null)
    assert.equal(await call(b, 'syncNow', 'mysql'), null)
    assert.equal((await b.evaluate(() => window.api.hosts.list())).length, 0)
    assert.equal(await call(a, 'clearRemote', 'mysql'), null)
    await app.close()
    apps.delete(app)
    const { app: restarted, page } = await launch('source')
    assert.equal((await call(page, 'github', { action: 'state' })).view.activeDatabase, 'mysql')
    for (const connection of [postgres, mysql]) {
      assert.equal((await call(page, 'getConnection', connection.type)).port, connection.port)
      assert.equal((await call(page, 'getState', connection.type)).hasKey, true)
    }
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('tab', { name: '同步', exact: true }).click()
    await page.getByRole('tab', { name: '数据库', exact: true }).click()
    const selector = page.getByRole('combobox', { name: '数据库类型' })
    const selectDatabase = async name => {
      if ((await selector.innerText()) === name) return
      await selector.click()
      await page.getByRole('option', { name, exact: true }).click()
    }
    await selectDatabase('PostgreSQL')
    const apply = page.getByRole('button', { name: '立即同步', exact: true })
    await apply.click()
    const confirmation = page.getByRole('alertdialog', { name: '应用 PostgreSQL 同步' })
    await confirmation.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal((await call(page, 'github', { action: 'state' })).view.activeDatabase, 'mysql')
    await apply.click()
    await confirmation.getByRole('button', { name: '应用并同步', exact: true }).click()
    await page.locator('.sync-status-card').getByText('同步完成', { exact: false }).waitFor()
    assert.equal((await call(page, 'github', { action: 'state' })).view.activeDatabase, 'postgresql')
    await selectDatabase('MySQL')
    assert.equal(await page.locator('#sync-port').inputValue(), String(mysql.port))
    assert.equal(await page.locator('#sync-host').inputValue(), mysql.host)
    assert.equal(await page.locator('#sync-password').inputValue(), '')
    const screenshot = path.join(root, 'MySQL桌面.png')
    await page.screenshot({ path: screenshot, scale: 'css' })
    await restarted.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(300, 400)
      win.setContentSize(480, 720)
    })
    await selector.scrollIntoViewIfNeeded()
    assert(await page.locator('.settings-workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.screenshot({ path: path.join(root, 'MySQL窄窗口.png'), scale: 'css' })
    console.log(`数据库同步验证通过，截图保存于 ${root}`)
  } finally {
    await Promise.allSettled([...apps].map(app => app.close()))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
