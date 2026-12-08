import { basename } from "node:path";

/** `<name> - <session> - <folder>`, or `<name> - <folder>` for an unnamed session. */
export function formatTitle(productName: string, sessionName: string | undefined, cwd: string): string {
  const folder = basename(cwd);
  return sessionName ? `${productName} - ${sessionName} - ${folder}` : `${productName} - ${folder}`;
}
