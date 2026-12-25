/**
 * Reads, checks and edits `CHANGELOG.md`, the one place a release's notes are written. Pure: the text and, for the
 * link checks, how to look at files arrive as parameters, so the unit tests run offline on fixtures.
 */

const SECTIONS = ["Added", "Changed", "Fixed", "Removed"];
const HEADING = /^## \[(Unreleased|\d+\.\d+\.\d+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const linesOf = (text) => text.replace(/\r\n/g, "\n").split("\n");

/** Which lines sit in a fenced code block, the fences included. */
function fenceMask(lines) {
  let open = false;
  return lines.map((line) => {
    if (/^\s*```/.test(line)) {
      open = !open;
      return true;
    }
    return open;
  });
}

/**
 * @param {string} text
 * @returns {{ lines: string[], preamble: string, entries: { heading: string, version: string | null, date: string | null, line: number, body: string }[] }}
 *   `line` is the entry heading's 1-based line number; `version` is null for a heading that is not `## [X.Y.Z]`.
 */
export function parseChangelog(text) {
  const lines = linesOf(text);
  const fenced = fenceMask(lines);
  const starts = lines.flatMap((line, i) => (!fenced[i] && line.startsWith("## ") ? [i] : []));
  const preamble = lines.slice(0, starts[0] ?? lines.length).join("\n").trim();
  const entries = starts.map((start, k) => {
    const match = HEADING.exec(lines[start]);
    return {
      heading: lines[start],
      version: match?.[1] ?? null,
      date: match?.[2] ?? null,
      line: start + 1,
      body: lines.slice(start + 1, starts[k + 1] ?? lines.length).join("\n").trim(),
    };
  });
  return { lines, preamble, entries };
}

/** The entry for `version` (or `"Unreleased"`), or undefined. */
export function entryFor(text, version) {
  return parseChangelog(text).entries.find((entry) => entry.version === version);
}

function serialize(preamble, entries) {
  const parts = [preamble, ...entries.map((entry) => (entry.body ? `${entry.heading}\n\n${entry.body}` : entry.heading))];
  return `${parts.join("\n\n")}\n`;
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function requireRelease(version, date) {
  if (!VERSION.test(version)) throw new Error(`"${version}" is not a version like 1.2.3`);
  if (!validDate(date)) throw new Error(`"${date}" is not a date like 2026-12-31`);
}

const unreleasedOf = (entries) => entries.find((entry) => entry.version === "Unreleased");

function dated(version, date, body) {
  return { heading: `## [${version}] - ${date}`, version, date, line: 0, body };
}

/** Dates what waits under `[Unreleased]` as `version` and leaves a fresh, empty `[Unreleased]` above it. */
export function promote(text, version, date) {
  requireRelease(version, date);
  const { preamble, entries } = parseChangelog(text);
  const unreleased = unreleasedOf(entries);
  if (!unreleased) throw new Error("CHANGELOG.md has no ## [Unreleased] entry to date");
  if (!unreleased.body) throw new Error("Nothing is waiting under [Unreleased]: write the entry there first");
  if (entries.some((entry) => entry.version === version)) throw new Error(`CHANGELOG.md already has an entry for ${version}`);
  const rest = entries.filter((entry) => entry !== unreleased);
  return serialize(preamble, [{ ...unreleased, body: "" }, dated(version, date, unreleased.body), ...rest]);
}

/** Puts `bullets` under `### Changed` in an entry body, creating that section in its place when it is missing. */
function withChanged(body, bullets) {
  const lines = body.split("\n");
  const list = bullets.map((bullet) => `- ${bullet}`);
  const sections = lines.flatMap((line, i) => (/^### /.test(line) ? [{ name: line.slice(4).trim(), at: i }] : []));
  const changed = sections.findIndex((section) => section.name === "Changed");

  if (changed >= 0) {
    const end = sections[changed + 1]?.at ?? lines.length;
    let last = -1;
    for (let i = sections[changed].at + 1; i < end; i++) if (lines[i].startsWith("- ")) last = i;
    const at = last >= 0 ? last + 1 : sections[changed].at + 1;
    const insert = last >= 0 ? list : ["", ...list];
    return [...lines.slice(0, at), ...insert, ...lines.slice(at)].join("\n").trim();
  }

  const later = sections.find((section) => SECTIONS.indexOf(section.name) > SECTIONS.indexOf("Changed"));
  const block = ["### Changed", "", ...list];
  if (later) return [...lines.slice(0, later.at), ...block, "", ...lines.slice(later.at)].join("\n").trim();
  return [body, "", ...block].join("\n").trim();
}

/**
 * The entry a bump writes for the release it makes. Whatever waits under `[Unreleased]` is dated into that release and
 * the bullets join its `### Changed`; with nothing waiting the release gets an entry of just the bullets.
 */
export function addBumpEntry(text, { version, date, bullets }) {
  requireRelease(version, date);
  if (bullets.length === 0) throw new Error("A bump entry needs at least one bullet");
  const { preamble, entries } = parseChangelog(text);
  const unreleased = unreleasedOf(entries);
  if (!unreleased) throw new Error("CHANGELOG.md has no ## [Unreleased] entry");
  if (entries.some((entry) => entry.version === version)) throw new Error(`CHANGELOG.md already has an entry for ${version}`);
  const rest = entries.filter((entry) => entry !== unreleased);
  const body = withChanged(unreleased.body, bullets);
  return serialize(preamble, [{ ...unreleased, body: "" }, dated(version, date, body), ...rest]);
}

/**
 * Makes an entry's relative links work anywhere, as the GitHub release's notes need: a link goes to the file as it stood
 * at `ref`, an image to its raw file. Absolute links, bare anchors and code fences are left alone.
 */
export function absolutize(body, { repo, ref }) {
  const blob = (path) => `https://github.com/${repo}/blob/${ref}/${path}`;
  const raw = (path) => `https://raw.githubusercontent.com/${repo}/${ref}/${path}`;
  const relative = (target) => !SCHEME.test(target) && !target.startsWith("#") && !target.startsWith("//");
  const clean = (target) => target.replace(/^\.\//, "");
  const lines = body.split("\n");
  const fenced = fenceMask(lines);
  return lines
    .map((line, i) => {
      if (fenced[i]) return line;
      return line
        .replace(/(!?)\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (whole, bang, label, target, title) =>
          relative(target) ? `${bang}[${label}](${(bang ? raw : blob)(clean(target))}${title})` : whole,
        )
        .replace(/(<img\b[^>]*?\ssrc=")([^"]+)(")/g, (whole, open, target, close) =>
          relative(target) ? `${open}${raw(clean(target))}${close}` : whole,
        )
        .replace(/(<a\b[^>]*?\shref=")([^"]+)(")/g, (whole, open, target, close) =>
          relative(target) ? `${open}${blob(clean(target))}${close}` : whole,
        );
    })
    .join("\n");
}

/** The anchors GitHub gives a markdown file's headings: lower case, punctuation gone, spaces to hyphens, repeats numbered. */
export function anchorsOf(markdown) {
  const lines = linesOf(markdown);
  const fenced = fenceMask(lines);
  const seen = new Map();
  const anchors = [];
  lines.forEach((line, i) => {
    const match = !fenced[i] && /^#{1,6}\s+(.*?)\s*$/.exec(line);
    if (!match) return;
    const slug = match[1]
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.push(count === 0 ? slug : `${slug}-${count}`);
  });
  return anchors;
}

/** Every link and image target in a markdown text that stays in the repo (no scheme, no `//`), with its 1-based line. Code fences are left out. */
export function relativeTargets(markdown) {
  const lines = linesOf(markdown);
  const fenced = fenceMask(lines);
  return lines.flatMap((line, i) => {
    if (fenced[i]) return [];
    const targets = [
      ...[...line.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]),
      ...[...line.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((match) => match[1]),
    ];
    return targets.filter((target) => !SCHEME.test(target) && !target.startsWith("//")).map((target) => ({ target, line: i + 1 }));
  });
}

/** Today's date as the changelog writes it. */
export function dateOf(now) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function compareVersions(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * The problems with a changelog, as short sentences naming the line; an empty list means it is sound. With `version`
 * that release must have a dated entry with bullets. With `exists(path)` and `anchors(path)` every relative link and
 * image is followed; without them the link checks are skipped. How an entry reads (headline, one-line bullets) is
 * guidance in the release skill, not checked here.
 */
export function checkChangelog(text, { version, exists, anchors } = {}) {
  const problems = [];
  const { lines, entries } = parseChangelog(text);
  const fenced = fenceMask(lines);

  if (lines.find((line) => line.trim() !== "") !== "# Changelog") problems.push("line 1: the file must start with # Changelog");
  if (entries[0]?.version !== "Unreleased") problems.push("the first entry must be ## [Unreleased]");

  let previous;
  entries.forEach((entry, i) => {
    const where = `line ${entry.line}`;
    if (entry.version === null) {
      problems.push(`${where}: "${entry.heading}" must read ## [X.Y.Z] - YYYY-MM-DD`);
      return;
    }
    if (entry.version === "Unreleased") {
      if (i > 0) problems.push(`${where}: ## [Unreleased] must be the first entry`);
      if (entry.date) problems.push(`${where}: ## [Unreleased] takes no date`);
      return;
    }
    if (!entry.date) problems.push(`${where}: ${entry.version} must read ## [X.Y.Z] - YYYY-MM-DD`);
    else if (!validDate(entry.date)) problems.push(`${where}: ${entry.date} is not a real date`);
    if (previous && compareVersions(entry.version, previous) >= 0) {
      problems.push(`${where}: versions must go down the file, and ${entry.version} is not older than ${previous}`);
    }
    previous = entry.version;
  });

  for (const entry of entries) {
    let last = -1;
    const seen = new Set();
    for (let i = entry.line; i < lines.length && !(lines[i].startsWith("## ") && !fenced[i]); i++) {
      const match = !fenced[i] && /^### (.*?)\s*$/.exec(lines[i]);
      if (!match) continue;
      const at = SECTIONS.indexOf(match[1]);
      if (at < 0) problems.push(`line ${i + 1}: "### ${match[1]}" is not a section: use ${SECTIONS.join(", ")}`);
      else if (seen.has(match[1])) problems.push(`line ${i + 1}: ### ${match[1]} appears more than once in one entry`);
      else if (at < last) problems.push(`line ${i + 1}: ### ${match[1]} is out of order: use ${SECTIONS.join(", ")}`);
      seen.add(match[1]);
      last = Math.max(last, at);
    }
  }

  lines.forEach((line, i) => {
    const odd = [...line].find((char) => char.charCodeAt(0) > 126 || char.charCodeAt(0) < 32);
    if (odd) {
      const code = odd.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
      problems.push(`line ${i + 1}: use plain ASCII, not U+${code}`);
    }
  });

  if (exists) {
    for (const { target, line } of relativeTargets(text)) {
      if (target.startsWith("#")) {
        problems.push(`line ${line}: ${target} points inside this file, which release notes cannot follow: link to a full path`);
        continue;
      }
      const [path, anchor] = target.replace(/^\.\//, "").split("#");
      if (!exists(path)) problems.push(`line ${line}: ${target} points at a file that does not exist`);
      else if (anchor !== undefined && !(path.endsWith(".md") && anchors?.(path).includes(anchor))) {
        problems.push(`line ${line}: ${target} points at a heading that does not exist`);
      }
    }
  }

  if (version) {
    const entry = entries.find((candidate) => candidate.version === version);
    if (!entry) {
      problems.push(
        unreleasedOf(entries)?.body
          ? `${version} has no dated entry: finish the entry under [Unreleased], then run node scripts/changelog.mjs promote ${version}`
          : `there is no entry for ${version}: write it under [Unreleased], then run node scripts/changelog.mjs promote ${version}`,
      );
    } else if (!/^- /m.test(entry.body)) {
      problems.push(`the entry for ${version} has no bullets`);
    }
  }

  return problems;
}
