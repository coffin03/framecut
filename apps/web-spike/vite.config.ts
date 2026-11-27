import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  // 直接暴露仓库根目录的 assets/，方便把生成的测试素材以 /generated/xxx.mp4 访问
  publicDir: fileURLToPath(new URL('../../assets', import.meta.url)),
  server: {
    port: 5173,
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
  root: here,
});