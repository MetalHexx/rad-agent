import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GitHubError, badResponse, isRecord, type GitHubSource } from "../github/client.js";
import { graphql } from "../github/graphql.js";
import { withoutInvisible } from "../github/text.js";
import { keysIn, readScalar, splitFacts } from "./fields.js";
import { repoVariables } from "./shared.js";
import { INSTRUCTIONS_LAST_LINES, PERSON_LAYER_TITLE, TEAM_LAYER_TITLE } from "./words.js";

/** The characters a layer may add; the rest is left out. */
export const MAX_LAYER = 6000;

/** What a team's file adds. `replaces` is whether it says it takes the place of what ships. */
interface TeamText {
  text: string;
  replaces: boolean;
}

/** The agent's instructions for one topic, from the three places they can come from. */
export interface Layers {
  /** What ships with the product. */
  fallback: string;
  team?: TeamText;
  person?: string;
}

const TOPIC = /^[a-z][a-z0-9-]*$/;

/** One layer's text as the agent may read it: line breaks kept, nothing invisible, capped. */
function cleaned(text: string): string {
  const characters = [...withoutInvisible(text).trim()];
  return characters.length <= MAX_LAYER ? characters.join("") : characters.slice(0, MAX_LAYER).join("").trimEnd();
}

/** Whether the default gives way to the team's file: when the file says so, and holds anything. */
export const replacesDefault = (team: TeamText | undefined): boolean => team !== undefined && team.replaces && cleaned(team.text) !== "";

/**
 * The default first, then the team's (which takes the default's place when it says so), then the person's own, and
 * always the two fixed lines from code: the team's instructions win a conflict, and nothing here moves a decision.
 */
export function composeInstructions(l: Layers): string {
  const team = l.team ? cleaned(l.team.text) : "";
  const person = l.person === undefined ? "" : cleaned(l.person);
  const parts: string[] = [];
  if (!replacesDefault(l.team)) parts.push(l.fallback.trim());
  if (team !== "") parts.push(`${TEAM_LAYER_TITLE}\n${team}`);
  if (person !== "") parts.push(`${PERSON_LAYER_TITLE}\n${person}`);
  parts.push(INSTRUCTIONS_LAST_LINES);
  return parts.filter((part) => part !== "").join("\n\n");
}

const personFile = (dir: string, topic: string): string => join(dir, "instructions", `${topic}.md`);

/** The person's own preferences for a topic: `<dir>/instructions/<topic>.md`, or undefined when there is none. */
export function readPersonLayer(dir: string, topic: string): string | undefined {
  if (!TOPIC.test(topic)) return undefined;
  try {
    const text = readFileSync(personFile(dir, topic), "utf8");
    return text.trim() === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Keeps the person's own preferences for a topic. False when they could not be written. */
export function writePersonLayer(dir: string, topic: string, text: string): boolean {
  if (!TOPIC.test(topic)) return false;
  const file = personFile(dir, topic);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${text}\n`);
    renameSync(`${file}.tmp`, file);
    return true;
  } catch {
    return false;
  }
}

/** Takes the person's own preferences for a topic away; there being none is fine. False when the file could not be removed. */
export function removePersonLayer(dir: string, topic: string): boolean {
  if (!TOPIC.test(topic)) return false;
  try {
    rmSync(personFile(dir, topic), { force: true });
    return true;
  } catch {
    return false;
  }
}

/** Whether the facts at the top of a team file say `replaces_default: true`. */
function saysReplaces(facts: string[]): boolean {
  const keys = keysIn(facts, 0, facts.length);
  const key = keys.ok ? keys.keys.find((candidate) => candidate.key === "replaces_default") : undefined;
  return key !== undefined && readScalar(key.rest)?.toLowerCase() === "true";
}

/** The team's file for one topic. `text` is what the agent reads, without the facts at the top. */
export interface TeamLayer extends TeamText {
  /** The lines of the facts, as they are written. */
  facts: string[];
  sha: string;
}

/** Where the team's file for a topic is, on the main branch. */
export const layerPath = (topic: string): string => `team/instructions/${topic}.md`;

/**
 * The team's file with `text` in the place of its own, and the facts at its top as they are, known or not. Undefined
 * when it would not read back as just that: a text that begins with facts would change how the file is read, such as
 * whether it replaces the default, and nobody would have been told.
 */
export function writeTeamLayer(text: string, layer?: Pick<TeamLayer, "facts">): string | undefined {
  const facts = layer?.facts ?? [];
  const file = [...(facts.length === 0 ? [] : ["---", ...facts, "---"]), text, ""].join("\n");
  const read = splitFacts(file);
  return read.body === `${text}\n` && read.facts.length === facts.length ? file : undefined;
}

/** The team's file as GitHub sent it. One too large to send whole may come with no text at all, so that is asked first. */
function readLayerBlob(blob: unknown): TeamLayer | undefined {
  if (blob === null || blob === undefined) return undefined;
  if (!isRecord(blob) || typeof blob.oid !== "string") throw badResponse("the instructions");
  if (blob.isTruncated === true) return undefined;
  if (typeof blob.text !== "string") throw badResponse("the instructions");
  const { facts, body } = splitFacts(blob.text);
  return { text: body, replaces: saysReplaces(facts), facts, sha: blob.oid };
}

/**
 * The team's file for each topic (`layerPath`), in one request. A topic with no
 * file, or one too large for GitHub to send whole, has none.
 */
export async function fetchTeamLayers(src: GitHubSource, topics: readonly string[]): Promise<Record<string, TeamLayer | undefined>> {
  const bad = topics.find((topic) => !TOPIC.test(topic));
  if (bad !== undefined) throw new Error(`not a topic: ${bad}`);
  if (topics.length === 0) return {};
  const fields = topics
    .map((topic, index) => `t${index}: object(expression: "HEAD:${layerPath(topic)}") { ... on Blob { oid text isTruncated } }`)
    .join("\n  ");
  const data = await graphql(src, {
    name: "Instructions",
    query: `query Instructions($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n  ${fields}\n  }\n}`,
    variables: repoVariables(src),
  });
  const repository = data.repository;
  if (!isRecord(repository)) throw new GitHubError("not-found", "GitHub answered with no repository");
  return Object.fromEntries(topics.map((topic, index) => [topic, readLayerBlob(repository[`t${index}`])]));
}
