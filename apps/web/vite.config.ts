import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";

/** 大檔案上傳經過代理，逾時要與後端一致，不能用預設的 5 分鐘 */
function longUploadTimeout(): Plugin {
  return {
    name: "long-upload-timeout",
    configureServer({ httpServer }) {
      if (httpServer && "requestTimeout" in httpServer) httpServer.requestTimeout = 60 * 60 * 1000;
    },
  };
}

const FRONTEND_PORT = 5173;
const DEFAULT_BACKEND_PORT = 3001;

/** 只比對根目錄 .env 的 PORT，其他變數不解析；語法與後端的 dotenv 相同，重複定義取最後一個 */
function readEnvFilePort(): string | undefined {
  const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
  if (!existsSync(envFile)) return undefined;
  const portLine = /^\s*(?:export\s+)?PORT(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/gm;
  const match = [...readFileSync(envFile, "utf8").replace(/\r\n?/g, "\n").matchAll(portLine)].at(-1);
  if (!match) return undefined;
  const raw = (match[1] ?? "").trim();
  const value = raw.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
  return raw.startsWith('"') ? value.replace(/\\n/g, "\n").replace(/\\r/g, "\r") : value;
}

/** 後端埠號，順序與後端一致：shell 的 PORT、根目錄 .env、3001。錯誤訊息不帶設定值 */
function backendPort(): number {
  const port = Number((process.env.PORT ?? readEnvFilePort()) || DEFAULT_BACKEND_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT 設定不正確：請在 shell 或根目錄 .env 填 1 到 65535 的整數，例如 PORT=3001");
  }
  if (port === FRONTEND_PORT) {
    throw new Error(`PORT 不可設成 ${FRONTEND_PORT}，這是前端開發伺服器的埠；請改用別的埠，例如 ${DEFAULT_BACKEND_PORT}`);
  }
  return port;
}

/** 前端只跟同源的 /ws 與 /api 講話，由 Vite 轉給後端；換埠改根目錄 .env 的 PORT */
function backendProxy() {
  const port = backendPort();
  return {
    "/ws": { target: `ws://localhost:${port}`, ws: true },
    "/api": { target: `http://localhost:${port}` },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [vue(), longUploadTimeout()],
  server: {
    port: FRONTEND_PORT,
    // 只有開發伺服器需要代理，建置時不讀 .env
    proxy: command === "serve" ? backendProxy() : undefined,
  },
}));
