/**
 * Splits ABAP source into statements: comments dropped, whitespace outside literals collapsed,
 * colon chains expanded ("METHODS: a, b." becomes "METHODS a" and "METHODS b"), each with the
 * line it starts on. Enough for an outline; not a full ABAP parser.
 */
export interface Statement {
  text: string
  /** 1-based line of the first token */
  line: number
  /** 1-based line of the closing period */
  endLine: number
}

interface RawStatement {
  text: string
  /** source line of every character of text */
  lines: number[]
  endLine: number
}

const LITERAL_DELIMITERS = new Set(["'", "`", "|"])

class Scanner {
  private text = ""
  private lines: number[] = []
  private pendingSpace = false
  readonly statements: RawStatement[] = []

  push(ch: string, line: number) {
    if (this.pendingSpace && this.text) {
      this.text += " "
      this.lines.push(line)
    }
    this.pendingSpace = false
    this.text += ch
    this.lines.push(line)
  }

  space() {
    this.pendingSpace = true
  }

  end(line: number) {
    this.pendingSpace = false
    if (this.text) this.statements.push({ text: this.text, lines: this.lines, endLine: line })
    this.text = ""
    this.lines = []
  }
}

/** index of the literal's closing delimiter, honouring doubled delimiters and template braces */
function literalEnd(source: string, start: number): number {
  const delimiter = source[start]
  let braces = 0
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i]
    if (delimiter === "|") {
      if (ch === "\\") {
        i++
        continue
      }
      if (ch === "{") braces++
      else if (ch === "}") braces = Math.max(0, braces - 1)
      if (braces) continue
    }
    if (ch !== delimiter) continue
    if (delimiter !== "|" && source[i + 1] === delimiter) {
      i++
      continue
    }
    return i
  }
  return source.length - 1
}

function scan(source: string): RawStatement[] {
  const scanner = new Scanner()
  let line = 1
  let lineStart = true
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch === "\n") {
      line++
      lineStart = true
      scanner.space()
      continue
    }
    const atColumnZero = lineStart
    lineStart = false
    if ((atColumnZero && ch === "*") || ch === '"') {
      while (i + 1 < source.length && source[i + 1] !== "\n") i++
      continue
    }
    if (/\s/.test(ch)) {
      scanner.space()
      continue
    }
    if (ch === ".") {
      scanner.end(line)
      continue
    }
    if (!LITERAL_DELIMITERS.has(ch)) {
      scanner.push(ch, line)
      continue
    }
    const end = literalEnd(source, i)
    for (let j = i; j <= end; j++) {
      if (source[j] === "\n") line++
      scanner.push(source[j]!, line)
    }
    i = end
  }
  scanner.end(line)
  return scanner.statements
}

/** positions of `separator` outside literals and parentheses */
function topLevel(text: string, separator: string, first = false): number[] {
  const hits: number[] = []
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (LITERAL_DELIMITERS.has(ch)) {
      i = literalEnd(text, i)
      continue
    }
    if (ch === "(") depth++
    else if (ch === ")") depth = Math.max(0, depth - 1)
    else if (ch === separator && !depth) {
      hits.push(i)
      if (first) break
    }
  }
  return hits
}

function slice(raw: RawStatement, from: number, to: number) {
  let start = from
  while (start < to && raw.text[start] === " ") start++
  return { text: raw.text.slice(start, to).trim(), line: raw.lines[start] ?? raw.lines[0]! }
}

function expandChain(raw: RawStatement): Statement[] {
  const [colon] = topLevel(raw.text, ":", true)
  if (colon === undefined) return [{ text: raw.text, line: raw.lines[0]!, endLine: raw.endLine }]
  const prefix = raw.text.slice(0, colon).trim()
  const rest = raw.text.slice(colon + 1)
  const bounds = [-1, ...topLevel(rest, ","), rest.length]
  const parts: Statement[] = []
  for (let k = 0; k + 1 < bounds.length; k++) {
    const part = slice(raw, colon + 1 + bounds[k]! + 1, colon + 1 + bounds[k + 1]!)
    if (!part.text) continue
    const text = prefix ? `${prefix} ${part.text}` : part.text
    parts.push({ text, line: part.line, endLine: raw.endLine })
  }
  return parts
}

export function splitStatements(source: string): Statement[] {
  return scan(source.replace(/\r\n?/g, "\n")).flatMap(expandChain)
}
