import { splitStatements } from "../tools/abapStatements"
import { buildOutline, renderOutline } from "../tools/abapOutline"
import { OUTLINE_TOOL, OUTLINE_TOOL_CONTRIBUTION, OutlineTool } from "../tools/outlineTool"
import { toolAccess } from "../readOnly"

const CLASS_SOURCE = [
  "CLASS zcl_demo DEFINITION PUBLIC",
  "  INHERITING FROM zcl_base",
  "  FINAL CREATE PUBLIC.",
  "",
  "  PUBLIC SECTION.",
  "    INTERFACES zif_runner.",
  "    METHODS: get_name",
  '      IMPORTING iv_id   TYPE i " the id',
  "      RETURNING VALUE(rv_name) TYPE string,",
  "      set_name IMPORTING iv_name TYPE string DEFAULT 'a,  b.'.",
  "    CLASS-METHODS create RETURNING VALUE(ro) TYPE REF TO zcl_demo.",
  "    CONSTANTS c_max TYPE i VALUE 10.",
  "    TYPES: BEGIN OF ty_row,",
  "             id   TYPE i,",
  "             name TYPE string,",
  "             BEGIN OF inner,",
  "               x TYPE i,",
  "             END OF inner,",
  "           END OF ty_row.",
  "* a full line comment. METHODS fake.",
  "  PROTECTED SECTION.",
  "  PRIVATE SECTION.",
  "    DATA mv_name TYPE string.",
  "ENDCLASS.",
  "",
  "CLASS zcl_demo IMPLEMENTATION.",
  "  METHOD get_name.",
  "    rv_name = |id { iv_id }. done|.",
  "  ENDMETHOD.",
  "  METHOD set_name.",
  "    mv_name = iv_name.",
  "  ENDMETHOD.",
  "  METHOD zif_runner~run.",
  "  ENDMETHOD.",
  "  METHOD create.",
  "    ro = NEW #( ).",
  "  ENDMETHOD.",
  "ENDCLASS."
].join("\r\n")

describe("splitStatements", () => {
  it("drops comments, keeps literals and expands colon chains", () => {
    const st = splitStatements(CLASS_SOURCE)
    const methods = st.filter(s => s.text.startsWith("METHODS"))
    expect(methods.map(m => [m.line, m.text])).toEqual([
      [7, "METHODS get_name IMPORTING iv_id TYPE i RETURNING VALUE(rv_name) TYPE string"],
      [10, "METHODS set_name IMPORTING iv_name TYPE string DEFAULT 'a,  b.'"]
    ])
    expect(st.some(s => s.text.includes("fake"))).toBe(false)
    expect(st.find(s => s.text.startsWith("rv_name"))?.text).toBe("rv_name = |id { iv_id }. done|")
  })

  it("handles doubled quotes in literals", () => {
    const st = splitStatements("WRITE 'it''s. fine'. WRITE `a``.`.")
    expect(st.map(s => s.text)).toEqual(["WRITE 'it''s. fine'", "WRITE `a``.`"])
  })
})

describe("buildOutline", () => {
  const outline = buildOutline(CLASS_SOURCE)

  it("reads the class header, sections and members", () => {
    const [cls] = outline.types
    expect(cls!.name).toBe("ZCL_DEMO")
    expect(cls!.header).toBe(
      "CLASS zcl_demo DEFINITION PUBLIC INHERITING FROM zcl_base FINAL CREATE PUBLIC"
    )
    expect(cls!.lines).toEqual([1, 24])
    expect(cls!.sections.map(s => s.name)).toEqual([
      "PUBLIC SECTION",
      "PROTECTED SECTION",
      "PRIVATE SECTION"
    ])
    expect(cls!.sections[0]!.members.map(m => m.name)).toEqual([
      "ZIF_RUNNER",
      "GET_NAME",
      "SET_NAME",
      "CREATE",
      "C_MAX",
      "TY_ROW"
    ])
  })

  it("collapses structures and links implementations", () => {
    const members = outline.types[0]!.sections[0]!.members
    expect(members.find(m => m.name === "TY_ROW")!.text).toBe(
      "TYPES BEGIN OF ty_row … END OF ty_row (3 components)"
    )
    expect(members.find(m => m.name === "GET_NAME")!.impl).toEqual([27, 29])
    expect(members.find(m => m.name === "CREATE")!.impl).toEqual([35, 37])
    expect(outline.types[0]!.otherImplementations.map(m => m.name)).toEqual(["ZIF_RUNNER~RUN"])
  })

  it("renders one numbered line per declaration", () => {
    const text = renderOutline(outline)
    expect(text).toContain(
      "    L7 METHODS get_name IMPORTING iv_id TYPE i RETURNING VALUE(rv_name) TYPE string → impl L27-29"
    )
    expect(text).toContain("    L23 DATA mv_name TYPE string")
    expect(text).toContain("    zif_runner~run L33-34")
  })

  it("outlines interfaces, forward declarations and FORM routines", () => {
    const o = buildOutline(
      [
        "INTERFACE zif_runner PUBLIC.",
        "  METHODS run IMPORTING iv TYPE i.",
        "  EVENTS done.",
        "ENDINTERFACE.",
        "CLASS lcl_x DEFINITION DEFERRED.",
        "CLASS lcl_y DEFINITION LOCAL FRIENDS zcl_demo.",
        "FORM do_it USING pv TYPE i.",
        "  WRITE pv.",
        "ENDFORM."
      ].join("\n")
    )
    expect(o.types.map(t => t.name)).toEqual(["ZIF_RUNNER"])
    expect(o.types[0]!.sections[0]!.members.map(m => m.text)).toEqual([
      "METHODS run IMPORTING iv TYPE i",
      "EVENTS done"
    ])
    expect(o.blocks).toEqual([{ kind: "FORM", text: "FORM do_it USING pv TYPE i", lines: [7, 9] }])
    expect(renderOutline(o)).toContain("  L2 METHODS run IMPORTING iv TYPE i")
  })
})

describe("OutlineTool", () => {
  const deps = {
    searchObjects: vi.fn(async () => ({
      name: "ZCL_DEMO",
      type: "CLAS/OC",
      uri: "/sap/bc/adt/oo/classes/zcl_demo",
      package: "ZPKG",
      description: "Demo"
    })),
    getSource: vi.fn(async (_c: string, uri: string) => {
      if (uri.endsWith("/source/main")) return CLASS_SOURCE
      if (uri.endsWith("/includes/testclasses"))
        return "CLASS ltc DEFINITION FOR TESTING.\n  PRIVATE SECTION.\n    METHODS t FOR TESTING.\nENDCLASS."
      throw new Error("no include")
    }),
    authorize: vi.fn()
  }

  it("outlines the main source and, on request, the local includes", async () => {
    const tool = new OutlineTool(deps)
    const input = { objectName: "zcl_demo", connectionId: "DEV100", includeLocalTypes: true }
    const result: any = await tool.invoke({ input })
    const text = result.content[0].value as string
    expect(deps.authorize).toHaveBeenCalled()
    expect(deps.searchObjects).toHaveBeenCalledWith("dev100", "zcl_demo", undefined)
    expect(deps.getSource).toHaveBeenCalledWith(
      "dev100",
      "/sap/bc/adt/oo/classes/zcl_demo/source/main",
      "active"
    )
    expect(text).toMatch(/^Outline of ZCL_DEMO \(CLAS\/OC, package ZPKG\) "Demo": 38 lines/)
    expect(text).toContain("CLASS zcl_demo DEFINITION PUBLIC INHERITING FROM zcl_base")
    expect(text).toContain("Local include testclasses")
    expect(text).toContain("    L3 METHODS t FOR TESTING")
    expect(text).not.toContain("Local include definitions")
  })

  it("reports objects it cannot find", async () => {
    const tool = new OutlineTool({ ...deps, searchObjects: vi.fn(async () => undefined) })
    const result: any = await tool.invoke({
      input: { objectName: "ZNOPE", connectionId: "dev100" }
    })
    expect(result.content[0].value).toBe("Could not find ABAP object ZNOPE.")
  })

  it("is declared like upstream's tools", () => {
    expect(OUTLINE_TOOL_CONTRIBUTION.name).toBe(OUTLINE_TOOL)
    expect(OUTLINE_TOOL_CONTRIBUTION.tags).toContain("abap-fs")
    expect(toolAccess(OUTLINE_TOOL, {})).toBe("read")
  })
})
