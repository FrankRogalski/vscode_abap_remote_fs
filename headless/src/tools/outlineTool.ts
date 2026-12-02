/**
 * abapfs_get_object_outline: the structure of a class, interface or program in one short,
 * line-numbered answer, so a model can find the method it needs and read only that.
 * Headless-only; upstream's functions come in through OutlineDeps (activate.ts wires them).
 */
import { LanguageModelTextPart, LanguageModelToolResult } from "vscode"
import { buildOutline, renderOutline } from "./abapOutline"

export const OUTLINE_TOOL = "abapfs_get_object_outline"

export interface OutlineInput {
  objectName: string
  objectType?: string
  connectionId: string
  version?: "active" | "inactive"
  includeLocalTypes?: boolean
}

interface SearchHit {
  name: string
  type: string
  uri?: string
  description?: string
  package?: string
}

export interface OutlineDeps {
  searchObjects(connectionId: string, name: string, type?: string): Promise<SearchHit | undefined>
  getSource(connectionId: string, uri: string, version: "active" | "inactive"): Promise<string>
  /** upstream's guard: refuses calls that did not come through the MCP server or VS Code */
  authorize(options: unknown): void
}

/** class includes with local types, in the order SE24 shows them */
const LOCAL_INCLUDES = ["definitions", "implementations", "macros", "testclasses"]

const classBase = (uri: string) => uri.replace(/\/source\/main$/, "")
const sourceUri = (uri: string) => (uri.endsWith("/source/main") ? uri : `${uri}/source/main`)
const lineCount = (source: string) => source.split(/\r?\n/).length

function header(hit: SearchHit, source: string, uri: string) {
  const pkg = hit.package ? `, package ${hit.package}` : ""
  const desc = hit.description ? ` "${hit.description}"` : ""
  return `Outline of ${hit.name} (${hit.type}${pkg})${desc}: ${lineCount(source)} lines, ${uri}`
}

const HINT =
  "Lines are L<start> or L<start>-<end>. Read a method with abapfs_get_object_source " +
  "(methodName, or startLine/lineCount from its impl range)."

export class OutlineTool {
  constructor(private readonly deps: OutlineDeps) {}

  async prepareInvocation(options: { input: OutlineInput }) {
    return { invocationMessage: `Outlining ${options.input.objectName}` }
  }

  async invoke(options: { input: OutlineInput }) {
    this.deps.authorize(options)
    const text = await this.outline(options.input)
    return new LanguageModelToolResult([new LanguageModelTextPart(text)])
  }

  private async outline(input: OutlineInput): Promise<string> {
    const connectionId = input.connectionId.toLowerCase()
    const version = input.version ?? "active"
    const hit = await this.deps.searchObjects(connectionId, input.objectName, input.objectType)
    if (!hit?.uri) return `Could not find ABAP object ${input.objectName}.`
    const uri = sourceUri(hit.uri)
    const source = await this.deps.getSource(connectionId, uri, version)
    const parts = [header(hit, source, uri), this.render(source)]
    if (input.includeLocalTypes && hit.type.startsWith("CLAS"))
      parts.push(...(await this.localTypes(connectionId, classBase(hit.uri), version)))
    parts.push(HINT)
    return parts.join("\n\n")
  }

  private render(source: string) {
    const text = renderOutline(buildOutline(source))
    return text || "No class, interface, FORM, FUNCTION or MODULE declarations found."
  }

  private async localTypes(connectionId: string, base: string, version: "active" | "inactive") {
    const parts: string[] = []
    for (const include of LOCAL_INCLUDES) {
      const uri = `${base}/includes/${include}`
      const source = await this.deps.getSource(connectionId, uri, version).catch(() => "")
      const text = source.trim() ? renderOutline(buildOutline(source)) : ""
      if (text)
        parts.push(`Local include ${include} (${uri}), line numbers of that include:\n${text}`)
    }
    return parts
  }
}

export const OUTLINE_TOOL_CONTRIBUTION = {
  name: OUTLINE_TOOL,
  tags: ["abap-fs"],
  modelDescription:
    "Outline of an ABAP class, interface, program, include or function group: the class/interface " +
    "header (superclass, FINAL, CREATE), every section, and one line per declaration " +
    "(METHODS/CLASS-METHODS with full signatures, DATA, CONSTANTS, TYPES, INTERFACES, ALIASES, " +
    "EVENTS) with its line number, plus the line range of each method implementation and of " +
    "FORM/FUNCTION/MODULE blocks. Use it first to understand an object's structure, then read " +
    "only the method you need with abapfs_get_object_source. Reads committed SAP source, not " +
    "unsaved local edits.",
  inputSchema: {
    type: "object",
    properties: {
      objectName: { type: "string", description: "Name of the ABAP object" },
      objectType: {
        type: "string",
        description: "Optional ADT type to resolve ambiguous names, e.g. CLAS, INTF, PROG"
      },
      connectionId: { type: "string", description: "SAP connection ID (e.g. 'dev100')" },
      version: {
        type: "string",
        enum: ["active", "inactive"],
        default: "active",
        description: "Source version to outline"
      },
      includeLocalTypes: {
        type: "boolean",
        default: false,
        description:
          "Classes only: also outline the local definitions, implementations, macros and test classes includes"
      }
    },
    required: ["objectName", "connectionId"]
  }
}
