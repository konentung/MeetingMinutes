import type { Request, Response } from "express";
import { ImportError } from "../services/importError";
import type { RecordingImporter } from "../services/recordingImporter";

const LOCAL_ORIGIN_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** 只接受本機連線，且由本機網頁發出的請求 */
export function isLocalRequest(remoteAddress: string | undefined, origin: string | undefined): boolean {
  const address = remoteAddress?.replace(/^::ffff:/, "") ?? "";
  if (address !== "::1" && !address.startsWith("127.")) return false;
  if (!origin) return false;
  try {
    return LOCAL_ORIGIN_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** POST /api/recordings：請求本文就是檔案原始內容 */
export function createRecordingHandler(importer: RecordingImporter) {
  return async (req: Request, res: Response): Promise<void> => {
    /** 提早拒絕時把剩下的本文讀掉丟棄，對方才收得到回應 */
    const reject = (status: number, error: string): void => {
      res.status(status).json({ error });
      setImmediate(() => req.resume());
    };

    if (!isLocalRequest(req.socket.remoteAddress, req.headers.origin)) {
      res.set("Connection", "close");
      reject(403, "只接受本機網頁的匯入請求");
      return;
    }

    // req 的 close 在本文讀完時就會發生；回應沒寫完就關閉才是對方中斷
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });

    try {
      const declared = Number(req.headers["content-length"] ?? Number.NaN);
      res.status(201).json(await importer.import(req, declared, abort.signal));
    } catch (error) {
      if (abort.signal.aborted) return;
      if (error instanceof ImportError) {
        reject(error.status, error.message);
        return;
      }
      console.error("[import] 匯入失敗", error);
      reject(500, "匯入失敗，請看後端 log");
    }
  };
}
