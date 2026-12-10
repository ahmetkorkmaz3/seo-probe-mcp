export type CliCommand =
  | { kind: 'serve' }
  | { kind: 'doctor' }
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'unknown'; argument: string };

/** Reads the command line. The server has no options: the configuration comes from environment variables. */
export function parseCli(argv: string[]): CliCommand {
  const [first, ...rest] = argv;
  if (first === undefined) return { kind: 'serve' };
  if (first === '--help' || first === '-h') return { kind: 'help' };
  if (first === '--version' || first === '-v') return { kind: 'version' };
  if (first === 'doctor') {
    const extra = rest[0];
    return extra === undefined ? { kind: 'doctor' } : { kind: 'unknown', argument: extra };
  }
  return { kind: 'unknown', argument: first };
}
