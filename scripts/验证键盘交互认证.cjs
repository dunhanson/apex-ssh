const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const { mkdtemp, readdir, readFile, writeFile } = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Server, utils } = require('ssh2')
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

async function verify() {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'apex-keyboard-auth-'))
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  const clientKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  const parsedClientKey = utils.parseKey(clientKey)
  assert.ok(!(parsedClientKey instanceof Error))
  const privateKeyPath = path.join(userData, '测试私钥.pem')
  await writeFile(privateKeyPath, clientKey, { mode: 0o600 })
  const clients = new Set()
  const replies = new Map()
  const otp = { prompt: 'Verification code:', echo: false }
  const server = new Server({ hostKeys: [key] }, (client) => {
    clients.add(client)
    client.on('error', () => {})
    client.on('close', () => clients.delete(client))
    client.on('authentication', (ctx) => {
      if (ctx.username === 'key') {
        if (ctx.method === 'publickey' && ctx.key.data.equals(parsedClientKey.getPublicSSH()) &&
          (!ctx.signature || parsedClientKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) ctx.accept()
        else ctx.reject(['publickey'])
        return
      }
      if (ctx.method !== 'keyboard-interactive') { ctx.reject(['keyboard-interactive']); return }
      const answer = (answers) => { replies.set(ctx.username, [...(replies.get(ctx.username) || []), answers]) }
      const code = (instructions) => ctx.prompt([otp], instructions, (answers) => {
        answer(answers)
        if (answers[0] === 'code-valid') ctx.accept()
        else if (!instructions) code('Try again')
        else ctx.reject()
      })
      if (ctx.username === 'multi') {
        ctx.prompt([{ prompt: 'Account name:', echo: true }, { prompt: 'Password:', echo: false }], (answers) => {
          answer(answers)
          if (answers[0] === 'test-account' && answers[1] === 'test-secret') code('Second factor')
          else ctx.reject()
        })
      } else code('')
    })
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept()
      session.on('pty', (acceptPty) => acceptPty())
      session.on('shell', (acceptShell) => acceptShell().write('Test session\r\n'))
    }))
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  let app
  try {
    app = await electron.launch({ executablePath: process.env.APEX_TEST_ELECTRON || require('electron'), args: [path.resolve(__dirname, '..'), `--user-data-dir=${userData}`], env })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const dialog = page.getByRole('dialog', { name: /连接验证|Connection verification/ })
    const answerField = dialog.getByLabel(otp.prompt)
    const connect = (id, auth = { type: 'password' }) => page.evaluate(async ({ id, port, auth }) => {
      if (!window.testStatuses) {
        window.testStatuses = {}
        window.api.ssh.onStatus(({ sessionId, status }) => { window.testStatuses[sessionId] = status })
      }
      await window.api.ssh.connect(id, { id, label: id, host: '127.0.0.1', port, username: id, auth }, { cols: 80, rows: 24 })
    }, { id, port: server.address().port, auth })
    const status = (id, value) => page.waitForFunction(({ id, value }) => window.testStatuses?.[id] === value, { id, value })
    await connect('single')
    await page.getByRole('button', { name: /信任并保存|Trust and save/ }).click()
    await answerField.waitFor()
    assert.equal(await answerField.getAttribute('type'), 'password')
    await page.waitForFunction(() => document.activeElement?.getAttribute('type') === 'password')
    await answerField.fill('code-valid')
    await answerField.press('Enter')
    await status('single', 'connected')
    assert.deepEqual(replies.get('single'), [['code-valid']])
    await connect('multi')
    await dialog.getByLabel('Account name:').waitFor()
    await connect('cancel')
    assert.equal(await dialog.count(), 1)
    assert.equal(await dialog.getByLabel('Account name:').getAttribute('type'), 'text')
    await dialog.getByLabel('Account name:').fill('test-account')
    await dialog.getByLabel('Password:').fill('test-secret')
    await dialog.getByLabel('Password:').press('Enter')
    await dialog.getByText('cancel@', { exact: false }).waitFor()
    await page.keyboard.press('Escape')
    await status('cancel', 'error')
    assert.equal(replies.has('cancel'), false)
    await dialog.getByText('Second factor').waitFor()
    assert.equal(await answerField.inputValue(), '')
    await answerField.fill('code-valid')
    await answerField.press('Enter')
    await status('multi', 'connected')
    assert.deepEqual(replies.get('multi'), [['test-account', 'test-secret'], ['code-valid']])
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(300, 400)
      win.setContentSize(360, 650)
    })
    await connect('retry')
    await answerField.fill('code-invalid')
    await answerField.press('Enter')
    await dialog.getByText('Try again').waitFor()
    assert.equal(await answerField.inputValue(), '')
    assert.equal(await dialog.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
    }), true)
    await page.screenshot({ path: path.join(userData, '窄窗口认证重试.png') })
    await answerField.fill('code-valid')
    await answerField.press('Enter')
    await status('retry', 'connected')
    assert.deepEqual(replies.get('retry'), [['code-invalid'], ['code-valid']])
    await connect('key', { type: 'key', privateKeyPath })
    await status('key', 'connected')
    assert.equal(await dialog.count(), 0)
    for (const name of await readdir(userData)) {
      if (!/^apex.*\.json$/.test(name)) continue
      const content = await readFile(path.join(userData, name), 'utf8')
      assert.doesNotMatch(content, /test-secret|code-valid|code-invalid/)
    }
    console.log('Electron 键盘交互认证回归通过', userData)
  } finally {
    await app?.close()
    await new Promise((resolve) => { for (const client of clients) client.end(); server.close(resolve) })
  }
}
verify().catch((error) => { console.error(error); process.exitCode = 1 })
