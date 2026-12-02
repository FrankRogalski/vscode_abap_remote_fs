/**
 * Structural outline of ABAP source: class and interface definitions with their sections,
 * method signatures, attributes, constants, types, events and interfaces, the line ranges of
 * method implementations, and FORM / FUNCTION / MODULE blocks. Built from splitStatements.
 */
import { type Statement, splitStatements } from "./abapStatements"

export interface OutlineMember {
  line: number
  /** the declaration as one line, e.g. "METHODS get IMPORTING iv_id TYPE i" */
  text: string
  /** member name in upper case */
  name: string
  /** lines of METHOD ... ENDMETHOD for methods */
  impl?: [number, number]
}

export interface OutlineSection {
  name: string
  members: OutlineMember[]
}

export interface OutlineType {
  kind: "CLASS" | "INTERFACE"
  name: string
  header: string
  lines: [number, number]
  sections: OutlineSection[]
  /** METHOD blocks without a declaration here: interface methods, mostly */
  otherImplementations: OutlineMember[]
}

export interface OutlineBlock {
  kind: string
  text: string
  lines: [number, number]
}

export interface Outline {
  types: OutlineType[]
  blocks: OutlineBlock[]
}

const MEMBER_KEYWORDS = new Set([
  "METHODS",
  "CLASS-METHODS",
  "DATA",
  "CLASS-DATA",
  "CONSTANTS",
  "TYPES",
  "INTERFACES",
  "ALIASES",
  "EVENTS",
  "CLASS-EVENTS"
])
const BLOCKS: Record<string, string> = {
  FORM: "ENDFORM",
  FUNCTION: "ENDFUNCTION",
  MODULE: "ENDMODULE"
}
const SECTION = /^(PUBLIC|PROTECTED|PRIVATE) SECTION$/i

const words = (text: string) => text.split(" ")
const upper = (s: string | undefined) => (s ?? "").toUpperCase()

/** a "TYPES BEGIN OF x" ... "TYPES END OF x" run, collapsed into one member */
interface OpenStructure {
  member: OutlineMember
  depth: number
  components: number
}

class OutlineBuilder {
  readonly outline: Outline = { types: [], blocks: [] }
  private current?: OutlineType
  private section?: OutlineSection
  private structure?: OpenStructure
  private implClass?: string
  private openMethod?: { name: string; line: number }
  private openBlock?: { kind: string; text: string; line: number }
  private readonly impls = new Map<string, Map<string, [number, number]>>()

  add(st: Statement) {
    const w = words(st.text)
    const keyword = upper(w[0])
    if (this.current) return this.inDefinition(st, w, keyword)
    if (this.implClass) return this.inImplementation(st, w, keyword)
    if (this.openBlock) return this.inBlock(st, keyword)
    this.topLevel(st, w, keyword)
  }

  private topLevel(st: Statement, w: string[], keyword: string) {
    const second = upper(w[2])
    if (keyword === "CLASS" && second === "IMPLEMENTATION") {
      this.implClass = upper(w[1])
      return
    }
    const isDefinition = (keyword === "CLASS" && second === "DEFINITION") || keyword === "INTERFACE"
    const forward = / (DEFERRED|LOAD|LOCAL FRIENDS)( |$)/i.test(st.text)
    if (isDefinition && !forward) {
      this.current = {
        kind: keyword as "CLASS" | "INTERFACE",
        name: upper(w[1]),
        header: st.text,
        lines: [st.line, st.endLine],
        sections: [],
        otherImplementations: []
      }
      this.section = undefined
      this.outline.types.push(this.current)
      return
    }
    if (BLOCKS[keyword]) this.openBlock = { kind: keyword, text: st.text, line: st.line }
    else if (keyword === "INCLUDE" && !/^(TYPE|STRUCTURE)$/i.test(w[1] ?? ""))
      this.outline.blocks.push({ kind: keyword, text: st.text, lines: [st.line, st.line] })
  }

  private inBlock(st: Statement, keyword: string) {
    const block = this.openBlock!
    if (keyword !== BLOCKS[block.kind]) return
    this.outline.blocks.push({
      kind: block.kind,
      text: block.text,
      lines: [block.line, st.endLine]
    })
    this.openBlock = undefined
  }

  private inDefinition(st: Statement, w: string[], keyword: string) {
    const type = this.current!
    if (keyword === `END${type.kind}`) {
      type.lines[1] = st.endLine
      this.current = undefined
      this.structure = undefined
      return
    }
    if (SECTION.test(st.text)) {
      this.section = { name: `${upper(w[0])} SECTION`, members: [] }
      type.sections.push(this.section)
      return
    }
    if (this.structure) return this.inStructure(w)
    if (!MEMBER_KEYWORDS.has(keyword)) return
    const member: OutlineMember = { line: st.line, text: st.text, name: upper(w[1]) }
    if (upper(w[1]) === "BEGIN" && upper(w[2]) === "OF") {
      member.name = upper(w[3]) === "ENUM" ? upper(w[4]) : upper(w[3])
      this.structure = { member, depth: 1, components: 0 }
    }
    this.memberSection().members.push(member)
  }

  private inStructure(w: string[]) {
    const s = this.structure!
    const [a, b] = [upper(w[1]), upper(w[2])]
    const isEnd = a === "END" && b === "OF"
    if (s.depth === 1 && !isEnd) s.components++
    if (a === "BEGIN" && b === "OF") s.depth++
    else if (isEnd) s.depth--
    if (s.depth > 0) return
    s.member.text = `${s.member.text} … END OF ${s.member.name.toLowerCase()} (${s.components} components)`
    this.structure = undefined
  }

  /** interfaces have no sections: their members go into an unnamed one */
  private memberSection(): OutlineSection {
    if (this.section) return this.section
    this.section = { name: "", members: [] }
    this.current!.sections.push(this.section)
    return this.section
  }

  private inImplementation(st: Statement, w: string[], keyword: string) {
    if (keyword === "ENDCLASS") {
      this.implClass = undefined
      return
    }
    if (keyword === "METHOD") {
      this.openMethod = { name: upper(w[1]), line: st.line }
      return
    }
    if (keyword !== "ENDMETHOD" || !this.openMethod) return
    const forClass = this.impls.get(this.implClass!) ?? new Map<string, [number, number]>()
    forClass.set(this.openMethod.name, [this.openMethod.line, st.endLine])
    this.impls.set(this.implClass!, forClass)
    this.openMethod = undefined
  }

  /** attach METHOD ... ENDMETHOD ranges to their declarations */
  finish(): Outline {
    for (const type of this.outline.types) {
      const impls = new Map(this.impls.get(type.name) ?? [])
      for (const m of type.sections.flatMap(s => s.members)) {
        if (!/^(CLASS-)?METHODS /i.test(m.text)) continue
        const range = impls.get(m.name)
        if (!range) continue
        m.impl = range
        impls.delete(m.name)
      }
      for (const [name, range] of impls)
        type.otherImplementations.push({
          line: range[0],
          text: `METHOD ${name.toLowerCase()}`,
          name,
          impl: range
        })
    }
    return this.outline
  }
}

export function buildOutline(source: string): Outline {
  const builder = new OutlineBuilder()
  for (const st of splitStatements(source)) builder.add(st)
  return builder.finish()
}

const range = ([a, b]: [number, number]) => (a === b ? `L${a}` : `L${a}-${b}`)

function renderMember(m: OutlineMember, indent: string) {
  const impl = m.impl ? ` → impl ${range(m.impl)}` : ""
  return `${indent}L${m.line} ${m.text}${impl}`
}

function renderType(t: OutlineType): string[] {
  const out = [`${t.header} [${range(t.lines)}]`]
  for (const s of t.sections) {
    const indent = s.name ? "    " : "  "
    if (s.name) out.push(`  ${s.name}`)
    for (const m of s.members) out.push(renderMember(m, indent))
  }
  if (t.otherImplementations.length) {
    out.push("  implemented without a declaration here (interface methods):")
    for (const m of t.otherImplementations)
      out.push(`    ${m.name.toLowerCase()} ${range(m.impl!)}`)
  }
  return out
}

/** one line per declaration, each prefixed with its line number */
export function renderOutline(outline: Outline): string {
  const out = outline.types.flatMap(renderType)
  for (const b of outline.blocks) out.push(`${b.text} [${range(b.lines)}]`)
  return out.join("\n")
}
