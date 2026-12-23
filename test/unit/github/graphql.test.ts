import { describe, expect, it } from "vitest";
import { GITHUB_API } from "../../../src/github/client.js";
import { graphql } from "../../../src/github/graphql.js";
import { bodyOf, json, kindOf, real, recorder } from "../../support/github-fetch.js";

const q = { name: "Who", query: "query Who($n: String!) { viewer { login } }", variables: { n: "x" } };

describe("graphql", () => {
  it("posts the operation and returns its data", async () => {
    const { fetch, calls } = recorder(() => json({ data: { repository: { id: 1 } } }));
    expect(await graphql(real(fetch), q)).toEqual({ repository: { id: 1 } });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(`${GITHUB_API}/graphql`);
    expect(bodyOf(calls[0]!)).toEqual({ operationName: "Who", query: q.query, variables: { n: "x" } });
  });

  it("uses a partial answer: data.repository wins over errors", async () => {
    const reply = { data: { repository: { id: 1 } }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a User" }] };
    expect(await graphql(real(recorder(() => json(reply)).fetch), q)).toEqual({ repository: { id: 1 } });
  });

  it.each([
    ["NOT_FOUND", "not-found"],
    ["FORBIDDEN", "access"],
    ["INSUFFICIENT_SCOPES", "access"],
    ["RATE_LIMITED", "bad-response"],
    [undefined, "bad-response"],
  ])("maps the error type %s to %s when there is no repository", async (type, kind) => {
    for (const data of [null, { repository: null }]) {
      const reply = { data, errors: [{ ...(type ? { type } : {}), message: "m" }] };
      expect(await kindOf(graphql(real(recorder(() => json(reply)).fetch), q))).toBe(kind);
    }
  });

  it("returns data that carries no repository when nothing went wrong, and rejects an empty answer", async () => {
    expect(await graphql(real(recorder(() => json({ data: { viewer: { login: "ann" } } })).fetch), q)).toEqual({ viewer: { login: "ann" } });
    expect(await kindOf(graphql(real(recorder(() => json({})).fetch), q))).toBe("bad-response");
    expect(await kindOf(graphql(real(recorder(() => json([])).fetch), q))).toBe("bad-response");
  });
});
