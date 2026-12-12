// Prepare a reply's maths for remark-math. Models write LaTeX as $…$, $$…$$, \(…\) or \[…\]; only the dollar forms
// are understood, a one-line $$…$$ should be a display block, and a price ("$5") must not start a formula.
// Code spans and code blocks are left exactly as they are.

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/

/** A dollar sign before an amount: "$5", "$10,000", "$3M" — but not "$2^n$" or "$1$". */
const PRICE = /(^|[^\\$\w])\$(?=\d[\d,.]*(?:[kKmMbB](?![A-Za-z]))?(?:[\s).,;:!?]|$))/g

function prose(text: string): string {
  return text
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) => `\n$$\n${tex.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, tex: string) => `$${tex.trim()}$`)
    .replace(/^([ \t]*)\$\$(?!\$)(.+?)\$\$[ \t]*$/gm, (_m, pad: string, tex: string) => `${pad}$$\n${pad}${tex.trim()}\n${pad}$$`)
    .replace(PRICE, (m, before: string, offset: number, all: string) => {
      // "$5$" or "$5 = x$" is maths: only escape when no closing dollar follows on the line in a math-like way
      const rest = all.slice(offset + m.length, all.indexOf('\n', offset + m.length) === -1 ? undefined : all.indexOf('\n', offset + m.length))
      return /[=^_\\{}+]/.test(rest.split('$')[0]) && rest.includes('$') ? m : `${before}\\$`
    })
}

export function prepareMath(text: string): string {
  return text.split(CODE).map((part, i) => (i % 2 ? part : prose(part))).join('')
}
