const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const net = require('node:net')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Server, utils: { sftp: { STATUS_CODE } } } = require('ssh2')
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

async function server(forwardTo, allowRemote = false) {
  const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs1' })
  const clients = new Set()
  const forwards = []
  const listeners = new Set()
  const instance = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client)
    client.on('error', () => {})
    client.on('close', () => clients.delete(client))
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === 'local-jump-test') ctx.accept()
      else if (ctx.method === 'keyboard-interactive') ctx.prompt([{ prompt: 'Verification code:', echo: false }], ([value]) => {
        if (value === 'local-otp') ctx.accept()
        else ctx.reject()
      })
      else ctx.reject(['password', 'keyboard-interactive'])
    })
    client.on('ready', () => {
      const remote = new Map()
      client.once('close', () => { for (const listener of remote.values()) listener.close() })
      client.on('request', (accept, reject, name, info) => {
        if (!allowRemote || info.bindAddr !== '127.0.0.1') { reject?.(); return }
        if (name === 'tcpip-forward') {
          const listener = net.createServer((socket) => client.forwardOut(info.bindAddr, info.bindPort,
            socket.remoteAddress, socket.remotePort, (error, channel) => {
              if (error) socket.destroy()
              else bridge(socket, channel)
            }))
          listener.on('error', () => reject?.())
          listener.on('close', () => listeners.delete(listener))
          listeners.add(listener)
          listener.listen(info.bindPort, info.bindAddr, () => { remote.set(info.bindPort, listener); accept?.() })
        } else if (name === 'cancel-tcpip-forward' && remote.has(info.bindPort)) {
          remote.get(info.bindPort).close(() => accept?.())
          remote.delete(info.bindPort)
        } else reject?.()
      })
      client.on('tcpip', (accept, reject, { destIP, destPort }) => {
        if (!['127.0.0.1', 'localhost'].includes(destIP) || destPort !== forwardTo) { reject(); return }
        const socket = net.connect(destPort, '127.0.0.1')
        const earlyError = () => reject()
        socket.once('error', earlyError)
        socket.once('connect', () => {
          socket.removeListener('error', earlyError)
          forwards.push(destPort)
          const channel = accept()
          bridge(socket, channel)
        })
      })
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (acceptPty) => acceptPty())
        session.on('shell', (acceptShell) => acceptShell().write('Local connectivity check\r\n'))
        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp()
          const directory = Buffer.from('test-directory')
          let listed = false
          sftp.on('REALPATH', (id) => sftp.name(id, [{ filename: '/fixture', longname: '/fixture', attrs: {} }]))
          sftp.on('OPENDIR', (id) => { listed = false; sftp.handle(id, directory) })
          sftp.on('READDIR', (id) => {
            if (listed) sftp.status(id, STATUS_CODE.EOF)
            else {
              listed = true
              sftp.name(id, [{ filename: 'fixture.txt', longname: 'fixture.txt', attrs: { mode: 0o100644, size: 7 } }])
            }
          })
          sftp.on('CLOSE', (id) => sftp.status(id, STATUS_CODE.OK))
        })
      })
    })
  })
  await new Promise((resolve, reject) => { instance.once('error', reject); instance.listen(0, '127.0.0.1', resolve) })
  return { port: instance.address().port, clients, forwards, listeners,
    close: () => new Promise((resolve) => { for (const client of clients) client.end(); instance.close(resolve) }) }
}

function bridge(socket, channel) {
  socket.on('error', () => channel.destroy())
  channel.on('error', () => socket.destroy())
  socket.on('close', () => channel.destroy())
  channel.on('close', () => socket.destroy())
  channel.pipe(socket).pipe(channel)
}

async function listen(listener) {
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
  return listener.address().port
}

async function freePort() {
  const listener = net.createServer()
  const port = await listen(listener)
  await new Promise((resolve) => listener.close(resolve))
  return port
}

async function connectTcp(port) {
  const socket = net.connect(port, '127.0.0.1')
  socket.on('error', () => {})
  socket.setTimeout(5000, () => socket.destroy(new Error('测试连接超时')))
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  return socket
}

function read(socket, size) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { socket.off('readable', available); socket.off('close', closed) }
    const closed = () => { cleanup(); reject(new Error('测试连接提前关闭')) }
    const available = () => { const data = socket.read(size); if (data) { cleanup(); resolve(data) } }
    if (socket.destroyed) { closed(); return }
    socket.on('readable', available); socket.once('close', closed); available()
  })
}

function int32(value) { const buffer = Buffer.alloc(4); buffer.writeInt32BE(value); return buffer }

async function assertPostgres(socket) {
  const startup = Buffer.from('user\0postgres\0database\0postgres\0\0')
  socket.write(Buffer.concat([int32(startup.length + 8), int32(196608), startup]))
  const message = async () => {
    const header = await read(socket, 5)
    const size = header.readInt32BE(1) - 4
    return [String.fromCharCode(header[0]), size ? await read(socket, size) : Buffer.alloc(0)]
  }
  for (;;) {
    const [type, body] = await message()
    if (type === 'R') assert.equal(body.readInt32BE(), 0, '隔离数据库应使用测试信任模式')
    if (type === 'E') throw new Error(body.toString())
    if (type === 'Z') break
  }
  const sql = Buffer.from('SELECT 42 AS apex_check\0')
  socket.write(Buffer.concat([Buffer.from('Q'), int32(sql.length + 4), sql]))
  let row
  for (;;) {
    const [type, body] = await message()
    if (type === 'D') row = body.subarray(6).toString()
    if (type === 'E') throw new Error(body.toString())
    if (type === 'Z') break
  }
  assert.equal(row, '42')
}

async function verify() {
  const databasePort = Number(process.env.APEX_TEST_POSTGRES_PORT)
  const target = await server(databasePort, Boolean(databasePort))
  const inner = await server(target.port)
  const outer = await server(inner.port)
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-jump-'))
  const host = (id, port) => ({ id, label: id, host: '127.0.0.1', port, username: 'test', auth: { type: 'password', password: 'local-jump-test' } })
  const saved = (hostId) => ({ type: 'saved', hostId })
  const direct = (port) => ({ type: 'direct', host: '127.0.0.1', port, username: 'test', auth: { type: 'password' } })
  await fs.writeFile(path.join(userData, 'apex-config.json'), JSON.stringify({ hosts: [host('outer', outer.port), host('inner', inner.port)], groups: [] }))
  let app
  try {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    app = await electron.launch({ executablePath: process.env.APEX_TEST_ELECTRON || require('electron'), args: [path.resolve(__dirname, '..'), `--user-data-dir=${userData}`], env })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const connect = (id, config) => page.evaluate(async ({ id, config }) => {
      if (!window.jumpStatuses) {
        window.jumpStatuses = []
        window.api.ssh.onStatus((event) => window.jumpStatuses.push(event))
      }
      await window.api.ssh.connect(id, config, { cols: 80, rows: 24 })
    }, { id, config })
    const state = (id, status) => page.waitForFunction(({ id, status }) => window.jumpStatuses.filter((item) => item.sessionId === id).at(-1)?.status === status, { id, status })
    const trust = async (port) => {
      const dialog = page.getByRole('alertdialog')
      await dialog.getByText(String(port), { exact: true }).waitFor()
      await dialog.getByRole('button', { name: /信任并保存|Trust and save/ }).click()
    }
    await connect('multi', { ...host('multi', target.port), jumps: [saved('outer'), direct(inner.port)] })
    await trust(outer.port)
    await trust(inner.port)
    const answer = page.getByLabel('Verification code:')
    await answer.fill('local-otp')
    await answer.press('Enter')
    await trust(target.port)
    await state('multi', 'connected')
    const listed = await page.evaluate(() => window.api.sftp.list('multi', '/fixture'))
    assert.ok(listed.entries.some((entry) => entry.name === 'fixture.txt'), JSON.stringify(listed))
    assert.deepEqual(outer.forwards, [inner.port])
    assert.deepEqual(inner.forwards, [target.port])
    const statuses = await page.evaluate(() => window.jumpStatuses)
    assert.ok(statuses.some(({ message }) => message?.includes('连接跳板 1')))
    assert.ok(statuses.some(({ message }) => message?.includes('连接跳板 2')))
    assert.ok(statuses.some(({ message }) => message?.includes('连接目标')))
    if (databasePort) {
      const control = (action, id = 'multi') => page.evaluate(({ id, action }) => window.api.ssh.tunnelAction(id, action), { id, action })
      const listenPort = await freePort()
      const rule = { id: 'db', kind: 'local', port: listenPort, target: '127.0.0.1', targetPort: databasePort, autoStart: false }
      await control({ type: 'add', rule })
      assert.equal((await control({ type: 'start', id: 'db' }))[0].status, 'running')
      const local = await connectTcp(listenPort)
      await assertPostgres(local)
      local.destroy()
      const socksPort = await freePort()
      await control({ type: 'add', rule: { id: 'socks', kind: 'dynamic', port: socksPort, autoStart: false } })
      await control({ type: 'start', id: 'socks' })
      const proxy = await connectTcp(socksPort)
      proxy.write(Buffer.from([5]))
      proxy.write(Buffer.from([1, 0]))
      assert.deepEqual(await read(proxy, 2), Buffer.from([5, 0]))
      const domain = Buffer.from('localhost')
      const buffer = Buffer.alloc(2); buffer.writeUInt16BE(databasePort)
      proxy.write(Buffer.concat([Buffer.from([5, 1, 0, 3, domain.length]), domain, buffer]))
      assert.equal((await read(proxy, 10))[1], 0)
      await assertPostgres(proxy)
      proxy.destroy()
      const remotePort = await freePort()
      await control({ type: 'add', rule: { ...rule, id: 'reverse', kind: 'remote', port: remotePort } })
      const reverseState = await control({ type: 'start', id: 'reverse' })
      assert.equal(reverseState.at(-1).status, 'running', reverseState.at(-1).error)
      const remote = await connectTcp(remotePort)
      await assertPostgres(remote)
      remote.destroy()
      assert.equal((await control({ type: 'stop', id: 'reverse' })).at(-1).status, 'stopped')
      await assert.rejects(connectTcp(remotePort), { code: 'ECONNREFUSED' })
      const occupiedServer = net.createServer()
      const occupiedPort = await listen(occupiedServer)
      try {
        await control({ type: 'add', rule: { ...rule, id: 'occupied', port: occupiedPort } })
        const occupied = (await control({ type: 'start', id: 'occupied' })).at(-1)
        assert.equal(occupied.status, 'failed')
        assert.match(occupied.error, /监听端口已被占用/)
      } finally { await new Promise((resolve) => occupiedServer.close(resolve)) }
      await page.evaluate(() => window.api.ssh.disconnect('multi'))
      await assert.rejects(connectTcp(listenPort), { code: 'ECONNREFUSED' })
      await assert.rejects(connectTcp(socksPort), { code: 'ECONNREFUSED' })
      console.log('MFA、双跳、逐跳指纹校验、三种转发访问 PostgreSQL 与断开清理通过')
    }
    await page.evaluate(() => window.api.ssh.disconnect('multi'))
    for (const item of [outer, inner, target]) {
      const deadline = Date.now() + 3000
      while (item.clients.size && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(item.clients.size, 0)
    }
    await connect('unreachable', { ...host('unreachable', target.port), jumps: [saved('outer')] })
    await state('unreachable', 'error')
    assert.match(await page.evaluate(() => window.jumpStatuses.at(-1).message), /无法建立到目标的通道/)
    await connect('single', { ...host('single', target.port), jumps: [saved('inner')] })
    await state('single', 'connected')
    await connect('bad-hop', { ...host('bad-hop', target.port), jumps: [direct(inner.port)] })
    await page.getByLabel('Verification code:').fill('incorrect-local-code')
    await page.getByLabel('Verification code:').press('Enter')
    await state('bad-hop', 'error')
    assert.match(await page.evaluate(() => window.jumpStatuses.at(-1).message), /跳板 1.*连接失败/)
    await connect('bad-target', { ...host('bad-target', target.port), auth: { type: 'password', password: 'incorrect-local-password' }, jumps: [saved('inner')] })
    await page.getByLabel('Verification code:').fill('incorrect-local-code')
    await page.getByLabel('Verification code:').press('Enter')
    await state('bad-target', 'error')
    assert.match(await page.evaluate(() => window.jumpStatuses.at(-1).message), /目标.*连接失败/)
    await connect('cancel-hop', { ...host('cancel-hop', target.port), jumps: [direct(inner.port)] })
    await page.getByLabel('Verification code:').waitFor()
    await page.keyboard.press('Escape')
    await state('cancel-hop', 'error')
    assert.match(await page.evaluate(() => window.jumpStatuses.filter(({ sessionId }) => sessionId === 'cancel-hop').at(-1).message), /已取消连接验证/)
    const surviving = await page.evaluate(() => window.api.sftp.list('single', '/fixture'))
    assert.ok(surviving.entries.some((entry) => entry.name === 'fixture.txt'))
    console.log('取消跳板认证后，其他会话仍可使用 SFTP')
    console.log('真实跳板机单级、多级、独立信任、MFA、通道失败及断开清理通过')
    await page.getByRole('button', { name: /^(新建连接|New connection)$/ }).click()
    page.setDefaultTimeout(8000)
    const form = page.getByRole('dialog')
    await form.locator('#nc-host').fill('127.0.0.1')
    await form.locator('#nc-port').fill(String(target.port))
    await form.locator('#nc-username').fill('test')
    await form.locator('#nc-label').fill('jump-form-target')
    await form.getByRole('tab', { name: /^(密码|Password)$/ }).click()
    await form.locator('#nc-password').fill('local-jump-test')
    await form.getByRole('switch', { name: /^(跳板机|Jump hosts)$/ }).click()
    await form.getByRole('button', { name: /添加跳板|Add jump host/ }).click()
    await form.getByRole('combobox', { name: /选择跳板\s*1\s*主机|Choose host for Hop 1/ }).click()
    await page.getByRole('option', { name: 'inner', exact: true }).click()
    await form.getByRole('button', { name: /^(创建|Create)$/ }).click()
    await page.getByRole('status').filter({ hasText: '正在连接目标' }).waitFor({ state: 'hidden' })
    const persisted = await page.evaluate(async () => (await window.api.hosts.list()).find((host) => host.label === 'jump-form-target'))
    assert.deepEqual(persisted.jumps, [saved('inner')])
    await page.getByRole('button', { name: /^(配置和连接|Connections)$/ }).first().click()
    await page.getByText('jump-form-target', { exact: true }).last().click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^(编辑|Edit)$/ }).click()
    await page.getByRole('dialog').getByRole('combobox', { name: /选择跳板\s*1\s*主机|Choose host for Hop 1/ }).getByText('inner').waitFor()
    await page.getByRole('dialog').getByRole('button', { name: /^(取消|Cancel)$/ }).click()
    await page.keyboard.press('Escape')
    console.log('正式表单保存与重开通过')
    if (databasePort) {
      await page.getByRole('button', { name: /^(隧道|Tunnels)$/ }).waitFor()
      await page.getByRole('button', { name: /^(隧道|Tunnels)$/ }).click()
      const tunnels = page.getByRole('dialog', { name: /^(隧道|Tunnels)$/ })
      const port = await freePort()
      await tunnels.getByLabel('本地监听端口').fill(String(port))
      await tunnels.getByLabel('目标地址').fill('127.0.0.1')
      await tunnels.getByLabel('目标端口').fill(String(databasePort))
      await tunnels.getByRole('button', { name: '添加规则' }).click()
      const item = tunnels.getByRole('listitem', { name: `本地转发 ${port}` })
      await item.getByRole('switch', { name: '下次自动启动' }).click()
      await tunnels.getByRole('button', { name: '保存到主机' }).click()
      await tunnels.getByRole('status').getByText('已保存到主机。').waitFor()
      assert.ok(await tunnels.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const footer = element.querySelector('[data-slot="button"][data-variant="solid"]').getBoundingClientRect()
        return rect.left >= 0 && rect.right <= innerWidth && footer.bottom <= innerHeight && element.scrollWidth <= element.clientWidth + 1
      }))
      const refreshed = await page.evaluate(async (id) => (await window.api.hosts.list()).find((host) => host.id === id), persisted.id)
      assert.equal(refreshed.tunnels[0].autoStart, true)
      assert.equal(refreshed.tunnels[0].port, port)
      await page.keyboard.press('Escape')
      await connect('auto', refreshed)
      await state('auto', 'connected')
      await page.waitForFunction(async () => (await window.api.ssh.tunnelAction('auto', { type: 'list' }))[0]?.status === 'running')
      const socket = await connectTcp(port)
      await assertPostgres(socket)
      socket.destroy()
      await page.evaluate(() => window.api.ssh.disconnect('auto'))
      await assert.rejects(connectTcp(port), { code: 'ECONNREFUSED' })
      console.log('正式隧道面板保存、重连自动启动及清理通过')
    }

  } finally {
    await app?.close()
    await Promise.all([outer.close(), inner.close(), target.close()])
  }
}
verify().catch((error) => { console.error(error); process.exitCode = 1 })
