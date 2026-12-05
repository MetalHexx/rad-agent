export function renderTemplate(
  text: string,
  product: { name: string; command: string; stateDirName: string; repository: string },
  templateName: string,
): string;
export function renderAll(baseDir?: string): Array<[string, string]>;
export function main(args: string[], baseDir?: string): string[];
