import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  APP_FILES,
  findPlatformSpecificPackages,
  nodeArchiveName,
  nodeDownloadUrl,
  releaseJsonText,
  sha256SumsText,
  unixLauncher,
  unixNpmWrapper,
  windowsLauncher,
} from "./lib/release-files.mjs";
import {
  LICENSE_FILE,
  TOOL_IDS,
  parseToolsPin,
  toolArchiveName,
  toolBinaryName,
  toolDownloadUrl,
} from "./lib/tools.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const USAGE =
  "usage: node scripts/package.mjs [--targets host|all|<id,id>] [--out release] [--commit <sha>]\n(windows targets packed off Windows need zip and unzip on PATH)";

function fail(message) {
  console.error(`package: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error || result.status !== 0) {
    fail(`${command} ${args.join(" ")} failed${result.error ? `: ${result.error.message}` : ` (exit ${result.status})`}`);
  }
}

function available(command) {
  return !spawnSync(command, ["--version"], { stdio: "ignore" }).error;
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function sha256File(file) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

function parseArgs(argv) {
  const options = { targets: "host", out: "release", commit: undefined };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!["--targets", "--out", "--commit"].includes(flag) || value === undefined) fail(`bad argument ${flag ?? ""}\n${USAGE}`);
    options[flag.slice(2)] = value;
  }
  return options;
}

function resolveTargets(spec, { TARGETS, currentTarget }) {
  if (spec === "all") return [...TARGETS];
  if (spec === "host") {
    const host = currentTarget();
    if (!host) fail(`this platform (${process.platform}/${process.arch}) has no build target`);
    return [host];
  }
  const targets = spec.split(",").map((id) => id.trim());
  for (const id of targets) if (!TARGETS.includes(id)) fail(`unknown target "${id}"; expected one of ${TARGETS.join(", ")}`);
  return [...new Set(targets)];
}

function resolveCommit(explicit) {
  if (explicit) return explicit;
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

const windowsTar = () => join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

/** Downloads `url` into `.cache/<cacheName>/`, or reuses the cached copy, and checks it against the pinned SHA-256. */
async function fetchPinned({ url, file, expected, cacheName, pinFile }) {
  if (!expected) fail(`${pinFile} has no sha256 for ${file}`);
  const cached = join(root, ".cache", cacheName, file);
  if (existsSync(cached) && (await sha256File(cached)) === expected) return cached;

  mkdirSync(dirname(cached), { recursive: true });
  console.log(`downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok || !response.body) fail(`download of ${url} failed: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(cached));
  const actual = await sha256File(cached);
  if (actual !== expected) {
    rmSync(cached, { force: true });
    fail(`${file} checksum mismatch: expected ${expected}, got ${actual}`);
  }
  return cached;
}

const fetchNodeArchive = (pin, file) =>
  fetchPinned({
    url: nodeDownloadUrl(pin.version, file),
    file,
    expected: pin.sha256[file],
    cacheName: "node",
    pinFile: "build/node.json",
  });

/** Extracts `archive` into an empty `workDir` and returns the single top-level folder every pinned archive has. */
function extractArchive(archive, workDir) {
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  if (archive.endsWith(".zip")) {
    if (process.platform === "win32") run(windowsTar(), ["-xf", archive, "-C", workDir]);
    else run("unzip", ["-q", archive, "-d", workDir]);
  } else {
    run("tar", ["-xzf", archive, "-C", workDir]);
  }
  const [top, ...rest] = readdirSync(workDir);
  if (!top || rest.length > 0) fail(`unexpected layout in ${archive}`);
  return join(workDir, top);
}

/** Extracts Node's archive and moves its single top-level folder to `nodeDir`, minus `include/` and `share/`. */
function extractNode(archive, nodeDir, workDir) {
  renameSync(extractArchive(archive, workDir), nodeDir);
  for (const dir of ["include", "share"]) rmSync(join(nodeDir, dir), { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
}

/**
 * Puts `rg` and `fd` in `<build>/tools/`, each with its licence files under `tools/licenses/<tool>/`. The host adds this
 * folder to PATH, so pi finds them there and never downloads its own.
 */
async function stageTools({ targetDir, target, toolPins, stageRoot }) {
  const toolsDir = join(targetDir, "tools");
  mkdirSync(toolsDir, { recursive: true });
  for (const tool of TOOL_IDS) {
    const pin = toolPins[tool];
    const file = toolArchiveName(tool, pin.version, target);
    const archive = await fetchPinned({
      url: toolDownloadUrl(tool, pin.version, file),
      file,
      expected: pin.sha256[file],
      cacheName: "tools",
      pinFile: "build/tools.json",
    });
    const workDir = join(stageRoot, `${target}.${tool}-extract`);
    const extracted = extractArchive(archive, workDir);

    const binary = toolBinaryName(tool, target);
    if (!existsSync(join(extracted, binary))) fail(`${file} has no ${binary}`);
    copyFileSync(join(extracted, binary), join(toolsDir, binary));
    if (!target.startsWith("windows-")) chmodSync(join(toolsDir, binary), 0o755);

    const licenses = readdirSync(extracted).filter((name) => LICENSE_FILE.test(name));
    if (licenses.length === 0) fail(`${file} carries no licence file`);
    const licenseDir = join(toolsDir, "licenses", tool);
    mkdirSync(licenseDir, { recursive: true });
    for (const name of licenses) copyFileSync(join(extracted, name), join(licenseDir, name));
    rmSync(workDir, { recursive: true, force: true });
  }
}

function stageApp(stageDir) {
  const lock = readJson(join(root, "package-lock.json"));
  const specific = findPlatformSpecificPackages(lock);
  if (specific.length > 0) {
    fail(
      `package-lock.json has os/cpu-specific packages (${specific.slice(0, 5).join(", ")}${specific.length > 5 ? ", ..." : ""}); ` +
        "one shared app tree no longer serves every target, so per-target installs are required",
    );
  }
  const appDir = join(stageDir, "app");
  mkdirSync(appDir, { recursive: true });
  for (const file of APP_FILES) copyFileSync(join(root, file), join(appDir, file));
  cpSync(join(root, "dist"), join(appDir, "dist"), { recursive: true });
  const npmCi = ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"];
  if (process.platform === "win32") run(`npm.cmd ${npmCi.join(" ")}`, [], { cwd: appDir, shell: true });
  else run("npm", npmCi, { cwd: appDir });
  return appDir;
}

function writeLaunchers(targetDir, target, command) {
  const binDir = join(targetDir, "bin");
  mkdirSync(binDir, { recursive: true });
  if (target.startsWith("windows-")) {
    writeFileSync(join(binDir, `${command}.cmd`), windowsLauncher());
    return;
  }
  writeFileSync(join(binDir, command), unixLauncher());
  writeFileSync(join(binDir, "npm"), unixNpmWrapper());
  chmodSync(join(binDir, command), 0o755);
  chmodSync(join(binDir, "npm"), 0o755);
}

async function buildTarget({ target, stageRoot, appStage, pin, toolPins, product, pkg, piVersion, commit }) {
  const targetDir = join(stageRoot, target);
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  const archive = await fetchNodeArchive(pin, nodeArchiveName(pin.version, target));
  extractNode(archive, join(targetDir, "node"), join(stageRoot, `${target}.node-extract`));
  await stageTools({ targetDir, target, toolPins, stageRoot });
  cpSync(appStage, join(targetDir, "app"), { recursive: true, verbatimSymlinks: true });
  writeLaunchers(targetDir, target, product.command);

  const info = {
    name: product.name,
    command: product.command,
    version: pkg.version,
    pi: piVersion,
    node: pin.version,
    tools: Object.fromEntries(TOOL_IDS.map((tool) => [tool, toolPins[tool].version])),
    target,
    commit,
  };
  writeFileSync(join(targetDir, "build.json"), `${JSON.stringify(info, null, 2)}\n`);
  return targetDir;
}

function createArchive(targetDir, target, outFile) {
  rmSync(outFile, { force: true });
  if (target.startsWith("windows-")) {
    if (available("zip")) run("zip", ["-qrX", outFile, "."], { cwd: targetDir });
    else if (process.platform === "win32") run(windowsTar(), ["-a", "-cf", outFile, "-C", targetDir, "."]);
    else fail("packaging a windows target needs `zip` on PATH");
    return;
  }
  const args = ["--sort=name", "--owner=0", "--group=0", "--numeric-owner"];
  if (process.env.SOURCE_DATE_EPOCH) args.push(`--mtime=@${process.env.SOURCE_DATE_EPOCH}`);
  run("tar", [...args, "--use-compress-program=gzip -n", "-cf", outFile, "-C", targetDir, "."]);
}

async function main(argv) {
  const options = parseArgs(argv);
  const layoutFile = join(root, "dist", "layout.js");
  if (!existsSync(layoutFile)) fail("dist/ is missing; run `npm run build` first");
  const layout = await import(pathToFileURL(layoutFile).href);

  const targets = resolveTargets(options.targets, layout);
  const unix = targets.filter((target) => !target.startsWith("windows-"));
  if (unix.length > 0 && process.platform !== "linux") {
    fail(`packing ${unix.join(", ")} requires Linux (GNU tar keeps the executable bits); Windows and macOS can only pack windows targets`);
  }

  if (process.platform !== "win32" && targets.some((target) => target.startsWith("windows-"))) {
    const missing = ["zip", "unzip"].filter((tool) => !available(tool));
    if (missing.length > 0) fail(`packing windows targets on ${process.platform} needs ${missing.join(" and ")} on PATH (for example: apt install zip unzip)`);
  }

  const pin = readJson(join(root, "build", "node.json"));
  let toolPins;
  try {
    toolPins = parseToolsPin(readJson(join(root, "build", "tools.json")));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const product = readJson(join(root, "product.json"));
  const pkg = readJson(join(root, "package.json"));
  const commit = resolveCommit(options.commit);
  const outDir = resolve(root, options.out);
  const stageRoot = join(root, ".stage");

  rmSync(stageRoot, { recursive: true, force: true });
  const appStage = stageApp(stageRoot);
  const piVersion = readJson(join(appStage, "node_modules", ...PI_PACKAGE.split("/"), "package.json")).version;

  mkdirSync(outDir, { recursive: true });
  const assets = [];
  for (const target of targets) {
    const targetDir = await buildTarget({ target, stageRoot, appStage, pin, toolPins, product, pkg, piVersion, commit });
    const file = layout.assetFileName(target);
    createArchive(targetDir, target, join(outDir, file));
    assets.push({ target, file, sha256: await sha256File(join(outDir, file)) });
    console.log(`packed ${file}`);
  }

  writeFileSync(join(outDir, "SHA256SUMS"), sha256SumsText(assets));
  writeFileSync(
    join(outDir, "release.json"),
    releaseJsonText({ version: pkg.version, name: product.name, pi: piVersion, node: pin.version, commit, assets }),
  );
  for (const installer of ["install.sh", "install.ps1"]) {
    copyFileSync(join(root, installer), join(outDir, installer));
  }
  console.log(`wrote ${outDir}`);
}

await main(process.argv.slice(2));
