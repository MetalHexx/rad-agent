import { isAbsolute, join, resolve } from "node:path";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { cloneRepo, defaultCloneParent, verifyBindingPath, writeBinding } from "../../registry/bind.js";
import { readBindings } from "../../registry/bindings.js";
import { findGitLocation } from "../../registry/location.js";
import type { RepoEntry } from "../../registry/model.js";
import type { RunCommand } from "../../registry/run.js";
import { quoteRegistryText, safeDisplayPath, sanitizeRegistryText } from "../../registry/text.js";
import type { RegistryIndex } from "../../registry/tree.js";
import type { RegistrySession } from "./session.js";

export type BindRequest = { repo: string; path?: string; clone?: boolean };
export type BindResult = { ok: true; text: string } | { ok: false; text: string };

export type BindUI = Pick<ExtensionUIContext, "confirm" | "select" | "input">;

interface BindEnv {
  env: NodeJS.ProcessEnv;
  cwd: string;
  now: Date;
  run?: RunCommand;
}

const MAX_NAME = 200;
const UNSAFE = "That path has characters that can't be shown safely; nothing was done.";
const DECLINED = "The person declined; nothing was bound.";
const CLONE_ELSEWHERE = "Clone somewhere else";
const CANCEL = "Cancel";

const no = (text: string): BindResult => ({ ok: false, text });
const absolute = (path: string, cwd: string): string => (isAbsolute(path) ? path : resolve(cwd, path));

/**
 * Records where a registry repo lives on this machine, or clones it first, and only after the person says yes in a
 * dialog. Folder paths come from the model or from a folder's own files, so none is shown without passing
 * `safeDisplayPath`; the dialogs are the security gate and nothing in them may be spoofable. Never throws.
 */
export async function runBindFlow(session: RegistrySession, req: BindRequest, ui: BindUI, o: BindEnv): Promise<BindResult> {
  try {
    const { index } = session;
    if (!index) return no(`The repo registry isn't available (${session.unavailable ?? "no copy yet"}); nothing was done.`);
    const entry = index.repo(req.repo);
    if (!entry) return no(`The registry has no repo named ${quoteRegistryText(req.repo, MAX_NAME)}. Use repo_registry_search to find the right name.`);

    const given = req.path !== undefined && req.path.trim() !== "" ? req.path : undefined;
    if (given !== undefined && safeDisplayPath(given) === undefined) return no(UNSAFE);

    if (req.clone === true) return await cloneAndBind(session, index, entry, given, ui, o);
    if (given === undefined) return no("Pass path for a folder that already holds the repo, or clone: true to clone it.");
    return await bindFolder(session, index, entry, given, ui, o);
  } catch {
    return no("Binding could not be completed; nothing was bound.");
  }
}

async function bindFolder(session: RegistrySession, index: RegistryIndex, entry: RepoEntry, given: string, ui: BindUI, o: BindEnv): Promise<BindResult> {
  const verified = verifyBindingPath(index, entry.name, absolute(given, o.cwd));
  if (!verified.ok) return no(refusal(verified));
  const root = safeDisplayPath(verified.root);
  if (root === undefined) return no("That folder's path can't be shown safely; nothing was done.");

  const name = sanitizeRegistryText(entry.name, MAX_NAME);
  if ((await ui.confirm(`Bind ${name}?`, `Record ${root} as where ${name} lives on this machine.`)) !== true) return no(DECLINED);
  return record(session, entry.name, verified.root, o.now, `Bound ${name} to "${root}".`);
}

async function cloneAndBind(
  session: RegistrySession,
  index: RegistryIndex,
  entry: RepoEntry,
  given: string | undefined,
  ui: BindUI,
  o: BindEnv,
): Promise<BindResult> {
  const name = sanitizeRegistryText(entry.name, MAX_NAME);
  const proposed = given !== undefined ? absolute(given, o.cwd) : join(defaultCloneParent(session.bindings, findGitLocation(o.cwd), o.cwd), entry.name);
  const shownProposal = safeDisplayPath(proposed);
  const useProposed = shownProposal === undefined ? undefined : `Clone to ${shownProposal}`;

  const choice =
    useProposed === undefined
      ? await ui.select(`Clone ${name}? The usual folder can't be shown safely.`, [CLONE_ELSEWHERE, CANCEL])
      : await ui.select(`Clone ${name} to ${shownProposal}?`, [useProposed, CLONE_ELSEWHERE, CANCEL]);

  let target: string;
  if (useProposed !== undefined && choice === useProposed) {
    target = proposed;
  } else if (choice === CLONE_ELSEWHERE) {
    const typed = await ui.input(`Folder to clone ${name} into`, shownProposal);
    if (typed === undefined || typed.trim() === "") return no(DECLINED);
    if (safeDisplayPath(typed) === undefined) return no(UNSAFE);
    target = absolute(typed, o.cwd);
  } else {
    return no(DECLINED);
  }
  const shownTarget = safeDisplayPath(target);
  if (shownTarget === undefined) return no(UNSAFE);

  const cloned = await cloneRepo({ remote: entry.remote, target, env: o.env, ...(o.run ? { run: o.run } : {}) });
  if (!cloned.ok) return no(`Couldn't clone ${name} to "${shownTarget}": ${cloned.problem}.`);

  const verified = verifyBindingPath(index, entry.name, target);
  if (!verified.ok) return no(`Cloned ${name} to "${shownTarget}", but it can't be bound (${verified.problem}); nothing was bound.`);
  const root = safeDisplayPath(verified.root);
  if (root === undefined) return no("The cloned folder's path can't be shown safely; nothing was bound.");
  return record(session, entry.name, verified.root, o.now, `Cloned ${name} to "${root}" and bound it.`);
}

function refusal(verified: { problem: string; mainCheckout?: string }): string {
  if (verified.mainCheckout === undefined) return `Can't bind that folder: ${verified.problem}.`;
  const shown = safeDisplayPath(verified.mainCheckout);
  const offer = shown ? `Bind the main checkout instead: "${shown}"` : "Bind its main checkout instead; its path can't be shown safely.";
  return `That folder is a worktree, and worktrees are never bound. ${offer}`;
}

/** Writes the binding and refreshes the session's view of the bindings file. Returns a problem, or `undefined`. */
export function recordBinding(session: RegistrySession, repo: string, root: string, now: Date): string | undefined {
  const problem = writeBinding(session.files.local, repo, root, now);
  if (problem !== undefined) return problem;
  const read = readBindings(session.files.local);
  if (read.ok) session.bindings = read.file;
  return undefined;
}

function record(session: RegistrySession, repo: string, root: string, now: Date, said: string): BindResult {
  if (recordBinding(session, repo, root, now) !== undefined) return no("The binding could not be saved; nothing was bound.");
  return { ok: true, text: said };
}
