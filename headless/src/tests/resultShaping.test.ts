// upstream's real where-used, relations and source tools, fed by mocked ADT/search services
vi.mock("upstream:adt/conections", () => ({
  getClient: vi.fn(),
  getOrCreateClient: vi.fn(),
  getOrCreateRoot: vi.fn(),
  abapUri: vi.fn()
}))
vi.mock("upstream:services/telemetry", () => ({ logTelemetry: vi.fn() }))
vi.mock("upstream:services/abapSearchService", () => ({ getSearchService: vi.fn() }))
vi.mock("upstream:services/lm-tools/toolGuard", () => ({
  assertToolInvocationAuthorized: vi.fn(),
  isToolInvocationAuthorized: () => true
}))
vi.mock("upstream:services/lm-tools/shared", () => ({
  getOptimalObjectURI: (_t: string, uri: string) => `${uri}/source/main`,
  resolveCorrectURI: async (uri: string) => uri,
  getObjectEnhancements: async () => ({ hasEnhancements: false, enhancements: [] }),
  getTableTypeFromDD: async () => "",
  getTableStructureFromDD: async () => "",
  getDataElementFromDD: async () => "",
  getDomainFromDD: async () => "",
  getCompleteTableStructure: async () => ""
}))

import type { Mock } from "vitest"
import { LanguageModelTextPart, LanguageModelToolResult } from "vscode"
import { getClient } from "upstream:adt/conections"
import { getSearchService } from "upstream:services/abapSearchService"
import { ABAPWhereUsedTool } from "upstream:services/lm-tools/whereUsedTool"
import { GetABAPObjectLinesTool } from "upstream:services/lm-tools/getObjectLinesTool"
import { GetBatchLinesTool } from "upstream:services/lm-tools/getBatchLinesTool"
import {
  compactJson,
  compactWhereUsed,
  describeShapedTool,
  shapeResult
} from "../tools/resultShaping"
import { applyPatches } from "../build/upstreamPatches"

const search = { searchObjects: vi.fn() }
const client = {
  getObjectSource: vi.fn(),
  statelessClone: { usageReferences: vi.fn(), usageReferenceSnippets: vi.fn() }
}
const text = (r: any) => (r.content[0] as LanguageModelTextPart).value

beforeEach(() => {
  vi.clearAllMocks()
  ;(getSearchService as Mock).mockReturnValue(search)
  ;(getClient as Mock).mockReturnValue(client)
})

const ref = (fullName: string, uri: string, type = "CLAS/OC") => ({
  objectIdentifier: `ABAPFullName;${fullName}`,
  "adtcore:type": type,
  "adtcore:name": fullName,
  "adtcore:packageName": "ZPKG",
  "adtcore:description": "Demo",
  uri
})

describe("where-used shaping", () => {
  async function whereUsed(refs: unknown[], input: object = {}) {
    search.searchObjects.mockResolvedValue([
      { name: "ZCL_TARGET", type: "CLAS/OC", uri: "/sap/bc/adt/oo/classes/zcl_target" }
    ])
    client.statelessClone.usageReferences.mockResolvedValue(refs)
    const result = await new ABAPWhereUsedTool().invoke(
      { input: { objectName: "ZCL_TARGET", connectionId: "dev100", ...input } } as any,
      {} as any
    )
    return text(result)
  }

  it("turns upstream's layout into one line per reference", async () => {
    const original = await whereUsed([
      ref("ZCL_CALLER", "/sap/bc/adt/oo/classes/zcl_caller/source/main#start=10,4"),
      ref("ZCL_CALLER", "/sap/bc/adt/oo/classes/zcl_caller/source/main#start=20,4"),
      ref("ZREPORT", "/sap/bc/adt/programs/programs/zreport/source/main#start=3,0", "PROG/P")
    ])
    const shaped = compactWhereUsed(original)!
    expect(shaped).toContain("Object: ZCL_TARGET")
    expect(shaped).toContain('1. ZCL_CALLER — CLAS/OC | ZPKG "Demo"')
    expect(shaped).toContain("   /sap/bc/adt/oo/classes/zcl_caller/source/main#start=20,4")
    expect(shaped).toContain('2. ZREPORT — PROG/P | ZPKG "Demo"')
    expect(shaped).toContain("Summary: 3 references in 2 objects")
    expect(shaped).not.toContain("• Type:")
    expect(shaped.length).toBeLessThan(original.length * 0.75)
  })

  it("keeps per-reference details that differ within an object", async () => {
    const shaped = compactWhereUsed(
      await whereUsed([
        ref("ZCL_CALLER", "/u1"),
        { ...ref("ZCL_CALLER", "/u2"), "adtcore:name": "ZCL_CALLER=====CCIMP" }
      ])
    )!
    expect(shaped).toContain("   /u2 (ZCL_CALLER=====CCIMP)")
  })

  it("leaves the not-found and unexpected layouts alone", async () => {
    expect(compactWhereUsed(await whereUsed([]))).toBeUndefined()
    expect(compactWhereUsed("References by Object:\nsomething else")).toBeUndefined()
  })

  it("wraps results through shapeResult", () => {
    const result = new LanguageModelToolResult([
      new LanguageModelTextPart('{\n  "a": [\n    1\n  ]\n}')
    ])
    expect(text(shapeResult("abapfs_analyze_object_relations", result))).toBe('{"a":[1]}')
    expect(shapeResult("abapfs_other", result)).toBe(result)
    expect(compactJson("not json")).toBeUndefined()
  })
})

describe("numbered source (build-time patches)", () => {
  const source = [
    "REPORT zdemo.",
    "",
    "START-OF-SELECTION.",
    "  WRITE 'x'.",
    "",
    "FORM f.",
    "ENDFORM."
  ].join("\n")

  beforeEach(() => {
    search.searchObjects.mockResolvedValue([
      { name: "ZDEMO", type: "PROG/P", uri: "/sap/bc/adt/programs/programs/zdemo" }
    ])
    client.getObjectSource.mockResolvedValue(source)
  })

  it("numbers a line range, keeping leading blank lines and indentation", async () => {
    const result = await new GetABAPObjectLinesTool().invoke(
      { input: { objectName: "ZDEMO", connectionId: "dev100", startLine: 2, lineCount: 3 } } as any,
      {} as any
    )
    expect(text(result)).toContain("```abap\n2\t\n3\tSTART-OF-SELECTION.\n4\t  WRITE 'x'.\n```")
  })

  it("numbers an extracted method from its first line", async () => {
    client.getObjectSource.mockResolvedValue(
      [
        "CLASS zcl DEFINITION.",
        "ENDCLASS.",
        "CLASS zcl IMPLEMENTATION.",
        "  METHOD run.",
        "  ENDMETHOD.",
        "ENDCLASS."
      ].join("\n")
    )
    search.searchObjects.mockResolvedValue([
      { name: "ZCL", type: "CLAS/OC", uri: "/sap/bc/adt/oo/classes/zcl" }
    ])
    const result = await new GetABAPObjectLinesTool().invoke(
      { input: { objectName: "ZCL", connectionId: "dev100", methodName: "run" } } as any,
      {} as any
    )
    expect(text(result)).toContain("```abap\n4\t  METHOD run.\n5\t  ENDMETHOD.\n```")
  })

  it("numbers batch reads (0-based startLine) with padded numbers", async () => {
    const result = await new GetBatchLinesTool().invoke(
      {
        input: {
          connectionId: "dev100",
          requests: [{ objectName: "ZDEMO", startLine: 5, lineCount: 10 }]
        }
      } as any,
      {} as any
    )
    expect(text(result)).toContain("```abap\n6\tFORM f.\n7\tENDFORM.\n```")
  })

  it("fails loudly when a needle no longer matches", () => {
    expect(() =>
      applyPatches("x.ts", "nothing here", [{ name: "p", needle: "absent", replacement: "" }])
    ).toThrow(/patch "p" matches 0 times/)
  })
})

describe("description notes", () => {
  it("tells models about line numbers", () => {
    const t = describeShapedTool({ name: "abapfs_get_object_source", modelDescription: "Read." })
    expect(t.modelDescription).toMatch(
      /^Read\. Every returned source line starts with its line number/
    )
    const other = { name: "x", modelDescription: "y" }
    expect(describeShapedTool(other)).toBe(other)
  })
})
