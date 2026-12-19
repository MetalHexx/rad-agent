import { isLogin } from "../github/address.js";
import { yamlScalar } from "../registry/fragment.js";
import {
  commentOf,
  indentOf,
  itemView,
  itemsOf,
  joinLines,
  keysIn,
  readFlowList,
  readScalar,
  splitLines,
  type Bad,
  type Item,
  type Key,
} from "./fields.js";
import { TEAM_FILE_NOTE } from "./words.js";

export interface Member {
  name: string;
  github: string;
  roles: string[];
}
export interface TeamFile {
  version: number;
  /** The file says a version newer than this code knows: read as far as it can be, never edited. */
  newer: boolean;
  name?: string;
  members: Member[];
}

export const PRODUCT_OWNER = "product-owner";
const SUPPORTED_VERSION = 1;

interface MemberAt {
  member: Member;
  item: Item;
  roles?: Key;
}
interface Parsed {
  team: TeamFile;
  members?: Key;
  at: MemberAt[];
  /** The first line the reader could not follow, 0-based. */
  problem?: number;
}

const plain = (m: Member): Member => ({ name: m.name, github: m.github, roles: [...m.roles] });
const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function readRoles(lines: readonly string[], key: Key | undefined): string[] | undefined {
  if (!key || (key.rest === "" && key.end === key.line + 1)) return [];
  if (key.rest !== "") {
    if (key.end !== key.line + 1) return undefined;
    const single = readScalar(key.rest);
    return readFlowList(key.rest) ?? (single === undefined ? undefined : [single]);
  }
  const items = itemsOf(lines, key);
  if (!items.ok) return undefined;
  const roles: string[] = [];
  for (const item of items.items) {
    const role = item.end === item.line + 1 ? readScalar(item.rest) : undefined;
    if (role === undefined) return undefined;
    roles.push(role);
  }
  return roles;
}

function readMember(lines: readonly string[], item: Item): { member: MemberAt } | Bad {
  const keys = keysIn(itemView(lines, item), item.line, item.end);
  if (!keys.ok) return keys;
  const find = (name: string): Key | undefined => keys.keys.find((key) => key.key === name);
  const githubKey = find("github");
  const github = githubKey && githubKey.end === githubKey.line + 1 ? readScalar(githubKey.rest) : undefined;
  if (!githubKey || github === undefined || !isLogin(github)) return { ok: false, line: githubKey?.line ?? item.line };
  const nameKey = find("name");
  const name = nameKey ? (nameKey.end === nameKey.line + 1 ? readScalar(nameKey.rest) : undefined) : github;
  if (name === undefined) return { ok: false, line: nameKey!.line };
  const rolesKey = find("roles");
  const roles = readRoles(lines, rolesKey);
  if (roles === undefined) return { ok: false, line: rolesKey!.line };
  return { member: { member: { name, github, roles }, item, ...(rolesKey ? { roles: rolesKey } : {}) } };
}

function parse(lines: readonly string[]): { ok: true; parsed: Parsed } | Bad {
  const view = lines.length > 0 ? [lines[0]!.replace(/^\ufeff/, ""), ...lines.slice(1)] : lines;
  const top = keysIn(view, 0, view.length);
  if (!top.ok) return top;
  let problem: number | undefined;
  const flag = (line: number): void => {
    problem ??= line;
  };
  const known = new Map<string, Key>();
  for (const key of top.keys) {
    if (key.key !== "version" && key.key !== "name" && key.key !== "members") continue;
    if (known.has(key.key)) flag(key.line);
    else known.set(key.key, key);
  }

  const versionKey = known.get("version");
  const version = versionKey ? (versionKey.end === versionKey.line + 1 ? readScalar(versionKey.rest) : undefined) : String(SUPPORTED_VERSION);
  if (version === undefined || !/^\d+$/.test(version)) return { ok: false, line: versionKey!.line };

  const nameKey = known.get("name");
  let name: string | undefined;
  if (nameKey && !(nameKey.rest === "" && nameKey.end === nameKey.line + 1)) {
    name = nameKey.end === nameKey.line + 1 ? readScalar(nameKey.rest) : undefined;
    if (name === undefined) flag(nameKey.line);
  }

  const membersKey = known.get("members");
  const at: MemberAt[] = [];
  if (membersKey && membersKey.rest !== "[]") {
    const items = membersKey.rest === "" ? itemsOf(view, membersKey) : undefined;
    if (!items) flag(membersKey.line);
    else if (!items.ok) flag(items.line);
    else {
      for (const item of items.items) {
        const read = readMember(view, item);
        if ("member" in read) at.push(read.member);
        else flag(read.line);
      }
    }
  }

  const number = Number(version);
  const team: TeamFile = {
    version: number,
    newer: number > SUPPORTED_VERSION,
    ...(name !== undefined ? { name } : {}),
    members: at.map((entry) => entry.member),
  };
  if (problem !== undefined && !team.newer) return { ok: false, line: problem };
  return { ok: true, parsed: { team, ...(membersKey ? { members: membersKey } : {}), at, ...(problem !== undefined ? { problem } : {}) } };
}

/** The team file's contents. `line` is 1-based and names the first line a known key could not be followed at. */
export function readTeamFile(text: string): { ok: true; team: TeamFile } | { ok: false; line: number } {
  const result = parse(splitLines(text).lines);
  return result.ok ? { ok: true, team: result.parsed.team } : { ok: false, line: result.line + 1 };
}

const pad = (width: number): string => " ".repeat(width);

/** A list item inside `[...]`, where commas and brackets would end a plain scalar. */
function flowItem(value: string): string {
  const scalar = yamlScalar(value);
  return scalar === value && /[,[\]{}]/.test(value) ? JSON.stringify(value) : scalar;
}
const rolesValue = (roles: readonly string[]): string => `[${roles.map(flowItem).join(", ")}]`;

function memberLines(member: Member, dash: number, field = dash + 2): string[] {
  return [
    `${pad(dash)}- name: ${yamlScalar(member.name)}`,
    `${pad(field)}github: ${yamlScalar(member.github)}`,
    `${pad(field)}roles: ${rolesValue(member.roles)}`,
  ];
}

/** A new team file: the version, the name and the people. */
export function newTeamFile(o: { name: string; members: Member[] }): string {
  const lines = [...TEAM_FILE_NOTE.split("\n"), `version: ${SUPPORTED_VERSION}`, `name: ${yamlScalar(o.name)}`, "members:"];
  for (const member of o.members) lines.push(...memberLines(member, 2));
  return `${lines.join("\n")}\n`;
}

export function isProductOwner(team: TeamFile, login: string): boolean {
  return team.members.some((member) => sameLogin(member.github, login) && member.roles.includes(PRODUCT_OWNER));
}

/** The members a typed name means: by GitHub name or whole name, ignoring case, else (two letters or more) part of a name. */
export function membersCalled(members: readonly Member[], typed: string): Member[] {
  const wanted = typed.trim().replace(/^@/, "").toLowerCase();
  const exact = members.filter((member) => member.github.toLowerCase() === wanted || member.name.trim().toLowerCase() === wanted);
  return exact.length > 0 ? exact : members.filter((member) => wanted.length >= 2 && member.name.toLowerCase().includes(wanted));
}

export function productOwners(team: TeamFile): Member[] {
  return team.members.filter((member) => member.roles.includes(PRODUCT_OWNER));
}

export type TeamEdit =
  | { kind: "add"; member: Member }
  | { kind: "remove"; github: string }
  | { kind: "roles"; github: string; roles: string[] };
export type TeamEditResult = { ok: true; text: string } | { ok: false; why: "newer" | "unreadable" | "unknown-person" | "already-there" | "last-owner" };

const unreadable: TeamEditResult = { ok: false, why: "unreadable" };

/** What the team should read as after `edit`, or why it cannot be done. */
function expected(team: TeamFile, edit: TeamEdit): { members: Member[] } | { why: "unknown-person" | "already-there" | "last-owner" } {
  if (edit.kind === "add") {
    if (team.members.some((member) => sameLogin(member.github, edit.member.github))) return { why: "already-there" };
    return { members: [...team.members, plain(edit.member)] };
  }
  const found = team.members.find((member) => sameLogin(member.github, edit.github));
  if (!found) return { why: "unknown-person" };
  const staysOwner = edit.kind === "roles" && edit.roles.includes(PRODUCT_OWNER);
  if (found.roles.includes(PRODUCT_OWNER) && !staysOwner && productOwners(team).length === 1) return { why: "last-owner" };
  return {
    members: edit.kind === "remove" ? team.members.filter((member) => member !== found) : team.members.map((member) => (member === found ? plain({ ...member, roles: edit.roles }) : member)),
  };
}

/**
 * Applies one edit to the lines it owns and leaves every other byte alone: comments, order, unknown keys and roles,
 * line endings. The result is read again and compared with what was meant; if it differs nothing is returned.
 */
export function editTeamFile(text: string, edit: TeamEdit): TeamEditResult {
  const split = splitLines(text);
  if (split.mixed) return unreadable;
  const read = parse(split.lines);
  if (!read.ok) return unreadable;
  const { parsed } = read;
  if (parsed.team.newer) return { ok: false, why: "newer" };
  if (parsed.problem !== undefined) return unreadable;
  const target = edit.kind === "add" ? undefined : parsed.at.filter((entry) => sameLogin(entry.member.github, edit.github));
  if (target && target.length > 1) return unreadable;
  const want = expected(parsed.team, edit);
  if ("why" in want) return { ok: false, why: want.why };

  const lines = split.lines.slice();
  let finalNewline = split.finalNewline;
  if (edit.kind === "add") {
    const first = parsed.at[0]?.item;
    const dash = first ? indentOf(lines[first.line]!) : (parsed.members?.indent ?? 0) + 2;
    let insertAt = lines.length;
    if (parsed.members) {
      insertAt = parsed.members.end;
      if (parsed.members.rest === "[]") {
        lines[parsed.members.line] = lines[parsed.members.line]!.slice(0, parsed.members.colon + 1) + commentOf(lines[parsed.members.line]!);
      }
    } else {
      if (lines.length === 0) finalNewline = true;
      lines.splice(insertAt, 0, "members:");
      insertAt += 1;
    }
    lines.splice(insertAt, 0, ...memberLines(edit.member, dash, first?.col));
  } else if (edit.kind === "remove") {
    const item = target![0]!.item;
    lines.splice(item.line, item.end - item.line);
  } else {
    const entry = target![0]!;
    if (entry.roles) {
      const key = entry.roles;
      const tail = key.end === key.line + 1 ? commentOf(lines[key.line]!) : "";
      lines.splice(key.line, key.end - key.line, `${lines[key.line]!.slice(0, key.colon + 1)} ${rolesValue(edit.roles)}${tail}`);
    } else {
      lines.splice(entry.item.end, 0, `${pad(entry.item.col)}roles: ${rolesValue(edit.roles)}`);
    }
  }

  const result = joinLines({ lines, eol: split.eol, finalNewline });
  const again = readTeamFile(result);
  const meant = JSON.stringify({ ...parsed.team, members: want.members });
  if (!again.ok || JSON.stringify(again.team) !== meant) return unreadable;
  return { ok: true, text: result };
}
