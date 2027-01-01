import { Script } from 'node:vm'
import { Lang, parse } from '@ast-grep/napi'

// Only compile ordinary inline scripts. Never load dependencies, execute code or return its text.
export function inlineScripts(html: string): { checks: string[]; failure?: string } {
  const skipped = { checks: ['index.html — синтаксис встроенного JavaScript не проверен'] }
  try {
    const scripts = parse(Lang.Html, html)
      .root()
      .findAll({ rule: { kind: 'script_element' } })
    let checked = 0
    for (const [index, script] of scripts.entries()) {
      const children = script.children()
      const tag = children.find((node) => node.kind() === 'start_tag')
      const raw = children.find((node) => node.kind() === 'raw_text')
      const code = raw?.text()
      if (!tag || !code?.trim() || !children.some((node) => node.kind() === 'end_tag')) continue
      const attrs = new Map<string, string>()
      for (const attr of tag.children().filter((node) => node.kind() === 'attribute')) {
        const [name, , value] = attr.children()
        attrs.set(
          name.text().toLowerCase(),
          value
            ?.text()
            .replace(/^['"]|['"]$/g, '')
            .trim()
            .toLowerCase() || '',
        )
      }
      const type = attrs.get('type')
      if (attrs.has('src') || (type && !/^(?:text|application)\/(?:java|ecma)script$/.test(type))) continue
      if (!type && attrs.get('language') && !/^javascript$/i.test(attrs.get('language')!)) continue
      try {
        new Script(code, { filename: 'studio-inline.js' })
        checked++
      } catch (error) {
        if (!(error instanceof SyntaxError)) return skipped
        const line = Number(/^studio-inline\.js:(\d+)/m.exec(error.stack || '')?.[1])
        const failure =
          'index.html — синтаксическая ошибка JavaScript в теге script №' +
          (index + 1) +
          (raw && line > 0 ? ', строка HTML ' + (raw.range().start.line + line) : '')
        return { checks: [failure], failure }
      }
    }
    return {
      checks: checked
        ? ['index.html — синтаксис обычных встроенных JS-скриптов проверен (' + checked + '), без запуска']
        : [],
    }
  } catch {
    return skipped
  }
}
