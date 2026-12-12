export type ReleaseLanguage = 'zh-CN' | 'en-US'
export type ReleaseBlock = { type: 'list'; items: string[] } | { type: 'paragraph'; text: string }
export type ReleaseGroup = { heading?: string; blocks: ReleaseBlock[] }

const titles: Record<ReleaseLanguage, string> = { 'zh-CN': '本版更新', 'en-US': "What's New" }

/** 读取发布规范中的一个语种，正文交给 React 以文本呈现。 */
export function localizedReleaseNotes(body: string, preferred: ReleaseLanguage) {
  const sections = body.replace(/\r\n/g, '\n').split(/^##[ \t]+/m).slice(1)
  const fallback = preferred === 'zh-CN' ? 'en-US' : 'zh-CN'
  for (const language of [preferred, fallback] as const) {
    const title = titles[language]
    const section = sections.find((entry) => entry.split('\n', 1)[0].trim() === title)
    if (!section) continue

    const groups: ReleaseGroup[] = []
    const chunks = section.split(/^###[ \t]+/m)
    for (const [index, chunk] of chunks.entries()) {
      const [heading, ...lines] = chunk.split('\n')
      const blocks: ReleaseBlock[] = []
      for (const line of lines) {
        const item = /^[ \t]*[-*+]\s+(.*)$/.exec(line)
        const previous = blocks.at(-1)
        if (item) {
          if (previous?.type === 'list') previous.items.push(item[1])
          else blocks.push({ type: 'list', items: [item[1]] })
        } else if (line.trim()) {
          if (/^[ \t]/.test(line) && previous?.type === 'list') {
            previous.items[previous.items.length - 1] += ` ${line.trim()}`
          } else blocks.push({ type: 'paragraph', text: line.trim() })
        }
      }
      if (blocks.length) groups.push({ heading: index ? heading.trim() : undefined, blocks })
    }
    if (groups.length) return { language, title, groups }
  }
  return undefined
}
