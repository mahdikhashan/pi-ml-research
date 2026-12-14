// Syntax colouring for the Files page: highlight.js with the languages write_code can write.
import hljs from 'highlight.js/lib/core'
import ini from 'highlight.js/lib/languages/ini' // toml
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'

hljs.registerLanguage('python', python)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('toml', ini)

const LANGUAGES: Record<string, string> = { py: 'python', md: 'markdown', toml: 'toml' }

/** The file as one piece of HTML per line (the text in it escaped). A token that runs over several lines, such as a
 *  docstring, is closed at each line end and opened again on the next. */
export function highlightLines(path: string, content: string): string[] {
  const text = content.replace(/\n$/, '')
  const language = LANGUAGES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()]
  const html = language
    ? hljs.highlight(text, { language, ignoreIllegals: true }).value
    : text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const open: string[] = []
  return html.split('\n').map((line) => {
    const start = open.join('')
    for (const [tag] of line.matchAll(/<\/?span[^>]*>/g)) tag[1] === '/' ? open.pop() : open.push(tag)
    return start + line + '</span>'.repeat(open.length)
  })
}
