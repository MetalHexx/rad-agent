export const windowsTar: () => string;

export function sha256File(file: string): Promise<string>;

export function fetchPinned(options: {
  url: string;
  file: string;
  /** The pinned SHA-256; a missing one throws, naming `pinFile`. */
  expected: string | undefined;
  /** The archive is kept here as `<cacheDir>/<file>`. */
  cacheDir: string;
  pinFile: string;
  log?: (line: string) => void;
}): Promise<string>;

export function extractArchive(archive: string, workDir: string): string;
