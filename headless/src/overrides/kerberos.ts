// Build-time replacement for the native `kerberos` package (aliased in tsdown.config.ts).
// The native addon cannot be bundled and Kerberos/SPNEGO needs an OS credential stack that the
// headless server does not rely on; selecting authMethod "kerberos" fails with a clear message.
export const GSS_MECH_OID_SPNEGO = 1

export async function initializeClient(_service: string, _options?: unknown): Promise<never> {
  throw new Error("Kerberos authentication is not supported by abapfs-mcp (headless)")
}
