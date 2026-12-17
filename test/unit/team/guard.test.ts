import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GUARD_WORDS, blocksCommand } from "../../../src/team/guard.js";
import { makeGitRepo } from "../../support/registry-fixtures.js";

let root: string;
let team: string;
let feature: string;
let code: string;
let plain: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "team-guard-"));
  team = makeGitRepo(join(root, "team"), { origin: "https://github.com/Acme/team.git", fork: "git@github.com:dana/team-fork.git" });
  feature = makeGitRepo(join(root, "feature"), { origin: "git@github.com:acme/TEAM.git" });
  writeFileSync(join(feature, ".git", "HEAD"), "ref: refs/heads/work/x\n");
  code = makeGitRepo(join(root, "code"), { origin: "https://github.com/Acme/app" });
  plain = join(root, "plain");
  mkdirSync(plain);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const folders = (): Record<string, string> => ({ team, feature, code, plain });
const at = (cwd: string, command: string): boolean => blocksCommand(command, { repo: "Acme/team", mainBranch: "main", cwd });

/** [folder, command]: the folder a command runs in, as a key of `folders()`. */
const BLOCKED: Array<[string, string]> = [
  ["team", "gh pr merge 5"],
  ["team", "gh pr merge 5 --squash --delete-branch"],
  ["team", "gh pr close 5"],
  ["team", "gh pr review 5 --approve"],
  ["team", "gh pr review 5 -a"],
  ["team", 'gh pr review 5 -a -b "looks good"'],
  ["feature", "gh pr merge 5"],
  ["plain", "gh pr merge 5 -R Acme/team"],
  ["plain", "gh pr merge 5 --repo=acme/TEAM"],
  ["code", "gh pr merge 5 -R acme/team"],
  ["plain", "gh pr merge https://github.com/Acme/team/pull/5"],
  ["plain", "GH_REPO=Acme/team gh pr merge 5"],
  ["plain", "REPO=Acme/team; gh pr merge 5 -R $REPO"],
  ["plain", '$env:GH_REPO = "Acme/team"; gh pr merge 5'],
  ["plain", 'cd "{team}" && gh pr merge 5'],
  ["plain", 'git -C "{team}" push origin main'],
  ["plain", "gh api -X PUT repos/Acme/team/pulls/5/merge"],
  ["plain", "gh api repos/Acme/team/pulls/5/merge --method PUT -f merge_method=squash"],
  ["plain", "gh api -X PATCH repos/Acme/team/pulls/5 -f state=closed"],
  ["plain", "gh api -X PATCH /repos/Acme/team/issues/5 -F state=closed"],
  ["plain", "gh api repos/Acme/team/pulls/5/reviews -f event=APPROVE"],
  ["plain", "gh api -X POST repos/Acme/team/merges -f base=main -f head=x"],
  ["plain", "gh api -X PATCH repos/Acme/team/git/refs/heads/main -f sha=abc -F force=true"],
  ["plain", "gh api -X POST repos/Acme/team/git/refs -f ref=refs/heads/main -f sha=abc"],
  ["plain", "gh api -X PUT repos/Acme/team/contents/team/team.yml -f message=x -f content=eA== -f branch=main"],
  ["plain", "gh api -X PUT repos/Acme/team/contents/team/team.yml -f message=x -f content=eA=="],
  ["plain", "gh api -X DELETE repos/Acme/team/contents/team/team.yml -f message=x -f sha=abc"],
  ["team", "gh api -X PUT repos/{owner}/{repo}/pulls/5/merge"],
  ["team", `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`],
  ["team", `gh api graphql -f query='mutation { closePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`],
  ["team", `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }'`],
  ["team", `gh api graphql -f query='mutation { createCommitOnBranch(input: {}) { commit { oid } } }'`],
  ["team", `gh api graphql -f query='mutation { updateRef(input: {}) { clientMutationId } }'`],
  ["team", `gh api graphql -f query='mutation { addPullRequestReview(input: {pullRequestId: "x", event: APPROVE}) { clientMutationId } }'`],
  ["plain", `gh api graphql -f owner=Acme -f name=team -f query='mutation { mergeBranch(input: {}) { clientMutationId } }'`],
  ["plain", 'curl -X PUT https://api.github.com/repos/Acme/team/pulls/5/merge -H "Authorization: Bearer x"'],
  ["plain", `curl -X PUT -d '{"merge_method":"squash"}' https://api.github.com/repos/Acme/team/pulls/5/merge`],
  ["plain", `curl -s -XPUT https://api.github.com/repos/Acme/team/pulls/5/merge`],
  ["plain", `curl -d '{"event":"APPROVE"}' https://api.github.com/repos/Acme/team/pulls/5/reviews`],
  ["plain", `curl --request PATCH --data '{"state":"closed"}' https://api.github.com/repos/Acme/team/pulls/5`],
  ["plain", `curl -X PUT -d '{"message":"m","content":"eA=="}' https://api.github.com/repos/Acme/team/contents/a.md`],
  ["team", `curl -X POST -d '{"query":"mutation { mergePullRequest(input: {}) { clientMutationId } }"}' https://api.github.com/graphql`],
  ["team", `curl -X PUT https://api.github.com/repos/{owner}/{repo}/pulls/5/merge`],
  ["plain", `wget --method=PUT --body-data='{}' https://api.github.com/repos/Acme/team/pulls/5/merge`],
  ["plain", "Invoke-RestMethod -Method Put -Uri https://api.github.com/repos/Acme/team/pulls/5/merge"],
  ["plain", `Invoke-RestMethod -Method Patch -Uri https://api.github.com/repos/Acme/team/pulls/5 -Body '{"state":"closed"}' -Headers @{ Authorization = "Bearer x"; Accept = "a" }`],
  ["plain", `irm https://api.github.com/repos/Acme/team/pulls/5/reviews -Method Post -Body '{"event":"APPROVE"}'`],
  ["team", "git push origin main"],
  ["team", "git push origin HEAD:main"],
  ["team", "git push origin +HEAD:refs/heads/main"],
  ["team", "git push origin :main"],
  ["team", "git push --delete origin main"],
  ["team", "git push --all origin"],
  ["team", "git push --mirror"],
  ["team", "git push"],
  ["team", "git push origin"],
  ["team", "git push -u origin main"],
  ["feature", "git push origin HEAD:main"],
  ["feature", "git push --all"],
  ["plain", "git push git@github.com:acme/team.git main"],
  ["code", "git push https://github.com/Acme/team main"],
  ["team", "git commit -m x && git push origin main"],
  ["team", 'bash -c "gh pr merge 5"'],
  ["team", "sh -c 'gh pr merge 5'"],
  ["team", 'pwsh -Command "gh pr merge 5"'],
  ["team", 'powershell -NoProfile -c "gh pr merge 5"'],
  ["team", 'bash -lc "cd . && gh pr merge 5"'],
  ["team", "bash -c \"bash -c 'gh pr merge 5'\""],
  ["team", "echo 5 | xargs gh pr merge"],
  ["team", "gh pr list --json number -q '.[].number' | xargs -I{} gh pr merge {}"],
  ["team", 'echo "$(gh pr merge 5)"'],
  ["team", "echo `gh pr merge 5`"],
  ["team", "true && gh pr merge 5 || echo no"],
  ["team", "echo hi; gh pr merge 5"],
  ["team", "echo a\ngh pr merge 5"],
  ["team", "(gh pr merge 5)"],
  ["team", "if true; then gh pr merge 5; fi"],
  ["team", "for n in 1 2; do gh pr merge $n; done"],
  ["team", "FOO=1 BAR=2 gh pr merge 5"],
  ["team", "sudo gh pr merge 5"],
  ["team", "gh pr merge 5 > out.txt 2>&1"],
  ["team", 'eval "gh pr merge 5"'],
  ["team", '"C:\\Program Files\\GitHub CLI\\gh.exe" pr merge 5'],
  ["team", "GH.EXE pr merge 5"],
];

const ALLOWED: Array<[string, string]> = [
  ["team", "gh pr view 5"],
  ["team", "gh pr list --state open"],
  ["team", "gh pr diff 5"],
  ["team", 'gh pr review 5 --comment -b "hi"'],
  ["team", 'gh pr review 5 --request-changes -b "no"'],
  ["team", "gh pr create --title x --body y"],
  ["code", "gh pr merge 5"],
  ["code", "gh pr close 5"],
  ["code", "gh pr review 5 --approve"],
  ["team", "gh pr merge 5 -R Acme/app"],
  ["plain", "gh pr merge 5"],
  ["team", "cd \"{code}\" && gh pr merge 5"],
  ["team", 'git -C "{code}" push origin main'],
  ["team", "git push origin work/x"],
  ["team", "git push origin HEAD:work/x"],
  ["team", "git push -u origin work/x"],
  ["feature", "git push origin work/x"],
  ["feature", "git push -u origin HEAD"],
  ["feature", "git push"],
  ["team", "git push fork main"],
  ["team", "git push origin v1.0"],
  ["team", "git push origin refs/tags/v1.0"],
  ["code", "git push origin main"],
  ["code", "git push --all"],
  ["plain", "git push origin main"],
  ["team", "git commit -m 'gh pr merge 5; git push origin main'"],
  ["team", 'git commit -m "Acme/team: gh pr merge 5"'],
  ["team", "git log --grep 'gh pr merge'"],
  ["team", 'echo "gh pr merge 5"'],
  ["team", "grep -r 'gh pr merge' ."],
  ["team", "# gh pr merge 5"],
  ["team", "cat <<'EOF'\ngh pr merge 5\ngit push origin main\nEOF\nls"],
  ["team", "echo hi <<EOF\ngh pr merge 5\nEOF"],
  ["team", "gh api repos/Acme/team/contents/team/team.yml"],
  ["team", "gh api repos/Acme/team/pulls/5/merge"],
  ["team", "gh api repos/Acme/team/pulls --paginate"],
  ["plain", "gh api -X PUT repos/Acme/app/pulls/5/merge"],
  ["plain", "gh api -X PATCH repos/Acme/team/pulls/5 -f title=New"],
  ["plain", "gh api repos/Acme/team/pulls/5/reviews -f event=COMMENT -f body=hi"],
  ["plain", "gh api -X PATCH repos/Acme/team/git/refs/heads/work/x -f sha=abc"],
  ["plain", "gh api -X POST repos/Acme/team/git/refs -f ref=refs/heads/work/x -f sha=abc"],
  ["plain", "gh api -X PUT repos/Acme/team/contents/a.md -f branch=work/x -f message=m -f content=eA=="],
  ["plain", "gh api -X PUT repos/Acme/team/contents/a.md --input body.json"],
  ["team", "gh api graphql -f query='query { viewer { login } }'"],
  ["plain", "curl https://api.github.com/repos/Acme/team/contents/a.md"],
  ["plain", "curl -X PUT https://api.github.com/repos/Acme/app/pulls/5/merge"],
  ["plain", `curl -X PUT -d '{"branch":"work/x","message":"m","content":"eA=="}' https://api.github.com/repos/Acme/team/contents/a.md`],
  ["team", "curl -X PUT https://api.github.com/repos/Acme/app/pulls/5/merge"],
  ["plain", "Invoke-RestMethod -Uri https://api.github.com/repos/Acme/team/pulls/5"],
  ["plain", "wget -qO- https://api.github.com/repos/Acme/team/pulls"],
  ["team", "bash script.sh"],
  ["team", "pwsh -File merge.ps1"],
  ["team", 'bash -c "echo gh pr merge"'],
  ["team", "ls -la && npm test"],
  ["team", ""],
  ["team", "((((  ))))"],
  ["team", 'echo "unclosed'],
  ["team", "echo $("],
  ["team", "echo `"],
];

describe("blocksCommand", () => {
  const run = (cwd: string, command: string): boolean => {
    const dirs = folders();
    return at(dirs[cwd]!, command.replace(/\{(team|code)\}/g, (_, name: string) => dirs[name]!));
  };

  it.each(BLOCKED)("blocks, in %s: %s", (cwd, command) => {
    expect(run(cwd, command)).toBe(true);
  });

  it.each(ALLOWED)("lets through, in %s: %s", (cwd, command) => {
    expect(run(cwd, command)).toBe(false);
  });

  it("follows the folder a command moves to, and a repo the command names", () => {
    expect(at(plain, `cd "${team}" && gh pr merge 5`)).toBe(true);
    expect(at(team, `cd "${code}" && gh pr merge 5`)).toBe(false);
    expect(at(team, `cd "${code}" && cd "${team}" && gh pr merge 5`)).toBe(true);
    expect(at(team, "gh pr merge 5 -R other/thing")).toBe(false);
    expect(at(code, "gh pr merge 5 -R ACME/TEAM")).toBe(true);
  });

  it("matches the repo by whole name, ignoring case, not by a longer one", () => {
    expect(at(plain, "gh pr merge 5 -R acme/team")).toBe(true);
    expect(at(plain, "gh pr merge 5 -R Acme/team-tools")).toBe(false);
    expect(at(plain, "gh pr merge 5 -R Acme/teams")).toBe(false);
    expect(at(plain, "gh pr merge 5 -R Acme/team.git")).toBe(true);
  });

  it("uses the main branch's own name", () => {
    const scope = { repo: "Acme/team", mainBranch: "trunk", cwd: team };
    expect(blocksCommand("git push origin trunk", scope)).toBe(true);
    expect(blocksCommand("git push origin main", scope)).toBe(false);
    expect(blocksCommand("gh api -X PATCH repos/Acme/team/git/refs/heads/trunk -f sha=a", scope)).toBe(true);
  });

  it("never throws, whatever it is given, and lets through what it cannot read", () => {
    const scope = { repo: "Acme/team", mainBranch: "main", cwd: join(root, "missing") };
    for (const command of ["\u0000", "$(", "`".repeat(5), "'", `bash -c "${"bash -c ".repeat(20)}x"`, "gh api graphql --input -", "x".repeat(100_000)]) {
      expect(() => blocksCommand(command, scope)).not.toThrow();
    }
    expect(blocksCommand("gh api graphql --input -", scope)).toBe(false);
  });

  it("says who decides, in words with nothing to run", () => {
    expect(GUARD_WORDS).toBe("A person decides this, in /work or /team. Nothing was run.");
  });
});
