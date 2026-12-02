/**
 * Shorter tool results for models: upstream's where-used text loses its five-lines-per-reference
 * layout, relation analysis JSON loses its indentation, and the descriptions of the source tools
 * mention the line numbers added by src/build/upstreamPatches.ts.
 *
 * Shaping is best effort: a result whose layout is not the one expected passes through unchanged.
 * The tests run upstream's real tools, so a layout change upstream fails them.
 */
import { LanguageModelTextPart, LanguageModelToolResult } from "vscode"
import { runtime, type ContributedTool } from "../vscode/impl"

type Shaper = (text: string) => string | undefined

// ---------------------------------------------------------------------------------------------
// where-used
// ---------------------------------------------------------------------------------------------

interface Reference {
  type?: string
  name?: string
  package?: string
  description?: string
  uri?: string
}

interface Group {
  title: string
  refs: Reference[]
}

const GROUP = /^(\d+)\. (.+) \(\d+ references?\)$/
const FIELD = /^ {3}• (Type|Name|Package|Description|URI): (.*)$/
const FIELD_KEYS: Record<string, keyof Reference> = {
  Type: "type",
  Name: "name",
  Package: "package",
  Description: "description",
  URI: "uri"
}

/** parses "References by Object:" up to the first line that is not part of it */
function parseGroups(lines: string[], start: number): { groups: Group[]; end: number } | undefined {
  const groups: Group[] = []
  let ref: Reference | undefined
  let i = start
  for (; i < lines.length; i++) {
    const line = lines[i]!
    const group = GROUP.exec(line)
    if (group) {
      groups.push({ title: group[2]!, refs: [] })
      ref = undefined
      continue
    }
    const field = FIELD.exec(line)
    if (field && groups.length) {
      if (!ref || field[1] === "Type") groups.at(-1)!.refs.push((ref = {}))
      ref[FIELD_KEYS[field[1]!]!] = field[2]!
      continue
    }
    if (line.trim()) break
    ref = undefined
  }
  return groups.length ? { groups, end: i } : undefined
}

const same = (refs: Reference[], key: keyof Reference) => refs.every(r => r[key] === refs[0]![key])

/** one header line per object, one line per reference */
function renderGroup(g: Group, index: number): string[] {
  const first = g.refs[0] ?? {}
  const shared = (["type", "package"] as const).filter(k => same(g.refs, k) && first[k])
  const head = shared.map(k => first[k]).join(" | ")
  const desc = same(g.refs, "description") && first.description ? ` "${first.description}"` : ""
  const out = [`${index}. ${g.title}${head ? ` — ${head}` : ""}${desc}`]
  for (const r of g.refs) {
    const own: string[] = []
    if (r.name && r.name !== g.title) own.push(r.name)
    for (const k of ["type", "package"] as const) if (!shared.includes(k) && r[k]) own.push(r[k]!)
    if (!desc && r.description) own.push(`"${r.description}"`)
    out.push(`   ${r.uri ?? "N/A"}${own.length ? ` (${own.join(", ")})` : ""}`)
  }
  return out
}

/** "Summary:" with its bullets becomes one line */
function compactSummary(lines: string[]): string[] {
  const at = lines.findIndex(l => l === "Summary:")
  if (at < 0) return lines
  const bullets = lines.slice(at + 1).filter(l => l.startsWith("• "))
  const value = (label: string) =>
    bullets
      .find(b => b.startsWith(`• ${label}:`))
      ?.slice(label.length + 4)
      .trim()
  const truncated = value("Truncated")
  const summary = `Summary: ${value("Total References")} references in ${value("Unique Objects")} objects`
  return [...lines.slice(0, at), summary + (truncated ? `; truncated: ${truncated}` : "")]
}

export const compactWhereUsed: Shaper = text => {
  const lines = text.split("\n")
  const start = lines.indexOf("References by Object:")
  if (start < 0) return undefined
  const parsed = parseGroups(lines, start + 1)
  if (!parsed) return undefined
  const body = parsed.groups.flatMap((g, i) => renderGroup(g, i + 1))
  const header = "References by object (object — type | package; then one URI per reference):"
  const rest = compactSummary(lines.slice(parsed.end))
  return [...lines.slice(0, start), header, ...body, "", ...rest]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
}

// ---------------------------------------------------------------------------------------------
// relation analysis: JSON without indentation
// ---------------------------------------------------------------------------------------------

export const compactJson: Shaper = text => {
  try {
    return JSON.stringify(JSON.parse(text))
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------------------------

export const SHAPERS: Record<string, Shaper> = {
  abapfs_find_usages: compactWhereUsed,
  abapfs_analyze_object_relations: compactJson
}

const NUMBERED_SOURCE =
  " Every returned source line starts with its line number and a tab; leave that prefix out " +
  "when you quote code, e.g. in replace_string_in_abap_object."

const DESCRIPTION_NOTES: Record<string, string> = {
  abapfs_get_object_source: NUMBERED_SOURCE,
  abapfs_batch_get_lines: NUMBERED_SOURCE,
  replace_string_in_abap_object:
    " Source read with abapfs_get_object_source or abapfs_batch_get_lines carries line-number " +
    "prefixes (number and tab): never include them in oldString or newString.",
  abapfs_get_object_info:
    " For methods, signatures and attributes use abapfs_get_object_outline instead."
}

/** the manifest entry with any headless note appended to its model description */
export function describeShapedTool(t: ContributedTool): ContributedTool {
  const note = DESCRIPTION_NOTES[t.name]
  if (!note || !t.modelDescription) return t
  return { ...t, modelDescription: t.modelDescription + note }
}

function textOf(result: unknown): string | undefined {
  const parts = (result as { content?: unknown[] } | undefined)?.content
  if (!Array.isArray(parts) || parts.length !== 1) return undefined
  const [part] = parts
  return part instanceof LanguageModelTextPart ? part.value : undefined
}

/** applies the tool's shaper to a single-text-part result, or returns it unchanged */
export function shapeResult(name: string, result: unknown): unknown {
  const shaper = SHAPERS[name]
  if (!shaper) return result
  const text = textOf(result)
  if (text === undefined) return result
  const shaped = shaper(text)
  return shaped === undefined
    ? result
    : new LanguageModelToolResult([new LanguageModelTextPart(shaped)])
}

export function installResultShaping() {
  runtime.afterToolInvoke = async (name, result) => shapeResult(name, result)
}
