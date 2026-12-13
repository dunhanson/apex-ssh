const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Server } = require('ssh2')
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

const key = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs1' })

async function startServer(hostKey, port = 0) {
  const clients = new Set()
  let attempts = 0
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client)
    client.on('error', () => {})
    client.on('close', () => clients.delete(client))
    client.on('authentication', (ctx) => {
      attempts++
      if (ctx.method === 'password' && ctx.password === 'local-test') ctx.accept()
      else ctx.reject(['password'])
    })
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept()
      session.on('pty', (acceptPty) => acceptPty())
      session.on('shell', (acceptShell) => acceptShell().write('本地测试会话\r\n'))
    }))
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
  return {
    port: server.address().port,
    attempts: () => attempts,
    close: () => new Promise((resolve) => { for (const client of clients) client.end(); server.close(resolve) })
  }
}

async function verify() {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-host-trust-'))
  const launch = async () => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    return electron.launch({ executablePath: process.env.APEX_TEST_ELECTRON || require('electron'), args: [path.resolve(__dirname, '..'), '--user-data-dir=' + userData], env })
  }
  let server = await startServer(key())
  let app
  try {
    const savedHost = { id: 'trust-test', label: '本地信任验证', host: '127.0.0.1', port: server.port, username: 'apex', auth: { type: 'password', password: 'local-test' } }
    await fs.writeFile(path.join(userData, 'apex-config.json'), JSON.stringify({ hosts: [savedHost], groups: [], recents: [{ ...savedHost, hostId: savedHost.id, connectedAt: Date.now() }] }))
    app = await launch()
    let page = await app.firstWindow()
    page.on('pageerror', (err) => console.error(err))
    await page.waitForLoadState('domcontentloaded')
    const connect = (id, targetPort = server.port) => page.evaluate(async ({ id, port }) => {
      window.trustTestStatus ??= {}
      window.api.ssh.onStatus(({ sessionId, status, message }) => { window.trustTestStatus[sessionId] = status; window.trustTestMessage = message })
      await window.api.ssh.connect(id, { host: '127.0.0.1', port, username: 'apex', label: '本地验证', auth: { type: 'password', password: 'local-test' } }, { cols: 80, rows: 24 })
    }, { id, port: targetPort })
    const status = (id, state) => page.waitForFunction(({ id, state }) => window.trustTestStatus?.[id] === state, { id, state })
    const dialog = () => page.getByRole('alertdialog')
    const first = () => dialog().getByRole('heading', { name: /确认主机身份|Verify host identity/ }).waitFor({ timeout: 8000 })
    await page.locator('.launcher-host').first().click()
    await first().catch(async (err) => { console.error(await page.evaluate(() => ({ status: window.trustTestStatus, message: window.trustTestMessage }))); throw err })
    assert.equal(server.attempts(), 0)
    await page.screenshot({ path: path.join(userData, '主机信任.png') })
    assert.equal(await dialog().getByRole('button', { name: /取消|Cancel/ }).evaluate((el) => el === document.activeElement), true)
    await page.keyboard.press('Escape')
    await dialog().waitFor({ state: 'hidden' })
    assert.equal(server.attempts(), 0)
    await connect('accept')
    await first()
    await dialog().getByRole('button', { name: /信任并保存|Trust and save/ }).click()
    await status('accept', 'connected')
    assert.ok(server.attempts() > 0)
    const filename = path.join(userData, 'known_hosts.json')
    const records = JSON.parse(await fs.readFile(filename, 'utf8'))
    assert.equal(records.length, 1)
    assert.equal(records[0].port, server.port)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await connect('restart')
    await status('restart', 'connected')
    await page.locator('.launcher-host').first().click()
    const toolbar = page.locator('.session-info-actions')
    const tunnels = toolbar.getByRole('button', { name: /^(隧道|Tunnels?)$/ })
    await tunnels.waitFor()
    const styles = await toolbar.evaluate((element) => [...element.querySelectorAll('button')].map((button) => {
      const style = getComputedStyle(button)
      const icon = button.querySelector('svg').getBoundingClientRect()
      return {
        height: button.getBoundingClientRect().height,
        radius: style.borderRadius,
        padding: style.padding,
        font: getComputedStyle(button.querySelector('span')).font,
        icon: [icon.width, icon.height]
      }
    }))
    assert.equal(styles.length, 3)
    assert.deepEqual(styles[0], styles[1])
    assert.deepEqual(styles[0], styles[2])
    assert.equal(await tunnels.locator('.lucide-arrow-right-left').count(), 1)
    await toolbar.screenshot({ path: path.join(userData, '会话工具栏.png') })
    await tunnels.focus()
    await page.keyboard.press('Enter')
    const tunnelDialog = page.getByRole('dialog', { name: /^(隧道|Tunnels?)$/ })
    await tunnelDialog.waitFor()
    await page.keyboard.press('Escape')
    await tunnelDialog.waitFor({ state: 'hidden' })
    assert.equal(await tunnels.evaluate((element) => element === document.activeElement), true)
    assert.equal(await dialog().count(), 0)
    const port = server.port
    await server.close()
    server = await startServer(key(), port)
    await connect('changed')
    await dialog().getByRole('heading', { name: /主机指纹已变更|Host fingerprint changed/ }).waitFor()
    await status('changed', 'error')
    assert.equal(server.attempts(), 0)
    await page.screenshot({ path: path.join(userData, '主机信任.png') })
    assert.equal(await dialog().getByText(/SHA256:/).count(), 2)
    await dialog().getByRole('button', { name: /关闭|Close/ }).click()
    await page.getByRole('button', { name: /^(设置|Settings)$/ }).click()
    await page.getByRole('tab', { name: /^(信任|Trust)$/ }).click()
    const list = page.getByRole('list', { name: /^(已信任主机|Trusted hosts)$/ })
    const remove = list.getByRole('button', { name: /^(移除信任|Remove trust)/ })
    await list.getByText(/^SHA256:/).waitFor()
    await page.screenshot({ path: path.join(userData, '信任列表桌面.png') })
    const mainWindow = await app.browserWindow(page)
    const originalSize = await mainWindow.evaluate((win) => win.getContentSize())
    const originalMinimum = await mainWindow.evaluate((win) => win.getMinimumSize())
    await mainWindow.evaluate((win) => {
      win.setMinimumSize(300, 400)
      win.setContentSize(360, 650)
    })
    await page.waitForFunction(() => innerWidth <= 360)
    assert.equal(await list.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
    }), true)
    await page.screenshot({ path: path.join(userData, '信任列表窄窗口.png') })
    await mainWindow.evaluate((win, [size, minimum]) => {
      win.setMinimumSize(...minimum)
      win.setContentSize(...size)
    }, [originalSize, originalMinimum])
    await remove.click()
    await dialog().getByRole('button', { name: /^(取消|Cancel)$/ }).click()
    await remove.click()
    await dialog().getByRole('button', { name: /^(移除信任|Remove trust)$/ }).click()
    await page.getByText(/暂无信任记录|No trusted hosts/).waitFor()
    await page.keyboard.press('Escape')
    await connect('removed')
    await first().catch(async (err) => { console.error(await page.evaluate(() => ({ status: window.trustTestStatus, message: window.trustTestMessage }))); throw err })
    assert.equal(server.attempts(), 0)
    const second = await startServer(key())
    try {
      await connect('another-port', second.port)
      await dialog().getByRole('button', { name: /信任并保存|Trust and save/ }).click()
      await status('removed', 'connected')
      await first()
      assert.equal(second.attempts(), 0)
      await dialog().getByRole('button', { name: /信任并保存|Trust and save/ }).click()
      await status('another-port', 'connected')
      assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).length, 2)
      const before = second.attempts()
      await fs.writeFile(filename, '{corrupted')
      await connect('bad-store', second.port)
      await status('bad-store', 'error')
      assert.equal(second.attempts(), before)
      assert.equal(await fs.readFile(filename, 'utf8'), '{corrupted')
    } finally {
      await second.close()
    }
    await fs.unlink(filename)
    await connect('save-failed')
    await first()
    await fs.mkdir(filename)
    const before = server.attempts()
    await dialog().getByRole('button', { name: /信任并保存|Trust and save/ }).click()
    await status('save-failed', 'error')
    assert.equal(server.attempts(), before)
    await fs.rmdir(filename)
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed())
      win.setMinimumSize(300, 400)
      win.setContentSize(360, 650)
    })
    await connect('narrow')
    await first()
    assert.equal(await dialog().evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
    }), true)
    await page.screenshot({ path: path.join(userData, '窄窗口主机信任.png') })
    console.log('真实 Electron 与本地 SSH 验证通过。截图与隔离配置目录：' + userData)
  } finally {
    await app?.close()
    await server.close()
  }
}

verify().catch((error) => { console.error(error); process.exitCode = 1 })
