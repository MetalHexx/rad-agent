import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const TEMPLATES = {
  "templates/README.md.tmpl": "README.md",
  "templates/install.sh.tmpl": "install.sh",
  "templates/install.ps1.tmpl": "install.ps1",
};

/** Renders one template's text from the product definition. Throws on an unknown placeholder. */
export function renderTemplate(text, product, templateName) {
  const envPrefix = product.command.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const releasesUrl = `https://github.com/${product.repository}/releases`;
  const values = {
    name: product.name,
    command: product.command,
    stateDirName: product.stateDirName,
    repository: product.repository,
    envPrefix,
    releasesUrl,
    installShUrl: `${releasesUrl}/latest/download/install.sh`,
    installPs1Url: `${releasesUrl}/latest/download/install.ps1`,
    generatedNotice: `Generated from ${templateName} by scripts/render.mjs. Edit the template, then run npm run render.`,
  };
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line, index) =>
      line.replace(/\{\{(\w+)\}\}/g, (_match, key) => {
        if (!Object.hasOwn(values, key)) {
          throw new Error(`${templateName}:${index + 1}: unknown placeholder {{${key}}}`);
        }
        return values[key];
      }),
    )
    .join("\n");
}

/** Renders every template that exists under `baseDir`, returning [outputPath, content] pairs. */
export function renderAll(baseDir = root) {
  const product = JSON.parse(readFileSync(join(baseDir, "product.json"), "utf8"));
  const outputs = [];
  for (const [template, output] of Object.entries(TEMPLATES)) {
    const file = join(baseDir, template);
    if (!existsSync(file)) continue;
    outputs.push([output, renderTemplate(readFileSync(file, "utf8"), product, template)]);
  }
  return outputs;
}

/** Writes rendered files, or with `check` reports files that differ from disk. Returns the drifted files. */
export function main(args, baseDir = root) {
  const check = args.includes("--check");
  const outputs = renderAll(baseDir);
  const drifted = [];
  for (const [output, content] of outputs) {
    const file = join(baseDir, output);
    const current = existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n") : undefined;
    if (current !== content) drifted.push(output);
    if (!check) writeFileSync(file, content, { encoding: "utf8" });
  }
  return check ? drifted : [];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const drifted = main(process.argv.slice(2));
    if (drifted.length > 0) {
      console.error(`Out of date, run npm run render:\n${drifted.map((f) => `  ${f}`).join("\n")}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
