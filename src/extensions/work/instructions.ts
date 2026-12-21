import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mergeProposed, proposeChange } from "../../team/change.js";
import { MAX_LAYER, composeInstructions, fetchTeamLayers, readPersonLayer, writePersonLayer } from "../../team/instructions.js";
import { fetchTeam } from "../../team/shared.js";
import { productOwners } from "../../team/team-file.js";
import * as teamWords from "../../team/words.js";
import { productAreasText, registryDomains } from "../../work/domains.js";
import { DEFAULTS, type Topic } from "../../work/instructions.js";
import * as words from "../../work/words.js";
import { onTeamRepo, type WorkSession } from "./session.js";

/** The local folders the agent's side works with. */
export interface WorkFolders {
  /** `builtinDir(stateDir, "work")`: the person's own instructions live under it. */
  workDir: string;
  /** `builtinDir(stateDir, "repo-registry")`: the registry's local copy, read and never fetched. */
  registryDir: string;
}

// ---- reading and composing -------------------------------------------------------------------------------------------

/** The team's file for each topic, or none: a failure to read them only means the default and the person's own are used. */
async function teamLayers(session: WorkSession, topics: readonly Topic[]): ReturnType<typeof fetchTeamLayers> {
  const got = await onTeamRepo(session, "read the team's instructions", (src) => fetchTeamLayers(src, topics));
  return got.ok ? got.value : {};
}

/** The three layers of each topic composed, one after the other. */
export async function composedInstructions(session: WorkSession, workDir: string, topics: readonly Topic[]): Promise<string> {
  const team = await teamLayers(session, topics);
  return topics
    .map((topic) => {
      const layer = team[topic];
      const person = readPersonLayer(workDir, topic);
      const text = composeInstructions({
        fallback: DEFAULTS[topic],
        ...(layer !== undefined ? { team: { text: layer.text, replaces: layer.replaces } } : {}),
        ...(person !== undefined ? { person } : {}),
      });
      return topics.length === 1 ? text : `Instructions for ${topic}:\n${text}`;
    })
    .join("\n\n");
}

/** The instructions for the topics, with the product areas when a registry is connected. */
export async function instructionsWithAreas(session: WorkSession, o: WorkFolders, topics: readonly Topic[]): Promise<string> {
  const text = await composedInstructions(session, o.workDir, topics);
  const areas = registryDomains(o.registryDir);
  return areas === undefined || areas.length === 0 ? text : `${text}\n\n${productAreasText(areas)}`;
}

/** The three layers of one topic side by side, for the agent to say what each one holds. */
export async function readLayers(session: WorkSession, workDir: string, topic: Topic): Promise<string> {
  const team = (await teamLayers(session, [topic]))[topic];
  const person = readPersonLayer(workDir, topic);
  return words.layersWords(topic, {
    fallback: DEFAULTS[topic],
    ...(team !== undefined ? { team: { text: team.text, replaces: team.replaces } } : {}),
    ...(person !== undefined ? { person } : {}),
  });
}

// ---- changing --------------------------------------------------------------------------------------------------------

/** Changes the person's own layer of a topic (the default), or proposes the team's, after the person's yes. */
export async function changeLayer(session: WorkSession, workDir: string, change: { topic: Topic; layer: unknown; text: string }, ctx: ExtensionContext): Promise<string> {
  if (!ctx.hasUI) return words.NO_SCREEN;
  const { topic, layer } = change;
  const after = change.text.trim();
  if ([...after].length > MAX_LAYER) return words.layerTooLong(MAX_LAYER);
  if (layer === undefined || layer === "person") return changePersonLayer(workDir, topic, after, ctx);
  return layer === "team" ? proposeTeamLayer(session, topic, after, ctx) : words.UNKNOWN_LAYER;
}

async function changePersonLayer(workDir: string, topic: Topic, after: string, ctx: ExtensionContext): Promise<string> {
  const before = readPersonLayer(workDir, topic);
  if (!(await ctx.ui.confirm(words.CHANGE_INSTRUCTIONS_TITLE, words.changeInstructionsMessage({ layer: "person", topic, before, after })))) return words.SAID_NO;
  return writePersonLayer(workDir, topic, after) ? words.personInstructionsSaved(topic) : words.COULDNT_WRITE_INSTRUCTIONS;
}

/** Opens a pull request with the team's new text, only when the file is still the one the person was shown. */
async function proposeTeamLayer(session: WorkSession, topic: Topic, after: string, ctx: ExtensionContext): Promise<string> {
  const path = `team/instructions/${topic}.md`;
  const looked = await onTeamRepo(session, "read the team's instructions", async (src) => (await fetchTeamLayers(src, [topic]))[topic]);
  if (!looked.ok) return words.stillInChat(looked.text);
  const before = looked.value;
  if (!(await ctx.ui.confirm(words.CHANGE_INSTRUCTIONS_TITLE, words.changeInstructionsMessage({ layer: "team", topic, before: before?.text, after })))) return words.SAID_NO;
  const file = `${before?.replaces === true ? "---\nreplaces_default: true\n---\n" : ""}${after}\n`;

  const opened = await onTeamRepo(session, "open the change", async (src) => {
    const fresh = (await fetchTeamLayers(src, [topic]))[topic];
    if (fresh?.sha !== before?.sha) return { kind: "stale" as const };
    const now = await fetchTeam(src);
    const proposed = await proposeChange(src, now, { path, text: file, ...(before !== undefined ? { sha: before.sha } : {}), title: `Change the ${topic} instructions`, what: `Changes what the agent is told about ${topic} for work items.` }, session.now());
    if (!proposed.ok) return { kind: "failed" as const, text: proposed.text };
    const owners = now.file.kind === "ok" ? productOwners(now.file.team).map((member) => member.github) : [];
    return { kind: "opened" as const, proposed, owner: now.productOwner, owners };
  });
  if (!opened.ok) return words.stillInChat(opened.text);
  const done = opened.value;
  if (done.kind === "stale") return teamWords.CHANGED_SINCE;
  if (done.kind === "failed") return done.text;
  const { proposed } = done;
  if (!done.owner) return teamWords.needsOwner(done.owners, proposed.url);
  const choice = await ctx.ui.select(teamWords.openedTitle(proposed.url), [teamWords.OPTION_MERGE_NOW, teamWords.OPTION_LEAVE_OPEN]);
  if (choice !== teamWords.OPTION_MERGE_NOW) return teamWords.leftOpen(proposed.url);
  const merged = await onTeamRepo(session, "merge the change", (src) => mergeProposed(src, proposed, session.sleep));
  if (!merged.ok) return teamWords.mergeNotDone(merged.text, proposed.url);
  return merged.value.ok ? teamWords.MERGED : teamWords.mergeNotDone(merged.value.text, proposed.url);
}
