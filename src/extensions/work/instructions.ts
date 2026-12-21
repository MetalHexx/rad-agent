import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mergeProposed, proposeChange, type TeamChange } from "../../team/change.js";
import {
  MAX_LAYER,
  composeInstructions,
  fetchTeamLayers,
  readPersonLayer,
  removePersonLayer,
  replacesDefault,
  writePersonLayer,
  type TeamLayer,
} from "../../team/instructions.js";
import { fetchTeam } from "../../team/shared.js";
import { productOwners } from "../../team/team-file.js";
import * as teamWords from "../../team/words.js";
import { layersWords } from "../../work/agent-words.js";
import { productAreasText, registryDomains } from "../../work/domains.js";
import * as layerWords from "../../work/instruction-words.js";
import { DEFAULTS, talkingTo, type Topic } from "../../work/instructions.js";
import { NO_SCREEN, SAID_NO, stillInChat } from "../../work/words.js";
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

/** What the agent is told when someone is about to write an idea up. Who they are is only said when it is already known. */
export async function instructionsToStart(session: WorkSession, o: WorkFolders): Promise<string> {
  const text = await instructionsWithAreas(session, o, ["interview", "intent"]);
  const seen = session.seen();
  return seen === undefined ? text : `${talkingTo(seen.login)}\n\n${text}`;
}

/** The three layers of one topic side by side, for the agent to say what each one holds. */
export async function readLayers(session: WorkSession, workDir: string, topic: Topic): Promise<string> {
  const team = (await teamLayers(session, [topic]))[topic];
  const person = readPersonLayer(workDir, topic);
  return layersWords(topic, {
    fallback: DEFAULTS[topic],
    ...(team !== undefined ? { team: { text: team.text, replaces: team.replaces } } : {}),
    ...(person !== undefined ? { person } : {}),
  });
}

// ---- changing --------------------------------------------------------------------------------------------------------

/** What becomes of the text that was added for a topic: other text, or none. */
export type LayerEdit = { text: string } | { remove: true };

/** Changes or removes the person's own layer of a topic (the default), or proposes the same for the team's, after the person's yes. */
export async function changeLayer(session: WorkSession, workDir: string, at: { topic: Topic; layer: unknown }, edit: LayerEdit, ctx: ExtensionContext): Promise<string> {
  if (!ctx.hasUI) return NO_SCREEN;
  const { topic, layer } = at;
  const after = "remove" in edit ? undefined : edit.text.trim();
  if (after !== undefined && [...after].length > MAX_LAYER) return layerWords.layerTooLong(MAX_LAYER);
  if (layer === undefined || layer === "person") return changePersonLayer(session, workDir, topic, after, ctx);
  return layer === "team" ? proposeTeamLayer(session, topic, after, ctx) : layerWords.UNKNOWN_LAYER;
}

const confirmed = (change: layerWords.LayerChange, replaces: boolean, ctx: ExtensionContext): Promise<boolean> =>
  ctx.ui.confirm(`${layerWords.changeTitle(change)}?`, layerWords.changeMessage(change, replaces));

async function changePersonLayer(session: WorkSession, workDir: string, topic: Topic, after: string | undefined, ctx: ExtensionContext): Promise<string> {
  const change: layerWords.LayerChange = { topic, before: readPersonLayer(workDir, topic), after };
  if (after === undefined) {
    if (change.before === undefined) return layerWords.nothingToRemove(change);
    if (!(await confirmed(change, false, ctx))) return SAID_NO;
    return removePersonLayer(workDir, topic) ? layerWords.OWN_REMOVED : layerWords.COULDNT_CHANGE_FILE;
  }
  // The question says what the text is added to, and that is the team's choice.
  const team = (await teamLayers(session, [topic]))[topic];
  if (!(await confirmed(change, replacesDefault(team), ctx))) return SAID_NO;
  return writePersonLayer(workDir, topic, after) ? layerWords.OWN_SAVED : layerWords.COULDNT_CHANGE_FILE;
}

/** The change to the team's file, which goes on replacing the default if it did. Undefined when there is nothing to take away. */
function fileChange(change: layerWords.LayerChange, shown: TeamLayer | undefined): TeamChange | undefined {
  const file = { path: `team/instructions/${change.topic}.md`, title: layerWords.changeTitle(change), what: layerWords.changeSummary(change) };
  if (change.after !== undefined) {
    const facts = shown?.replaces === true ? "---\nreplaces_default: true\n---\n" : "";
    return { ...file, text: `${facts}${change.after}\n`, ...(shown !== undefined ? { sha: shown.sha } : {}) };
  }
  return shown === undefined || change.before === undefined ? undefined : { ...file, remove: true, sha: shown.sha };
}

/** Opens a pull request that changes or removes the team's text, only when the file is still the one the person was shown. */
async function proposeTeamLayer(session: WorkSession, topic: Topic, after: string | undefined, ctx: ExtensionContext): Promise<string> {
  const failed = (text: string): string => (after === undefined ? text : stillInChat(text));
  const looked = await onTeamRepo(session, "read the team's instructions", async (src) => ({ repo: src.repo, layer: (await fetchTeamLayers(src, [topic]))[topic] }));
  if (!looked.ok) return failed(looked.text);
  const { repo, layer: shown } = looked.value;
  const change: layerWords.LayerChange = { topic, repo, before: shown === undefined || shown.text.trim() === "" ? undefined : shown.text, after };
  const file = fileChange(change, shown);
  if (file === undefined) return layerWords.nothingToRemove(change);
  if (!(await confirmed(change, shown?.replaces === true, ctx))) return SAID_NO;

  const opened = await onTeamRepo(session, "open the change", async (src) => {
    const fresh = (await fetchTeamLayers(src, [topic]))[topic];
    if (fresh?.sha !== shown?.sha) return { kind: "stale" as const };
    const now = await fetchTeam(src);
    const proposed = await proposeChange(src, now, file, session.now());
    if (!proposed.ok) return { kind: "failed" as const, text: proposed.text };
    const owners = now.file.kind === "ok" ? productOwners(now.file.team).map((member) => member.github) : [];
    return { kind: "opened" as const, proposed, owner: now.productOwner, owners };
  });
  if (!opened.ok) return failed(opened.text);
  const done = opened.value;
  if (done.kind === "stale") return layerWords.changedSinceShown(topic);
  if (done.kind === "failed") return done.text;
  const { proposed } = done;
  if (!done.owner) return teamWords.needsOwner(done.owners, proposed.url);
  const choice = await ctx.ui.select(teamWords.openedTitle(proposed.url), [teamWords.OPTION_MERGE_NOW, teamWords.OPTION_LEAVE_OPEN]);
  if (choice !== teamWords.OPTION_MERGE_NOW) return teamWords.leftOpen(proposed.url);
  const merged = await onTeamRepo(session, "merge the change", (src) => mergeProposed(src, proposed, session.sleep));
  if (!merged.ok) return teamWords.mergeNotDone(merged.text, proposed.url);
  return merged.value.ok ? teamWords.MERGED : teamWords.mergeNotDone(merged.value.text, proposed.url);
}
