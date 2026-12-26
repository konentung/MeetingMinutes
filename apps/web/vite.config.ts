import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    // 前端只跟同源的 /ws 與 /api 講話，由 Vite 轉給後端；換埠只改這裡
    proxy: {
      "/ws": { target: "ws://localhost:3001", ws: true },
      "/api": { target: "http://localhost:3001" },
    },
  },
});
