import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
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

/** 後端埠號，順序與後端一致：shell 的 PORT、根目錄 .env、3001。只取 PORT，其他值不可帶進前端 */
function backendPort(): string {
  const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
  const filePort = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")).PORT : undefined;
  return (process.env.PORT ?? filePort) || "3001";
}

const port = backendPort();

export default defineConfig({
  plugins: [vue(), longUploadTimeout()],
  server: {
    port: 5173,
    // 前端只跟同源的 /ws 與 /api 講話，由 Vite 轉給後端；換埠改根目錄 .env 的 PORT
    proxy: {
      "/ws": { target: `ws://localhost:${port}`, ws: true },
      "/api": { target: `http://localhost:${port}` },
    },
  },
});
