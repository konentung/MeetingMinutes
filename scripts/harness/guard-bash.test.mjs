/** 指令防護測試：該擋的要擋，日常指令不能誤擋 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findViolation } from "../../.claude/hooks/guard-bash.mjs";

/** 假的 git：/repo 在 main，其他目錄在任務分支；含變數的路徑查不到；本機只有 main 與 feat/x */
function fakeGit(staged = "") {
  return (cwd, args) => {
    if (cwd.includes("$")) return null;
    if (args[0] === "branch") return cwd === "/repo" ? "main" : "feat/x";
    if (args[0] === "show-ref") return ["refs/heads/main", "refs/heads/feat/x"].includes(args[2]) ? "sha" : null;
    return staged;
  };
}
const check = (command, cwd = "/work", staged = "") => findViolation(command, cwd, fakeGit(staged));

const BLOCKED = [
  ["git push --force"],
  ["git push -uf origin feat/x"],
  ["git push --force-with-lease=feat/x origin feat/x"],
  ["git push origin +feat/x"],
  ["git push origin main"],
  ["git push origin HEAD:refs/heads/main"],
  ["git push origin --delete main"],
  ["git push --all origin"],
  ["git push", "/repo"],
  ["git push -u origin HEAD", "/repo"],
  ["cd /repo && git push"],
  ["git -C /repo commit -m 'feat: x'"],
  ["pnpm verify; git commit -m x", "/repo"],
  ["git add -f .env"],
  ["git add data/meetings/a.json"],
  ["ollama pull qwen3.5"],
  ["bash -c 'git push -f'"],
  ["FOO=1 sudo git push -f"],
  ["bash <<'X'\ngit push -f\nX"],
  ["cat <<X | bash\ngit push -f\nX"],
  ["git push -u origin 2>&1 | tail -5", "/repo"],
  ["git push origin > push.log", "/repo"],
  ["git push &> push.log", "/repo"],
  ["# it's ready\ngit push --force"],
  ["git push # publish", "/repo"],
  ["(cd /work && ls); git commit -m x", "/repo"],
  ['cd "$WT" && git commit -m x', "/repo"],
  ["if true; then git push -f; fi"],
  ["for r in a b; do git push $r main; done"],
  ["sudo -E git push -f"],
  ["ollama run qwen3.5"],
  ["git switch main && git commit -m x"],
  ["git checkout main && git merge feat/x && git push"],
  ["git checkout README.md && git commit -m x", "/repo"],
  ["git checkout feat/x -- a.ts && git commit -m x", "/repo"],
];
const ALLOWED = [
  ["git push -u origin feat/x"],
  ["git push"],
  ["git -C /work push -u origin HEAD", "/repo"],
  ["git commit -m 'docs: 說明 git push --force 與 ollama pull'"],
  ["git add .env.example apps/web"],
  ["git pull --ff-only origin main", "/repo"],
  ["git fetch origin main", "/repo"],
  ["ollama list"],
  ["cat > a.md <<'X'\ngit push --force\nX"],
  ["cat > run.sh <<'X'\ngit push --force\nX"],
  ["git push origin feat/x # not main"],
  ["git push -u origin feat/x 2>&1 | tail -5", "/repo"],
  ["(cd /work && git commit -m x)", "/repo"],
  ["git commit -m 'fix: issue #3'"],
  ["git checkout -b chore/x && git commit -m x", "/repo"],
  ["git switch -c chore/x origin/main && git commit -m x && git push -u origin HEAD", "/repo"],
  ["git switch feat/x && git commit -m x", "/repo"],
  ["git checkout main -- a.ts && git commit -m x"],
];

for (const [command, cwd] of BLOCKED) {
  test(`擋下：${JSON.stringify(command)}`, () => assert.notEqual(check(command, cwd), null));
}
for (const [command, cwd] of ALLOWED) {
  test(`放行：${JSON.stringify(command)}`, () => assert.equal(check(command, cwd), null));
}
test("暫存區有 .env 時不能 commit", () => {
  assert.match(check("git commit -m x", "/work", "a.ts\n.env"), /暫存區/);
  assert.equal(check("git commit -m x", "/work", "a.ts\n.env.example"), null);
});
