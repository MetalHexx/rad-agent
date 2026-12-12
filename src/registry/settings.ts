import { loadSettings, type SettingsSpec } from "../settings/index.js";

/** The built-in extension's name and its folder name under `<state>/builtin/`. */
export const REPO_REGISTRY = "repo-registry";

export type SyncSuccessNotice = "off" | "updated" | "near";

export interface RepoRegistrySettings {
  /** `owner/name` of the registry's GitHub repo; absent means not connected. */
  registry?: string;
  syncSuccessNotice: SyncSuccessNotice;
  domainSiblingLimit: number;
}

// A repo name of `.` or `..` is never a repo: a URL would normalise it into another path.
const REGISTRY_REPO = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
// A GitHub address for a repo: `[https://][www.]github.com/owner/name` or `git@github.com:owner/name`, with an optional `.git` and trailing slash.
const GITHUB_ADDRESS = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i;
const NOTICE_MODES: readonly string[] = ["off", "updated", "near"];
const MAX_SIBLINGS = 100;

/**
 * What a person typed at the registry prompt, as `owner/name`: a GitHub address (the page's, or the clone one, with an
 * optional `.git` or trailing slash) is reduced to its `owner/name` with the case as typed. Anything else, including an
 * address with more path after the repo, is returned unchanged so the setting's own check still refuses it.
 */
export function registryFromAddress(text: string): string {
  const match = GITHUB_ADDRESS.exec(text);
  return match && match[2] !== "." && match[2] !== ".." ? `${match[1]}/${match[2]}` : text;
}

export const repoRegistrySettingsSpec: SettingsSpec = {
  registry: {
    description: "The GitHub repo that publishes your repo registry, written owner/name. Leave it out to stay disconnected.",
    expects: "a GitHub repo written owner/name",
    default: undefined,
    schema: { type: "string", pattern: "^[A-Za-z0-9-]+/(?!\\.{1,2}$)[A-Za-z0-9._-]+$" },
    accepts: (value) => typeof value === "string" && REGISTRY_REPO.test(value),
  },
  syncSuccessNotice: {
    description: "What to show after the registry copy updates: nothing (off), a plain line (updated), or the new repos in your domains (near).",
    expects: "one of off, updated or near",
    default: "near",
    schema: { enum: ["off", "updated", "near"] },
    accepts: (value) => typeof value === "string" && NOTICE_MODES.includes(value),
  },
  domainSiblingLimit: {
    description: "How many sibling repos from the same domain to list when you ask what a repo touches. 0 lists none.",
    expects: "a whole number from 0 to 100",
    default: 20,
    schema: { type: "integer", minimum: 0, maximum: MAX_SIBLINGS },
    accepts: (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SIBLINGS,
  },
};

/** The person's repo registry settings from `dir`, with defaults for anything absent or rejected. Never throws. */
export function loadRepoRegistrySettings(dir: string): { settings: RepoRegistrySettings; problems: string[] } {
  const { values, problems } = loadSettings(dir, repoRegistrySettingsSpec);
  const settings: RepoRegistrySettings = {
    syncSuccessNotice: values.syncSuccessNotice as SyncSuccessNotice,
    domainSiblingLimit: values.domainSiblingLimit as number,
  };
  if (typeof values.registry === "string") settings.registry = values.registry;
  return { settings, problems };
}
