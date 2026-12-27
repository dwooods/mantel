/** A refusal Mantel makes itself, before or instead of asking Skylight or Google. Crosses RPC as name and code. */
export class MantelWriteError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "MantelWriteError";
  }
}
export const refused = (code: string): MantelWriteError => new MantelWriteError(code);
