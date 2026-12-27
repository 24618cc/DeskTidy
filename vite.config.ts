import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri 开发模式要求固定端口
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    // 不监听 Rust 端目录，避免 chokidar 扫 target 里的 exe 报 EBUSY
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: { target: "chrome120", outDir: "dist" },
});
