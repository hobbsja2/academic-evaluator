export interface ExitDescription {
  code: number | null;
  /** 8-digit uppercase unsigned hex, for example "0xC0000409"; null when code is null. */
  codeHex: string | null;
  /** "<short label> (<detail>)", see LastExit.meaning in src/shared/service-contract.ts. */
  meaning: string;
}

const HEX_DIGITS = 8;
/** Windows NTSTATUS values with both top bits set are error statuses (native crashes). */
const NATIVE_STATUS_MASK = 0xC0000000;

const NATIVE_CRASHES: ReadonlyMap<number, string> = new Map([
  [0xC0000005, "access violation"],
  [0xC0000409, "stack cookie fast-fail"],
  [0xC00000FD, "stack overflow"]
]);
/** STATUS_CONTROL_C_EXIT: the default Ctrl+C handler ended the process. Not a crash. */
const CONTROL_C_EXIT = 0xC000013A;

const KNOWN_CODES: ReadonlyMap<number, string> = new Map([
  [0, "normal stop (exit code 0)"],
  [1, "error stop (exit code 1: uncaught JavaScript error, or forced termination such as taskkill /F)"],
  [7, "error stop (exit code 7: JavaScript exception handler failed)"],
  [134, "fatal error (exit code 134: Node or V8 abort)"]
]);

function toHex(unsigned: number): string {
  return `0x${unsigned.toString(16).toUpperCase().padStart(HEX_DIGITS, "0")}`;
}

function meaningOf(code: number, unsigned: number, codeHex: string): string {
  const native = NATIVE_CRASHES.get(unsigned);
  if (native !== undefined) return `native crash (${native})`;
  if (unsigned === CONTROL_C_EXIT) return `console stop (Ctrl+C or console closed, Windows status ${codeHex})`;
  if ((unsigned & NATIVE_STATUS_MASK) >>> 0 === NATIVE_STATUS_MASK) return `native crash (Windows status ${codeHex})`;
  return KNOWN_CODES.get(unsigned) ?? `unexpected stop (exit code ${code})`;
}

/**
 * Maps a child's exit to a human-readable meaning. Windows reports native crash
 * statuses either unsigned (3221226505) or signed (-1073740791); both map the same.
 */
export function describeExit(code: number | null, signal: NodeJS.Signals | null): ExitDescription {
  if (code === null) {
    const meaning = signal === null ? "unexpected stop (no exit code)" : `stopped by signal (${signal})`;
    return { code: null, codeHex: null, meaning };
  }
  const unsigned = code >>> 0;
  const codeHex = toHex(unsigned);
  return { code, codeHex, meaning: meaningOf(code, unsigned, codeHex) };
}
