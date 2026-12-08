import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { browseAnswer, impactAnswer, notAvailableAnswer, searchAnswer, showAnswer, type AnswerContext } from "../../registry/answers.js";
import { HABITS } from "../../registry/awareness.js";
import { copyDateOf, type RegistrySession } from "./session.js";

type Answer = (ctx: AnswerContext, params: Record<string, unknown>) => string | undefined;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/** The answer context for the session's current copy, or `undefined` while there is none. */
export function answerContext(session: RegistrySession): AnswerContext | undefined {
  if (!session.index) return undefined;
  return {
    index: session.index,
    bindings: session.bindings,
    freshness: session.freshness ?? { kind: "current", copyDate: copyDateOf(session.index) },
  };
}

function tool(
  session: RegistrySession,
  def: {
    name: string;
    label: string;
    description: string;
    snippet: string;
    habits: number[];
    parameters: Record<string, unknown>;
    answer: Answer;
  },
): ToolDefinition {
  return {
    name: def.name,
    label: def.label,
    description: def.description,
    promptSnippet: def.snippet,
    promptGuidelines: def.habits.map((i) => HABITS[i]!),
    parameters: def.parameters,
    annotations: { readOnlyHint: true },
    async execute(_id, params: unknown) {
      const ctx = answerContext(session);
      const reply = (answer: string) => ({ content: [{ type: "text" as const, text: answer }], details: undefined });
      if (!ctx) return reply(notAvailableAnswer(session.unavailable ?? "no copy yet"));
      try {
        return reply(def.answer(ctx, isRecord(params) ? params : {}) ?? `Usage: ${def.name} needs ${usageOf(def.parameters)}.`);
      } catch {
        return reply("The repo registry could not answer that.");
      }
    },
  };
}

function usageOf(parameters: Record<string, unknown>): string {
  const required = parameters["required"];
  return Array.isArray(required) ? required.map((name) => `a non-blank "${String(name)}"`).join(" and ") : "valid parameters";
}

/** The four read-only query tools. Their text is fixed: nothing in it comes from the registry. */
export function createQueryTools(session: RegistrySession): ToolDefinition[] {
  return [
    tool(session, {
      name: "repo_registry_browse",
      label: "Repo registry: browse",
      description:
        "Use when you need to know what's out there or what a domain holds. With no domain it lists the umbrellas and their domains; with a domain it lists that domain's repos, a page at a time.",
      snippet: "Browse the repo registry: umbrellas, domains and the repos in a domain.",
      habits: [0, 2],
      parameters: {
        type: "object",
        properties: {
          domain: { type: "string", description: "A domain or umbrella name to look inside. Leave it out to list the umbrellas." },
          page: { type: "integer", minimum: 1, description: "The page of results, starting at 1." },
        },
        additionalProperties: false,
      },
      answer: (ctx, params) => {
        const domain = text(params["domain"]);
        const page = typeof params["page"] === "number" && Number.isInteger(params["page"]) && params["page"] >= 1 ? params["page"] : undefined;
        return browseAnswer(ctx, { ...(domain ? { domain } : {}), ...(page ? { page } : {}) });
      },
    }),
    tool(session, {
      name: "repo_registry_show",
      label: "Repo registry: show",
      description:
        "Use when you need to read or work in another repo. It returns what the registry says about that repo: its description, owning domain, what it uses, and whether it is on this machine and where.",
      snippet: "Show one repo from the registry and where it lives on this machine.",
      habits: [3, 4],
      parameters: {
        type: "object",
        properties: { repo: { type: "string", description: "The repo's registry name." } },
        required: ["repo"],
        additionalProperties: false,
      },
      answer: (ctx, params) => {
        const repo = text(params["repo"]);
        return repo ? showAnswer(ctx, { repo }) : undefined;
      },
    }),
    tool(session, {
      name: "repo_registry_impact",
      label: "Repo registry: impact",
      description:
        "Use before changing anything other repos may rely on (an API, a schema, a shared package, a contract). It returns the groups that declare they use the repo, the rest of its domain, and other domains under the same umbrella.",
      snippet: "Find which other repos and domains a change to a repo may affect.",
      habits: [1],
      parameters: {
        type: "object",
        properties: { repo: { type: "string", description: "The registry name of the repo you plan to change." } },
        required: ["repo"],
        additionalProperties: false,
      },
      answer: (ctx, params) => {
        const repo = text(params["repo"]);
        return repo ? impactAnswer(ctx, { repo }) : undefined;
      },
    }),
    tool(session, {
      name: "repo_registry_search",
      label: "Repo registry: search",
      description:
        "Use when someone names a repo or product you don't recognize. It returns the best matching repos and groups, with a line on each, and says what to ask next.",
      snippet: "Search the repo registry by part of a repo, group or product name.",
      habits: [0],
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Part of a name, or a few words from the description." } },
        required: ["query"],
        additionalProperties: false,
      },
      answer: (ctx, params) => {
        const query = text(params["query"]);
        return query ? searchAnswer(ctx, { query }) : undefined;
      },
    }),
  ];
}
