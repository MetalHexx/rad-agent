import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { anchorsOf, relativeTargets } from "../../scripts/lib/changelog.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string): string => readFileSync(path, "utf8");

const pages = [
  join(root, "README.md"),
  ...readdirSync(join(root, "docs"), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => join(root, "docs", path)),
];

/** Why the link or image doesn't lead anywhere, or undefined when it does. */
function broken(page: string, target: string): string | undefined {
  const [path, anchor] = target.split("#") as [string, string?];
  const file = path === "" ? page : join(dirname(page), decodeURIComponent(path));
  if (!existsSync(file)) return "no such file";
  if (anchor !== undefined && !(file.endsWith(".md") && anchorsOf(read(file)).includes(anchor))) return "no such heading";
  return undefined;
}

describe("links in the README and docs", () => {
  it.each(pages.map((page) => [relative(root, page).replaceAll("\\", "/"), page]))("%s leads somewhere with every link and image", (_name, page) => {
    const problems = relativeTargets(read(page)).flatMap(({ target, line }) => {
      const why = broken(page, target);
      return why === undefined ? [] : [`line ${line}: ${target} (${why})`];
    });
    expect(problems).toEqual([]);
  });
});
