#!/usr/bin/env node
/**
 * PreToolUse hook：擋下 Harness 禁止的 Bash 指令，以 exit 2 把原因回報給 Claude。
 * 只認常見寫法，用來防止誤用，不是資安邊界；main 仍要靠 GitHub 的 branch protection。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROTECTED = new Set(["main", "master"]);
const SHELLS = new Set(["sh", "bash", "zsh"]);
const WRAPPERS = new Set(["sudo", "env", "command", "time", "nohup", "exec"]);
const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{"]);
/** 後面會接一個值的選項，比對參數時要一起跳過 */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const PUSH_VALUE_OPTIONS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

/** 去掉關鍵字、環境變數與 sudo 這類包裝，留下真正執行的程式與參數 */
function unwrap(command) {
  const words = [...command];
  while (words.length > 0) {
    if (KEYWORDS.has(words[0]) || /^\w+=/.test(words[0])) words.shift();
    else if (WRAPPERS.has(words[0])) {
      words.shift();
      while (words[0]?.startsWith("-")) words.shift();
    } else break;
  }
  return words;
}

const isShell = (command) => SHELLS.has(path.basename(unwrap(command ?? [])[0] ?? ""));

/** heredoc 的內文是資料不是指令；交給 shell 執行的除外 */
function stripHeredocs(command) {
  return command.replace(
    /^(.*)(?<!<)<<(?!<)-?\s*(["']?)(\w+)\2([^\n]*)\n([\s\S]*?)\n?[ \t]*\b\3(?=\n|$)/gm,
    (whole, before, _quote, _tag, after) => {
      const runsBody = isShell(tokenize(before).at(-1)) || tokenize(`x ${after}`).slice(1).some(isShell);
      return runsBody ? whole : `${before} ${after}`;
    },
  );
}

/** 切成一段段指令，每段是參數陣列；子 shell 的括號自成一段，重導向與註解會略過 */
function tokenize(text) {
  const commands = [];
  let words = [];
  let word = null;
  let quote = null;
  let skipTarget = false;
  const endWord = () => {
    if (word === null) return;
    if (skipTarget) skipTarget = false;
    else words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    skipTarget = false;
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && i + 1 < text.length) word += text[(i += 1)];
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (char === "\\" && i + 1 < text.length) {
      i += 1;
      if (text[i] !== "\n") word = (word ?? "") + text[i];
    } else if (char === "#" && word === null) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else if (char === "<" || char === ">" || (char === "&" && text[i + 1] === ">")) {
      // 2>&1 的 2 是檔案描述子，不是參數
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      while (/[<>&|]/.test(text[i + 1] ?? "")) i += 1;
      skipTarget = true;
    } else if (char === "(" || char === ")") {
      endCommand();
      commands.push([char]);
    } else if (/[;&|\n`]/.test(char)) endCommand();
    else if (/\s/.test(char)) endWord();
    else word = (word ?? "") + char;
  }
  endCommand();
  return commands;
}

/** 執行失敗（例如目錄不存在）時回傳 null */
function defaultGit(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** 不該進版控的檔案：.env（範例檔除外）與會議資料 */
function isPrivateFile(file) {
  const name = path.basename(file);
  return (/^\.env(\..+)?$/.test(name) && name !== ".env.example") || /^(\.\/)?data(\/|$)/.test(file);
}

function checkPush(args, currentBranch) {
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (PUSH_VALUE_OPTIONS.has(arg)) i += 1;
    else if (/^--(force|force-with-lease|force-if-includes|mirror)(=|$)/.test(arg) || /^-[a-zA-Z]*f/.test(arg)) return "禁止 force push";
    else if (arg === "--all" || arg === "--branches") return "禁止一次推送所有分支，會包含 main";
    else if (!arg.startsWith("-")) positionals.push(arg);
  }
  const refspecs = positionals.slice(1);
  if (refspecs.some((ref) => ref.startsWith("+"))) return "禁止 force push";
  const targets = refspecs.length === 0 ? [currentBranch()] : refspecs.map((ref) => ref.split(":").at(-1));
  const names = targets.map((ref) => (ref === "HEAD" ? currentBranch() : ref.replace(/^refs\/heads\//, "")));
  return names.some((name) => PROTECTED.has(name)) ? "禁止直接推送 main，請推任務分支再開 PR" : null;
}

/** switch、checkout 會切到的分支；不是切換到已知分支（例如還原檔案）時回傳 null */
function switchTarget(args, branchExists) {
  const index = args.findIndex((arg) => /^(-[bBcC]|--create|--force-create|--orphan)$/.test(arg));
  if (index >= 0) return args[index + 1] ?? null;
  const positionals = args.filter((arg) => !arg.startsWith("-"));
  if (args.includes("--") || positionals.length !== 1) return null;
  return PROTECTED.has(positionals[0]) || branchExists(positionals[0]) ? positionals[0] : null;
}

/** 回傳擋下的原因；可以執行時回傳 null */
export function findViolation(command, cwd, git = defaultGit) {
  let dir = cwd;
  const outerDirs = [];
  // hook 執行時指令還沒跑，所以要記下前面幾段切到的分支
  const switchedBranches = new Map();
  for (const words of tokenize(stripHeredocs(command))) {
    const [program, ...rest] = unwrap(words);
    const name = path.basename(program ?? "");

    // 子 shell 裡的 cd 不影響外面
    if (name === "(") outerDirs.push(dir);
    if (name === ")") dir = outerDirs.pop() ?? dir;

    if (name === "cd") dir = path.resolve(dir, rest[0] ?? ".");
    if (name === "ollama" && ["pull", "run"].includes(rest[0])) return "ollama pull 與 run 會下載模型，請先問使用者";
    if (SHELLS.has(name)) {
      const index = rest.findIndex((arg) => /^-[a-z]*c$/.test(arg));
      const nested = index >= 0 && rest[index + 1] ? findViolation(rest[index + 1], dir, git) : null;
      if (nested) return nested;
    }
    if (name !== "git") continue;

    let gitDir = dir;
    while (rest[0]?.startsWith("-")) {
      const option = rest.shift();
      const value = GIT_VALUE_OPTIONS.has(option) ? rest.shift() : undefined;
      if (option === "-C" && value) gitDir = path.resolve(gitDir, value);
    }
    const [subcommand, ...args] = rest;
    // 路徑含變數或不存在時無法判斷，改查原本的目錄，寧可誤擋
    const query = (gitArgs) => git(gitDir, gitArgs) ?? git(cwd, gitArgs) ?? "";
    const currentBranch = () => switchedBranches.get(gitDir) ?? query(["branch", "--show-current"]);
    if (subcommand === "switch" || subcommand === "checkout") {
      const target = switchTarget(args, (name) => git(gitDir, ["show-ref", "--verify", `refs/heads/${name}`]) !== null);
      if (target) switchedBranches.set(gitDir, target);
    }
    if (subcommand === "push") {
      const reason = checkPush(args, currentBranch);
      if (reason) return reason;
    }
    if (subcommand === "add" && args.some(isPrivateFile)) return "禁止把 .env 或 data/ 加入版控";
    if (subcommand === "commit") {
      if (PROTECTED.has(currentBranch())) return "禁止直接在 main 上 commit，請先建立任務分支；在 worktree 請用絕對路徑，不要用變數";
      const staged = query(["diff", "--cached", "--name-only"]).split("\n");
      if (staged.some(isPrivateFile)) return "暫存區有 .env 或 data/，請先移除";
    }
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
  const reason = findViolation(String(payload.tool_input?.command ?? ""), payload.cwd ?? process.cwd());
  if (reason) {
    process.stderr.write(`[harness] ${reason}\n`);
    process.exit(2);
  }
}
