import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { DomainDraft, RepoDraft, RepoEdit, RepoFields } from "../../registry/checks.js";

export type WriteUI = Pick<ExtensionUIContext, "confirm" | "select" | "input">;

/** A shared change the flow has already resolved and checked against the merged index. */
export type SharedRequest =
  | { kind: "add-repo"; draft: RepoDraft; consented: true } // consent came from the add select's "Share it"
  | { kind: "add-domain"; draft: DomainDraft; consented: true } // consent came from the add_domain select's "Share it"
  | { kind: "share"; repo?: string; domain?: string } // a personal entry, not pending
  | { kind: "edit-repo"; name: string; fields: RepoEdit; before: RepoDraft }
  | { kind: "move-repo"; name: string; to: string; repo: RepoFields } // the entry's current fields, from the merged index
  | { kind: "remove-repo"; name: string }
  | { kind: "edit-domain"; name: string; description: string };

/**
 * What changes to the shared registry go through. Every method runs inside the flow's write lock and never takes it.
 * Each returns the text the agent is told.
 */
export interface SharedPort {
  propose(req: SharedRequest, ui: WriteUI): Promise<string>;
  /** `confirmed` (skips the first yes) and `forPerson` (words the answer for the person, not the agent) only from /repo-registry, never from the agent. */
  check(pr: number, ui: WriteUI, o?: { confirmed?: boolean; forPerson?: boolean }): Promise<string>;
  merge(pr: number, ui: WriteUI): Promise<string>;
}
