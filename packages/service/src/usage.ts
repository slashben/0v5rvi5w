export const USAGE = 'usage: 0v5rvi5w serve | claude [args…] | install [--dry-run] | uninstall [--dry-run] | doctor | --version | --help';

/** Where the usage line goes and the exit code: asked for with --help or -h it is an answer, otherwise an error. */
export function usageFor(cmd: string | undefined): { stream: 'stdout' | 'stderr'; code: 0 | 1 } {
  return cmd === '--help' || cmd === '-h' ? { stream: 'stdout', code: 0 } : { stream: 'stderr', code: 1 };
}
