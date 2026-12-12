import { describe, expect, it } from 'vitest'
import { localizedReleaseNotes } from './release-notes'

const bilingual = `## 本版更新
### 新增
- 中文新增第一项
- 中文新增第二项

### 修复
- 中文修复

## What's New
### Added
- First English change
- Second English change

### Fixed
- English fix

## Assets
- Do not include this section`

describe('应用内发布说明', () => {
  it('仅展示所选语言的完整条目与分组', () => {
    const notes = localizedReleaseNotes(bilingual.replace(/\n/g, '\r\n'), 'en-US')
    expect(notes).toEqual({
      language: 'en-US', title: "What's New", groups: [
        { heading: 'Added', blocks: [{ type: 'list', items: ['First English change', 'Second English change'] }] },
        { heading: 'Fixed', blocks: [{ type: 'list', items: ['English fix'] }] }
      ]
    })
    expect(localizedReleaseNotes(bilingual, 'zh-CN')?.groups.map(group => group.heading)).toEqual(['新增', '修复'])
  })

  it('回退到已有语种，无法识别时交由发布页处理', () => {
    expect(localizedReleaseNotes('## 本版更新\n### 优化\n- 优化说明', 'en-US')?.language).toBe('zh-CN')
    expect(localizedReleaseNotes('## 本版更新\n\n## Other\n- 内容', 'zh-CN')).toBeUndefined()
  })
})
