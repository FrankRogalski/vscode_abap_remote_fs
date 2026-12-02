/**
 * Build-time text patches to upstream tool sources, applied by tsdown (the server bundle) and by
 * vitest (so tests run the patched tools). Upstream's files in git stay untouched, so merging
 * upstream never conflicts with these. Every needle must match exactly once: when an upstream
 * change moves one, the build and the tests fail with the patch's name instead of silently
 * shipping unpatched output.
 *
 * Current patches: source reads come back with line numbers ("  12<TAB>code"), so a model can
 * point at lines (find_usages line/character, startLine) without counting.
 */
import { resolve } from "node:path"

interface Patch {
  name: string
  needle: string
  replacement: string
}

// plain JavaScript: the vitest pipeline may append it after types are stripped
const NUMBER_LINES = `
function __abapfsNumberLines(lines, first) {
  const width = String(first + lines.length - 1).length
  return lines
    .map((l, i) => String(first + i).padStart(width) + "\\t" + l.replace(/\\r$/, ""))
    .join("\\n")
}
`

/** relative to client/src */
const PATCHES: Record<string, { patches: Patch[]; append?: string }> = {
  "services/lm-tools/getObjectLinesTool.ts": {
    append: NUMBER_LINES,
    patches: [
      {
        name: "number method source",
        needle: "\\`\\`\\`abap\\n${methodResult.code}\\n",
        replacement:
          '\\`\\`\\`abap\\n${__abapfsNumberLines(methodResult.code.split("\\n"), methodResult.startLine)}\\n'
      },
      {
        name: "number line range",
        needle: "\\`\\`\\`abap\\n${content.trim()}\\n",
        replacement:
          "\\`\\`\\`abap\\n${__abapfsNumberLines(requestedLines, arrayStartIndex + 1)}\\n"
      }
    ]
  },
  "services/lm-tools/getBatchLinesTool.ts": {
    append: NUMBER_LINES,
    patches: [
      {
        name: "number batch lines",
        needle: "content: content.trim(),",
        replacement: "content: __abapfsNumberLines(requestedLines, startLine + 1),"
      }
    ]
  }
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1

export function applyPatches(file: string, code: string, patches: Patch[], append = ""): string {
  let out = code
  for (const p of patches) {
    const hits = count(out, p.needle)
    if (hits !== 1)
      throw new Error(
        `abapfs-headless: patch "${p.name}" matches ${hits} times in ${file} (expected 1) — update src/build/upstreamPatches.ts`
      )
    out = out.replace(p.needle, () => p.replacement)
  }
  return out + append
}

const norm = (p: string) => p.replace(/\\/g, "/")

/** rolldown / vite plugin; clientSrc is the absolute path of upstream's client/src */
export function upstreamPatchPlugin(clientSrc: string) {
  const byFile = new Map(
    Object.entries(PATCHES).map(([rel, entry]) => [norm(resolve(clientSrc, rel)), entry])
  )
  return {
    name: "abapfs-headless:upstream-patches",
    // patch the TypeScript source as committed upstream, before any other transform
    enforce: "pre" as const,
    transform(code: string, id: string) {
      const file = norm(id.replace(/\?.*$/, ""))
      const entry = byFile.get(file)
      if (!entry) return null
      return { code: applyPatches(file, code, entry.patches, entry.append), map: null }
    }
  }
}

/** the files this module patches, for tests */
export const PATCHED_FILES = Object.keys(PATCHES)
