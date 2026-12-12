import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { i18n as I18nInstance } from 'i18next'

let i18n: I18nInstance
let resolveLanguage: typeof import('./i18n').resolveLanguage

beforeAll(async () => {
  vi.stubGlobal('navigator', { language: 'zh-CN' })
  vi.stubGlobal('document', { documentElement: { dataset: {} } })
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    api: {
      settings: {
        get: vi.fn().mockResolvedValue({ language: 'zh-CN' }),
        onChanged: vi.fn(),
        set: vi.fn()
      }
    }
  })

  const languageModule = await import('./i18n')
  i18n = languageModule.default
  resolveLanguage = languageModule.resolveLanguage
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('界面语言自动检测', () => {
  it('按系统偏好顺序选择第一种支持的语言', () => {
    expect(resolveLanguage('system', ['ja-JP', 'zh-CN', 'en-GB'])).toBe('zh-CN')
    expect(resolveLanguage('system', ['fr-FR', 'en-GB', 'zh-CN'])).toBe('en-US')
    expect(resolveLanguage('system', ['fr-FR'])).toBe('en-US')
  })

  it('尊重手动选择的语言', () => {
    expect(resolveLanguage('zh-CN', ['en-US'])).toBe('zh-CN')
    expect(resolveLanguage('en-US', ['zh-CN'])).toBe('en-US')
  })
})

describe('同名项目逐项确认文案', () => {
  it('在中文 sftp 命名空间中可正常解析', () => {
    expect(i18n.getResource('zh-CN', 'translation', 'sftp.uploadConflictTitle')).toBe(
      '远端项目已存在'
    )
    expect(i18n.t('sftp.uploadConflictDesc', { lng: 'zh-CN', name: 'demo.txt' })).toBe(
      '远端已存在同名项目：demo.txt'
    )
    expect(i18n.t('sftp.applyAll', { lng: 'zh-CN' })).toBe('应用所有')
  })

  it('在英文 sftp 命名空间中可正常解析', () => {
    expect(i18n.getResource('en-US', 'translation', 'sftp.uploadConflictTitle')).toBe(
      'Remote item already exists'
    )
    expect(i18n.t('sftp.uploadConflictDesc', { lng: 'en-US', name: 'demo.txt' })).toBe(
      'An item with the same name already exists remotely: demo.txt'
    )
    expect(i18n.t('sftp.applyAll', { lng: 'en-US' })).toBe('Apply to all')
  })
})

describe('关于设置分组文案', () => {
  it('提供中英文应用信息标题', () => {
    expect(i18n.t('settings.appInfo', { lng: 'zh-CN' })).toBe('应用信息')
    expect(i18n.t('settings.appInfo', { lng: 'en-US' })).toBe('Application information')
  })
})

describe('SFTP 文件操作文案', () => {
  it('提供中英文新建、打开和复制操作', () => {
    expect(i18n.t('sftp.newFolder', { lng: 'zh-CN' })).toBe('新建文件夹')
    expect(i18n.t('sftp.menuOpen', { lng: 'zh-CN' })).toBe('打开')
    expect(i18n.t('sftp.menuCopyName', { lng: 'zh-CN' })).toBe('复制名称')
    expect(i18n.t('sftp.newFolder', { lng: 'en-US' })).toBe('New folder')
    expect(i18n.t('sftp.menuOpen', { lng: 'en-US' })).toBe('Open')
    expect(i18n.t('sftp.menuCopyName', { lng: 'en-US' })).toBe('Copy name')
  })
})
