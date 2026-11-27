import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: here,
  // 打包后由 Electron 通过 app:// 加载 dist，资源必须用相对路径
  base: './',
  // 与 spike 一致：直接暴露仓库根目录的 assets/
  publicDir: fileURLToPath(new URL('../../assets', import.meta.url)),
  plugins: [vue()],
  server: {
    port: 5174,
    strictPort: true,
  },
  build: {
    target: 'es2022',
  },
  resolve: {
    alias: {
      '@framecut/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    },
  },
});