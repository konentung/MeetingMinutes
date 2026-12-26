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

export default defineConfig({
  plugins: [vue(), longUploadTimeout()],
  server: {
    port: 5173,
    // 前端只跟同源的 /ws 與 /api 講話，由 Vite 轉給後端；換埠只改這裡
    proxy: {
      "/ws": { target: "ws://localhost:3001", ws: true },
      "/api": { target: "http://localhost:3001" },
    },
  },
});
