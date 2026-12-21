# src/github

Everything that talks to GitHub or runs a process for it, free of pi: the REST and GraphQL client, the sign-in a person already has, the calls built on them, and the text and address cleaners they share. The repo registry (`src/registry`) is one user; others may follow.

## Owns

- `client.ts`: `GitHubSource`, `FetchLike`, `GitHubError` (`GitHubErrorKind`) and `fetchErrorWords`, the one set of fixed failure words; `request`, `get`, `authed`, `bestEffort` (a step that must not undo what came before it), the 10 MB bounded reader, the JSON helpers and `messageOf`; `repoApi`, `encodeSegments`.
- `repos.ts`: the repo and the people: `fetchRepoAccess`, `fetchLogin`, `fetchUser`, `fetchReach`, `fetchOrgs`, `fetchTeamMembership`, `createRepo`.
- `files.ts`: `readFile`, `putFile`, `deleteFile`, `createBranch`, `commitFiles`, `listTree`.
- `pulls.ts`: `openPull`, `fetchPull`, `fetchPullFiles`, `updatePull`, `requestReviews`, `submitReview`, `commentOnPull`, `mergePull`, `deleteBranch`, `dropBranch` (the same, for a branch that may stay if it must).
- `graphql.ts`: `graphql`, one operation, answered with its `data`.
- `credentials.ts`: `borrowGitHubToken`.
- `run.ts`: `RunCommand`, the only way this project spawns a process, `neutralCwd`, `gitEnv` and `promptlessGitEnv`.
- `browser.ts`: `openInBrowser`, for our own `https://github.com/` addresses only.
- `text.ts`: `sanitizeText`, `clean` (a name or another short value), `quoteText`, `withoutInvisible`, `safeDisplayPath`: how untrusted text and paths are shown, and the one place that says what is invisible. That takes the joiners of some scripts and of some emoji too, on purpose: a whole message fits in such characters. `address.ts`: `repoFromAddress`, `isRepoName`, `isLogin` (the one check of what a GitHub login may be), `sameLogin` (the one way to compare two).

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder). Import nothing from `src/registry` or any other feature: dependencies point into this folder.
- Network: only this folder talks to GitHub, through an injectable `fetch`. Calls and fetchers never throw anything but `GitHubError`, and its `message` is for logs and tests; a person or the agent sees `fetchErrorWords`, which read on after a colon at the end of a sentence: one of them is two sentences, so never in brackets.
- Credentials: `Authorization` goes only when `apiBase` is `GITHUB_API`, so the `<PREFIX>_GITHUB_API_URL` test seam never sees a token. A read through `get` retries a 401 once anonymously (a stale token must not break a public repo). Every other call goes through `authed`: it throws `access` without a token, sends it only to `GITHUB_API` and never retries anonymously. A token is never logged, written, or put in a notice, answer or error message. `borrowGitHubToken` caches nothing.
- `request` returns a status in `passStatuses` as a value before it maps 401, 403 and 404 to errors. Pass only the statuses the caller reads: a refusal that is part of the answer (a taken name, a moved branch) is a value, the rest throws.
- A call that cannot tell "someone else got there first" from "GitHub refused" by the message reads the state again (`putFile`, `deleteFile`, `commitFiles`): a different blob or head is `changed`, the same is `refused`. A file `deleteFile` finds gone is `changed` too.
- `graphql` answers 200 on failure. With `data.repository` present it uses the data and ignores `errors`, since a reviewer you cannot see gives a partial answer; otherwise `errors[0].type` maps to `not-found`, `access` or `bad-response`.
- Processes: every `git`/`gh` call goes through `RunCommand` with `cwd: neutralCwd()`, never a repo folder (a repo-local `credential.helper` is a shell command). No shell, and `git credential fill` gets `GIT_ASKPASS=""` and `GIT_TERMINAL_PROMPT=0`. On POSIX the child has no controlling terminal; pi's TUI owns the terminal.
- `openInBrowser` opens only `https://github.com/` addresses (no other host, port, user or whitespace), without a shell: `rundll32 url.dll,FileProtocolHandler` on Windows, `open` on macOS, `xdg-open` elsewhere.
- Response text (refusal messages, names from GitHub) goes through `sanitizeText` before it is shown. A path or branch put in a URL goes through `encodeSegments`, which refuses an empty, `.` or `..` segment because a URL would normalise it into another path.
- `fetchPullFiles` throws `too-large` rather than return a partial list, so a check never passes on files it did not see. `readFile` throws it for a file over 1 MB.

## Pitfalls

- An empty repo answers 409 to the `git/*` calls. `putFile` with no branch seeds it; `commitFiles` returns `refused` and `createBranch` throws.
- GraphQL's 200 does not mean success; read the body.
- `GitHubError` was `RegistryFetchError`; the kinds and words are unchanged.

## Tests

- `test/unit/github/*.test.ts` and the helpers in `test/support/github-fetch.ts` (`recorder`, `json`, `text`, `real`, `kindOf`). Inject `fetch` and `RunCommand`: no test touches the network or runs real `gh`/`git` credential commands (`run.test.ts` spawns `process.execPath`).
- `client.test.ts` holds the token rule for every call that needs a sign-in; a new call goes in its table.
