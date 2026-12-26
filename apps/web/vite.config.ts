import { execFileSync } from "node:child_process";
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
/** 5173 被占用時 Vite 會往後換埠，到這裡為止保留給前端 */
const FRONTEND_PORT_MAX = 5199;
const DEFAULT_BACKEND_PORT = 3001;

/** 子程序執行的程式：用後端的 dotenv 解析根目錄 .env，標準輸出只寫 PORT */
const PRINT_ENV_PORT = `
const { existsSync, readFileSync } = require("node:fs");
const { parse } = require("dotenv");
const envFile = process.argv[1];
if (existsSync(envFile)) process.stdout.write(parse(readFileSync(envFile)).PORT ?? "");
`;

/** 由獨立子程序讀 .env，避免 API key 進到 Vite 程序；失敗時不轉述原始錯誤 */
function readEnvFilePort(): string {
  const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
  try {
    return execFileSync(process.execPath, ["-e", PRINT_ENV_PORT, envFile], {
      // 讓子程序的 require 找得到後端的 dotenv
      cwd: fileURLToPath(new URL("../server", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error("無法讀取根目錄 .env 的 PORT：請先執行 pnpm install 並確認 .env 可讀取，或在 shell 設定 PORT");
  }
}

/** 後端埠號，順序與後端一致：shell 的 PORT、根目錄 .env、3001。錯誤訊息不帶設定值 */
function backendPort(): number {
  const port = Number((process.env.PORT ?? readEnvFilePort()) || DEFAULT_BACKEND_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT 設定不正確：請在 shell 或根目錄 .env 填 1 到 65535 的整數，例如 PORT=3001");
  }
  if (port >= FRONTEND_PORT && port <= FRONTEND_PORT_MAX) {
    throw new Error(
      `PORT 不可設在 ${FRONTEND_PORT} 到 ${FRONTEND_PORT_MAX} 之間，這段保留給前端開發伺服器；請改用別的埠，例如 ${DEFAULT_BACKEND_PORT}`,
    );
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
