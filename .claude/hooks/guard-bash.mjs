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
/** 後面會接一個值的選項，比對參數時要一起跳過 */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const PUSH_VALUE_OPTIONS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

/** heredoc 的內文是資料不是指令；直接餵給 shell 的除外 */
function stripHeredocs(command) {
  return command.replace(
    /^(.*)<<-?\s*(["']?)(\w+)\2([^\n]*)\n([\s\S]*?)\n\s*\3(?=\n|$)/gm,
    (whole, before, _quote, _tag, after) => (/\b(ba|z)?sh\b/.test(before) ? whole : `${before} ${after}`),
  );
}

/** 切成一段段指令，每段是參數陣列；引號內的分隔符號不切 */
export function splitCommands(command) {
  const commands = [];
  let words = [];
  let word = null;
  let quote = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  const text = stripHeredocs(command);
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
    } else if (/[;&|\n(){}`]/.test(char)) endCommand();
    else if (/\s/.test(char)) endWord();
    else word = (word ?? "") + char;
  }
  endCommand();
  return commands;
}

function defaultGit(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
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

/** 回傳擋下的原因；可以執行時回傳 null */
export function findViolation(command, cwd, git = defaultGit) {
  let dir = cwd;
  for (const original of splitCommands(command)) {
    const words = [...original];
    while (words.length > 0 && (WRAPPERS.has(words[0]) || /^\w+=/.test(words[0]))) words.shift();
    const [program, ...rest] = words;
    const name = path.basename(program ?? "");

    if (name === "cd") dir = path.resolve(dir, rest[0] ?? ".");
    if (name === "ollama" && rest[0] === "pull") return "禁止自行下載模型，請先問使用者";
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
    const currentBranch = () => git(gitDir, ["branch", "--show-current"]);
    if (subcommand === "push") {
      const reason = checkPush(args, currentBranch);
      if (reason) return reason;
    }
    if (subcommand === "add" && args.some(isPrivateFile)) return "禁止把 .env 或 data/ 加入版控";
    if (subcommand === "commit") {
      if (PROTECTED.has(currentBranch())) return "禁止直接在 main 上 commit，請先建立任務分支";
      const staged = git(gitDir, ["diff", "--cached", "--name-only"]).split("\n");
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
