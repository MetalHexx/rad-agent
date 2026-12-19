import { GitHubError, authed, badResponse, isRecord, parseJson, type GitHubSource } from "./client.js";

/**
 * Runs a GraphQL query and returns its `data`. GitHub answers 200 even when a query fails, so the body decides: with
 * `data.repository` present the data is used and `errors` ignored (a reviewer you cannot see gives a partial answer);
 * otherwise the first error's type becomes `not-found`, `access` or `bad-response`.
 */
export async function graphql(src: GitHubSource, q: { name: string; query: string; variables: Record<string, unknown> }): Promise<Record<string, unknown>> {
  const reply = await authed(src, {
    method: "POST",
    path: "/graphql",
    body: { operationName: q.name, query: q.query, variables: q.variables },
  });
  const body = parseJson(reply.text, "the answer");
  if (!isRecord(body)) throw badResponse("the answer");
  const data = isRecord(body.data) ? body.data : undefined;
  if (data && data.repository !== null && data.repository !== undefined) return data;

  const first: unknown = Array.isArray(body.errors) ? body.errors[0] : undefined;
  if (first === undefined) {
    if (data) return data;
    throw badResponse("the answer");
  }
  const type = isRecord(first) ? first.type : undefined;
  if (type === "NOT_FOUND") throw new GitHubError("not-found", "GitHub answered NOT_FOUND");
  if (type === "FORBIDDEN" || type === "INSUFFICIENT_SCOPES") throw new GitHubError("access", `GitHub answered ${type}`);
  throw new GitHubError("bad-response", "GitHub answered with an error");
}
