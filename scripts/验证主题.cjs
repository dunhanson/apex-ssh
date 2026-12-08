const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-theme-'))
  const profile = path.join(folder, 'profile')
  await fs.mkdir(profile)
  await fs.writeFile(path.join(profile, 'apex-settings.json'), JSON.stringify({ settings: { language: 'zh-CN' } }))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const launch = () => electron.launch({ executablePath: require('electron'), args: [path.resolve(__dirname, '..'), `--user-data-dir=${profile}`], env })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const openAppearance = async () => {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.getByRole('tab', { name: '界面', exact: true }).click()
      return page.getByRole('combobox', { name: '主题', exact: true })
    }
    const background = { light: 'rgb(247, 247, 248)', dark: 'rgb(0, 0, 0)' }
    const waitTheme = (target, mode) => target.waitForFunction(({ mode, color }) =>
      getComputedStyle(document.documentElement).colorScheme === mode && getComputedStyle(document.body).backgroundColor === color,
    { mode, color: background[mode] })
    let control = await openAppearance()
    assert.equal(await control.innerText(), '自动')
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'system')
    await waitTheme(page, await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors ? 'dark' : 'light'))
    // 在一个独立 Electron 窗口中提供会话快照，只验证界面和 xterm，不连接 SSH。
    const rendererURL = page.url()
    const [sessionWindow] = await Promise.all([
      app.waitForEvent('window'),
      app.evaluate(async ({ ipcMain, BrowserWindow }, { rendererURL, preload }) => {
        let tick = 0
        ipcMain.removeHandler('ssh:exec')
        ipcMain.handle('ssh:exec', (_event, _id, command) => {
          let stdout = '1000'
          if (command.includes('cpu_model=')) {
            stdout = 'os=Linux\ncpu_model=Fixture\ncpu_threads=4\ncpu_cores=4\nmem_total=1024000\ndisk_total=1024000\nnet_ifaces=eth0'
          } else if (command.includes('cpu_total=')) {
            tick += 1
            stdout = `cpu_total=${1000 * tick}\ncpu_idle=${600 * tick}\nmem_total=1024000\nmem_avail=512000\ndisk_total=1024000\ndisk_used=200000\nnet_iface=eth0\nnet_rx=${1000 * tick}\nnet_tx=${500 * tick}`
          }
          return { code: 0, stdout, stderr: '' }
        })
        ipcMain.removeHandler('sftp:home')
        ipcMain.handle('sftp:home', () => '/fixture')
        ipcMain.removeHandler('sftp:list')
        ipcMain.handle('sftp:list', () => ({ path: '/fixture', entries: [{ name: 'fixture.txt', path: '/fixture/fixture.txt', type: 'file', size: 1024, mtime: 1, permissions: 'rw-r--r--' }] }))
        ipcMain.removeHandler('session:attach')
        ipcMain.handle('session:attach', () => ({ host: { id: 'test', label: '主题测试', host: 'test.invalid', port: 22, username: 'test' }, snapshot: 'Theme test\r\n' }))
        const win = new BrowserWindow({ show: true, width: 950, height: 640, webPreferences: { preload, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
        await win.loadURL(`${rendererURL}?detached=theme-test`)
      }, { rendererURL, preload: path.resolve(__dirname, '../out/preload/index.js') })
    ])
    const choose = async (label) => {
      await control.click()
      await page.getByRole('option', { name: label, exact: true }).click()
    }
    const terminal = sessionWindow.locator('.xterm').first()
    await terminal.waitFor({ state: 'attached', timeout: 8000 })
    const waitTerminal = (mode) => sessionWindow.waitForFunction(expected => {
      const layers = document.querySelectorAll('.xterm .xterm-scrollable-element, .xterm .xterm-viewport')
      return layers.length === 2 && [...layers].every(layer => getComputedStyle(layer).backgroundColor === expected)
    }, background[mode], { timeout: 4000 })
    const checkGitHubIcon = async () => {
      const button = page.getByRole('button', { name: 'GitHub', exact: true })
      const updateButton = page.getByRole('button', { name: '检查更新', exact: true })
      const updateIcon = await updateButton.locator('[data-icon="inline-start"]').boundingBox()
      assert.equal(updateIcon?.width, 16)
      assert.equal(updateIcon?.height, 16)
      await button.scrollIntoViewIfNeeded()
      const check = async () => {
        const appearance = await button.evaluate(el => {
          const icon = el.querySelector('[aria-hidden="true"]')
          if (!icon) return null
          const buttonStyle = getComputedStyle(el)
          const iconStyle = getComputedStyle(icon)
          const sample = document.createElement('canvas').getContext('2d')
          const luminance = color => {
            sample.fillStyle = color
            sample.fillRect(0, 0, 1, 1)
            const rgb = [...sample.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(value => value / 255)
            const [r, g, b] = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
          }
          const colors = [iconStyle.backgroundColor, buttonStyle.backgroundColor].map(luminance)
          return {
            color: iconStyle.backgroundColor,
            textColor: buttonStyle.color,
            contrast: (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05),
            mask: iconStyle.maskImage,
            width: icon.getBoundingClientRect().width,
            height: icon.getBoundingClientRect().height
          }
        })
        assert(appearance, 'GitHub 按钮缺少装饰图标')
        assert.equal(appearance.color, appearance.textColor)
        assert(appearance.contrast >= 3, `GitHub 图标对比度不足：${appearance.contrast}`)
        assert.match(appearance.mask, /^url\(/)
        assert.equal(appearance.width, updateIcon.width)
        assert.equal(appearance.height, updateIcon.height)
      }
      await check()
      await button.hover()
      await check()
      const about = page.getByRole('tab', { name: '关于', exact: true })
      await about.hover()
      await updateButton.focus()
      await page.keyboard.press('Tab')
      assert(await button.evaluate(el => el.matches(':focus-visible')))
      await check()
    }
    for (const [mode, label] of [['light', '浅色'], ['dark', '深色']]) {
      await choose(label)
      await Promise.all([waitTheme(page, mode), waitTheme(sessionWindow, mode), waitTerminal(mode)])
      await page.screenshot({ path: path.join(folder, `${label}.png`), scale: 'css', animations: 'disabled' })
      await page.getByRole('tab', { name: '关于', exact: true }).click()
      await checkGitHubIcon()
      await page.screenshot({ path: path.join(folder, `${label}关于.png`), scale: 'css', animations: 'disabled' })
      await page.getByRole('tab', { name: '界面', exact: true }).click()
    }
    await choose('浅色')
    await waitTerminal('light')
    await sessionWindow.screenshot({ path: path.join(folder, '浅色终端.png'), scale: 'css' })
    await sessionWindow.getByRole('button', { name: '监控', exact: true }).click()
    const legend = sessionWindow.locator('.bg-viz-surface\\/90')
    await legend.waitFor()
    assert(await legend.evaluate(el => {
      const sample = document.createElement('canvas').getContext('2d')
      sample.fillStyle = getComputedStyle(el).backgroundColor
      sample.fillRect(0, 0, 1, 1)
      return sample.getImageData(0, 0, 1, 1).data[0]
    }) >= 245)
    await sessionWindow.screenshot({ path: path.join(folder, '浅色监控.png'), scale: 'css' })
    await sessionWindow.getByRole('button', { name: 'SFTP', exact: true }).click()
    await sessionWindow.getByText('fixture.txt', { exact: true }).waitFor()
    await sessionWindow.screenshot({ path: path.join(folder, '浅色文件传输.png'), scale: 'css' })
    const workspace = page.locator('.settings-workspace')
    for (const name of ['终端', '界面', '监控', '传输', '备份', '同步', '关于']) {
      await page.getByRole('tab', { name, exact: true }).click()
      assert.equal(await workspace.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)')
    }
    await page.getByRole('tab', { name: '界面', exact: true }).click()
    await choose('自动')
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'system')
    for (const mode of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, mode) => {
        Object.defineProperty(nativeTheme, 'shouldUseDarkColors', { configurable: true, value: mode === 'dark' })
        nativeTheme.emit('updated')
      }, mode)
      await Promise.all([waitTheme(page, mode), waitTheme(sessionWindow, mode), waitTerminal(mode)])
    }
    await app.evaluate(({ nativeTheme }) => {
      Reflect.deleteProperty(nativeTheme, 'shouldUseDarkColors')
      nativeTheme.emit('updated')
    })
    await choose('浅色')
    await waitTheme(page, 'light')
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await waitTheme(page, 'light')
    control = await openAppearance()
    assert.equal(await control.innerText(), '浅色')
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(300, 400)
      win.setContentSize(480, 720)
    })
    await control.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.settings-workspace-content')
      return viewport && viewport.scrollWidth <= viewport.clientWidth
    })
    await page.screenshot({ path: path.join(folder, '浅色窄窗口.png'), scale: 'css', animations: 'disabled' })
    await page.getByRole('tab', { name: '关于', exact: true }).click()
    await checkGitHubIcon()
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.settings-workspace-content')
      return viewport && viewport.scrollWidth <= viewport.clientWidth
    })
    await page.screenshot({ path: path.join(folder, '浅色窄窗口关于.png'), scale: 'css', animations: 'disabled' })
    console.log(`主题验证通过，截图保存在 ${folder}`)
  } finally {
    await app.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
