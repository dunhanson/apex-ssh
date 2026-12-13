const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

async function verify() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-alignment-'))
  const screenshots = process.env.APEX_UI_EVIDENCE || profile
  await fs.mkdir(screenshots, { recursive: true })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({
    executablePath: process.env.APEX_TEST_ELECTRON || require('electron'),
    args: [path.resolve(__dirname, '..'), `--user-data-dir=${profile}`],
    env
  })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(7000)
    const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
    const resize = (width, height) => app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.setMinimumSize(1, 1)
      window.setSize(...size)
    }, [width, height])
    await resize(1024, 760)
    await click('新建连接')
    const form = page.getByRole('dialog', { name: '新建连接' })
    const width = (locator) => locator.evaluate((element) => element.getBoundingClientRect().width)
    assert.equal(await width(form), 560)
    assert.equal((await form.boundingBox()).height, 600)
    assert.equal(await form.locator('#nc-username').inputValue(), 'root')
    assert.deepEqual(await form.getByRole('heading', { level: 3 }).allTextContents(), ['连接信息', '认证方式', '整理信息'])
    await page.waitForFunction(() => document.activeElement?.id === 'nc-host')
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(2, 2)
    const importButton = form.getByRole('button', { name: '导入 Config' })
    assert.equal(await width(importButton), 132)
    assert.equal(await importButton.getAttribute('data-variant'), 'secondary')
    assert.equal(await form.locator('label[for="nc-host"]').evaluate((label) => getComputedStyle(label).fontSize), '12px')
    const tabList = form.getByRole('tablist', { name: '认证方式' })
    assert.equal(await width(tabList), 192)
    assert.equal(await tabList.getByRole('tab', { name: '密钥' }).getAttribute('aria-selected'), 'true')
    const sectionOrder = await form.locator('.connection-editor-section').evaluateAll((sections) =>
      sections.map((section) => section.querySelector('h3')?.textContent || (section.textContent.includes('跳板机') ? '跳板机' : null))
    )
    assert.deepEqual(sectionOrder, ['连接信息', '认证方式', '跳板机', '整理信息'])
    assert.equal(await form.getByRole('button', { name: '创建' }).isDisabled(), true)
    await form.screenshot({ path: path.join(screenshots, '正式程序-新建连接.png'), scale: 'css' })
    await importButton.click()
    await page.getByRole('dialog', { name: /导入/ }).waitFor()
    assert.equal(await page.getByRole('dialog', { includeHidden: true }).count(), 2)
    await page.keyboard.press('Escape')
    assert.equal(await form.getByRole('button', { name: '创建' }).isDisabled(), true)
    assert.equal(await form.getByRole('button', { name: '取消' }).getAttribute('data-variant'), 'secondary')
    assert.equal(await width(form.getByRole('tablist', { name: '认证方式' })), 192)
    await resize(360, 650)
    await page.waitForFunction(() => innerWidth === 360)
    await form.getByRole('tab', { name: '密码' }).click()
    assert.equal(await form.locator('#nc-password').count(), 1)
    await form.getByRole('switch', { name: '跳板机' }).click()
    await form.getByRole('button', { name: '添加跳板' }).click()
    const bounds = await form.evaluate((element) => {
      const body = element.querySelector('.connection-editor-body')
      const header = element.querySelector('.connection-editor-header')
      const footer = element.querySelector('.connection-dialog-actions')
      const top = header.getBoundingClientRect().top
      const bottom = footer.getBoundingClientRect().bottom
      body.scrollTop = body.scrollHeight
      return {
        overflow: body.scrollWidth > body.clientWidth + 1,
        scrolled: body.scrollTop > 0,
        headerFixed: header.getBoundingClientRect().top === top,
        footerFixed: footer.getBoundingClientRect().bottom === bottom && bottom <= innerHeight
      }
    })
    assert.deepEqual(bounds, { overflow: false, scrolled: true, headerFixed: true, footerFixed: true })
    await form.screenshot({ path: path.join(screenshots, '正式程序-新建连接窄窗.png') })
    await form.getByRole('button', { name: '取消' }).click()
    await resize(1024, 760)
    await click('配置和连接')
    const hub = page.getByRole('dialog', { name: '配置和连接' })
    assert.equal((await hub.boundingBox()).height, 576)
    assert.equal(await hub.getByRole('button', { name: '连接', exact: true }).getAttribute('data-variant'), 'secondary')
    await hub.screenshot({ path: path.join(screenshots, '正式程序-配置和连接.png') })
    await hub.getByRole('button', { name: '凭证管理' }).click()
    const credentials = page.getByRole('dialog', { name: '凭证管理' })
    assert.equal(await width(credentials), 460)
    assert.equal(await width(credentials.getByRole('tablist')), 192)
    assert.equal(await credentials.getByRole('button', { name: '导入', exact: true }).getAttribute('data-variant'), 'secondary')
    await credentials.getByRole('tab', { name: '密码', exact: true }).click()
    assert.equal(await credentials.getByRole('tab', { name: '密码', exact: true }).getAttribute('aria-selected'), 'true')
    await credentials.getByRole('tab', { name: '密钥', exact: true }).click()
    await credentials.screenshot({ path: path.join(screenshots, '正式程序-凭证管理.png') })
    console.log(`新建连接、配置和连接、凭证管理的 Electron 验收通过。截图目录 ${screenshots}`)
  } finally {
    await app.close()
  }
}

verify().catch((error) => { console.error(error); process.exitCode = 1 })
