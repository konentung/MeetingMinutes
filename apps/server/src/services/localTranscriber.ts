import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ImportError } from "./importError";

export interface TranscribedLine {
  startSec: number;
  endSec: number;
  text: string;
}

export interface Transcriber {
  /** 把影音檔轉成逐字稿；中間產物只能寫在 workDir。signal 中止時要停掉子程序 */
  transcribe(inputPath: string, workDir: string, signal: AbortSignal): Promise<TranscribedLine[]>;
}

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** macOS 26 對應 Darwin 25 */
const MIN_DARWIN_MAJOR = 25;
/** 只開放常見影音容器；播放清單類（hls、concat、dash）可能讀取其他檔案或網址 */
const INPUT_FORMATS = "mov,matroska,webm,mp3,wav,aac,flac,ogg,aiff,avi,caf,asf,mpegts,mpeg,flv,amr";
const STDERR_LIMIT = 8000;
const KILL_DELAY_MS = 3000;

/** ffmpeg 轉成 16kHz 單聲道 wav 的參數 */
export function ffmpegArgs(inputPath: string, outputPath: string): string[] {
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel", "error",
    "-protocol_whitelist", "file",
    "-format_whitelist", INPUT_FORMATS,
    "-i", `file:${inputPath}`,
    "-map", "0:a:0",
    // 聲音比畫面晚開始或中間有缺口時補靜音，秒數才會對得上影片
    "-af", "aresample=async=1:first_pts=0",
    "-ac", "1",
    "-ar", "16000",
    "-c:a", "pcm_s16le",
    "-f", "wav",
    `file:${outputPath}`,
  ];
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** 不經 shell 執行子程序；中止時停掉它，並等它結束後才回傳 */
export function runProcess(command: string, args: string[], signal: AbortSignal): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killTimer: NodeJS.Timeout | undefined;
    const stop = (): void => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_DELAY_MS);
    };
    const cleanup = (): void => {
      clearTimeout(killTimer);
      signal.removeEventListener("abort", stop);
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_LIMIT);
    });
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      cleanup();
      if (signal.aborted) reject(signal.reason);
      else resolve({ code, stdout, stderr });
    });
  });
}

/** ffmpeg + macOS 內建辨識；Swift 程式第一次使用時才編譯 */
export class LocalTranscriber implements Transcriber {
  private readonly source = path.join(SERVER_ROOT, "native/transcribe.swift");
  private readonly buildDir = path.join(SERVER_ROOT, "dist/native");

  async transcribe(inputPath: string, workDir: string, signal: AbortSignal): Promise<TranscribedLine[]> {
    if (process.platform !== "darwin" || Number(os.release().split(".")[0]) < MIN_DARWIN_MAJOR) {
      throw new ImportError(422, "匯入功能需要 macOS 26 以上");
    }
    const wav = path.join(workDir, "audio.wav");
    await this.convert(inputPath, wav, signal);
    const binary = await this.build(signal);
    const result = await runProcess(binary, [wav], signal);
    if (result.code === 10) throw new ImportError(422, "這台電腦不支援本機語音辨識");
    if (result.code === 11) {
      throw new ImportError(
        422,
        "尚未安裝繁體中文（台灣）的語音辨識語言檔。請到「系統設定 > 鍵盤 > 聽寫」加入中文（台灣），下載完成後再匯入",
      );
    }
    if (result.code !== 0) {
      console.error("[transcribe] 辨識失敗", result.code, result.stderr);
      throw new ImportError(500, "語音辨識失敗，請看後端 log");
    }
    return result.stdout
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        const { start, end, text } = JSON.parse(line) as { start: number; end: number; text: string };
        return { startSec: start, endSec: end, text };
      });
  }

  private async convert(inputPath: string, wav: string, signal: AbortSignal): Promise<void> {
    let result: ProcessResult;
    try {
      result = await runProcess("ffmpeg", ffmpegArgs(inputPath, wav), signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      throw new ImportError(422, "找不到 ffmpeg，請先安裝（brew install ffmpeg）");
    }
    if (result.code === 0) return;
    console.error("[transcribe] ffmpeg 失敗", result.stderr);
    if (result.stderr.includes("matches no streams")) throw new ImportError(422, "這個檔案沒有聲音");
    throw new ImportError(422, "無法讀取這個檔案，請確認是常見的影片或錄音格式，且磁碟空間足夠");
  }

  /** 檔名帶原始碼雜湊，原始碼改變就會重新編譯 */
  private async build(signal: AbortSignal): Promise<string> {
    const hash = createHash("sha256").update(await readFile(this.source)).digest("hex").slice(0, 12);
    const binary = path.join(this.buildDir, `transcribe-${hash}`);
    try {
      await access(binary);
      return binary;
    } catch {
      // 還沒編譯過
    }
    await mkdir(this.buildDir, { recursive: true });
    const partial = `${binary}.${process.pid}.tmp`;
    const failure = new ImportError(
      500,
      "編譯語音辨識程式失敗，請確認已安裝支援 macOS 26 的 Xcode Command Line Tools（xcode-select --install）",
    );
    try {
      const result = await runProcess("swiftc", ["-parse-as-library", "-O", this.source, "-o", partial], signal);
      if (result.code !== 0) {
        console.error("[transcribe] swiftc 失敗", result.stderr);
        throw failure;
      }
      await rename(partial, binary);
      return binary;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw failure;
      throw error;
    } finally {
      await rm(partial, { force: true });
    }
  }
}
