import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { NpmCommand } from "../../src/registry/source.js";

export interface RegistrySource {
  root: string;
  /** The bare repo the clone's `https://github.com/example/registry.git` is rewritten to. */
  bare: string;
  registry: "example/registry";
  /** The environment to run Rad Agent's git in: a private global config, no system config, and one token (`GH_TOKEN`); no other GitHub token is inherited, so a CI runner's `GITHUB_TOKEN` cannot stand in for it. */
  env: NodeJS.ProcessEnv;
  /** A fake npm-cli: `ci` makes `node_modules`, `run <name>` runs the `node <file>` command from `package.json`. */
  npm: NpmCommand;
  /** Commits `files` (path to text) on `main` of the registry, as another contributor would. */
  pushToMain(files: Record<string, string>): void;
  readAt(ref: string, path: string): string;
  /** The registry's branch names. */
  branches(): string[];
}

const lines = (...rows: string[]): string => rows.join("\n") + "\n";

const GITIGNORE = lines("node_modules/", "dist/");

const PACKAGE_JSON = lines(
  "{",
  '  "name": "registry-fixture",',
  '  "version": "1.0.0",',
  '  "private": true,',
  '  "scripts": {',
  '    "validate": "node scripts/validate.mjs",',
  '    "site": "node scripts/site.mjs"',
  "  }",
  "}",
);

const PACKAGE_LOCK = lines(
  "{",
  '  "name": "registry-fixture",',
  '  "version": "1.0.0",',
  '  "lockfileVersion": 3,',
  '  "requires": true,',
  '  "packages": {',
  '    "": { "name": "registry-fixture", "version": "1.0.0" }',
  "  }",
  "}",
);

const WALK = lines(
  'import { readdirSync, readFileSync } from "node:fs";',
  "export function ymlFiles(dir) {",
  "  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {",
  "    const path = `${dir}/${entry.name}`;",
  "    if (entry.isDirectory()) return ymlFiles(path);",
  '    return entry.name.endsWith(".yml") ? [path] : [];',
  "  }).sort();",
  "}",
  "export const read = (path) => readFileSync(path, 'utf8');",
);

const validateScript = (touchesGitConfig: "and-pass" | "and-fail" | undefined): string =>
  lines(
    'import { appendFileSync } from "node:fs";',
    'import { read, ymlFiles } from "./walk.mjs";',
    ...(touchesGitConfig ? ['appendFileSync(".git/config", "\\n[registry-script]\\n\\tran = true\\n");'] : []),
    ...(touchesGitConfig === "and-fail" ? ["process.exit(1);"] : []),
    'const bad = ymlFiles("registry").filter((file) => read(file).includes("make-validation-fail"));',
    "if (bad.length > 0) {",
    '  console.error("registry failed validation:");',
    '  for (const file of bad) console.error(`  - ${file}: contains make-validation-fail`);',
    "  process.exit(1);",
    "}",
  );

const siteScript = (strayFile: string | undefined): string =>
  lines(
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { read, ymlFiles } from "./walk.mjs";',
    'mkdirSync("site", { recursive: true });',
    "const items = ymlFiles('registry').map((file) => `<li>${file} (${read(file).length})</li>`);",
    'writeFileSync("site/index.html", `<ul>\\n${items.join("\\n")}\\n</ul>\\n`);',
    ...(strayFile ? [`writeFileSync(${JSON.stringify(strayFile)}, "left behind by the site script\\n");`] : []),
  );

const FAKE_NPM = lines(
  'import { mkdirSync, readFileSync } from "node:fs";',
  'import { spawnSync } from "node:child_process";',
  "const [command, name] = process.argv.slice(2);",
  'if (command === "ci") {',
  '  mkdirSync("node_modules", { recursive: true });',
  "  process.exit(0);",
  "}",
  'if (command === "run") {',
  '  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts ?? {};',
  "  const match = /^node\\s+(\\S+)$/.exec(scripts[name] ?? '');",
  "  if (!match) {",
  "    console.error(`missing script: ${name}`);",
  "    process.exit(1);",
  "  }",
  '  const result = spawnSync(process.execPath, [match[1]], { stdio: "inherit" });',
  "  process.exit(result.status ?? 1);",
  "}",
  "console.error(`unsupported command: ${command}`);",
  "process.exit(1);",
);

const UMBRELLAS = lines("# Umbrellas. A domain lives in registry/<umbrella>/<domain>.yml", "repo_groups:", "  acme:", "    kind: domain", "    description: Acme", "    members: []");

const PAYMENTS = lines(
  "repos:",
  "  pay-api:",
  "    remote: https://github.com/Acme/pay-api",
  "    github: Acme/pay-api",
  "    default_branch: main",
  "    description: Payments API",
  "",
  "  ledger:",
  "    remote: https://github.com/Acme/ledger",
  "    github: Acme/ledger",
  "    default_branch: main",
  "    description: The ledger",
  "",
  "repo_groups:",
  "  payments:",
  "    kind: domain",
  "    description: Payments",
  "    members:",
  "      - pay-api",
  "      - ledger",
);

const STOREFRONT = lines(
  "repos:",
  "  web:",
  "    remote: https://github.com/Acme/web",
  "    github: Acme/web",
  "    default_branch: main",
  "    description: The web app",
  "",
  "repo_groups:",
  "  storefront:",
  "    kind: deployable",
  "    description: The storefront",
  "    members:",
  "      - web",
  "    uses:",
  "      - pay-api",
);

/**
 * A local stand-in for the shared registry: a bare git repo shaped like the real one (`registry/**` yml, `package.json`
 * with `validate` and `site` scripts, CODEOWNERS, a generated `site/`), reached as `https://github.com/example/registry.git`
 * through an `insteadOf` rewrite. Uses real git, so a machine without git fails here loudly.
 */
export function makeRegistrySource(root: string, o: { codeowners?: string; validateTouchesGitConfig?: "and-pass" | "and-fail"; /** Makes the registry's `site` script also write this file, which no change plans. */ siteWritesFile?: string } = {}): RegistrySource {
  mkdirSync(root, { recursive: true });
  const bare = join(root, "registry.git");
  const seed = join(root, "seed");
  const config = join(root, "gitconfig");

  const env: NodeJS.ProcessEnv = {};
  const ambientToken = (name: string): boolean => /^(GH|GITHUB)(_ENTERPRISE)?_TOKEN$/.test(name.toUpperCase());
  for (const [name, value] of Object.entries(process.env)) if (!name.toUpperCase().startsWith("GIT_") && !ambientToken(name)) env[name] = value;
  Object.assign(env, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GH_TOKEN: "test-token" });

  writeFileSync(
    config,
    lines(
      "[user]",
      "\tname = Tester",
      "\temail = tester@example.com",
      "[init]",
      "\tdefaultBranch = main",
      `[url "${bare.replace(/\\/g, "/")}"]`,
      "\tinsteadOf = https://github.com/example/registry.git",
    ),
  );

  const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (files: Record<string, string>): void => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(seed, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  };
  const commit = (message: string): void => {
    git(seed, "add", "-A");
    git(seed, "commit", "-m", message);
    git(seed, "push", "origin", "main");
  };

  git(root, "init", "--bare", "-b", "main", bare);
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-b", "main");
  git(seed, "remote", "add", "origin", bare);
  write({
    ".gitignore": GITIGNORE,
    "package.json": PACKAGE_JSON,
    "package-lock.json": PACKAGE_LOCK,
    "scripts/walk.mjs": WALK,
    "scripts/validate.mjs": validateScript(o.validateTouchesGitConfig),
    "scripts/site.mjs": siteScript(undefined),
    ".github/CODEOWNERS": o.codeowners ?? "* @tester\n",
    "registry/_umbrellas.yml": UMBRELLAS,
    "registry/acme/payments.yml": PAYMENTS,
    "registry/acme/storefront.yml": STOREFRONT,
  });
  execFileSync(process.execPath, ["scripts/site.mjs"], { cwd: seed });
  commit("Initial registry");
  if (o.siteWritesFile) {
    write({ "scripts/site.mjs": siteScript(o.siteWritesFile) });
    commit("Make the site script leave a file behind");
  }

  const fakeNpm = join(root, "fake-npm.mjs");
  writeFileSync(fakeNpm, FAKE_NPM);

  return {
    root,
    bare,
    registry: "example/registry",
    env,
    npm: { file: process.execPath, args: [fakeNpm] },
    pushToMain(files) {
      write(files);
      commit("Update the registry");
    },
    readAt: (ref, path) => git(bare, "show", `${ref}:${path}`),
    branches: () =>
      git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads")
        .split("\n")
        .filter((name) => name !== ""),
  };
}
