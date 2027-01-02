import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  // Prebundle attachment readers before the isolated browser begins uploading.
  optimizeDeps:{include:['tesseract.js','wasm-feature-detect','pdfjs-dist','fflate']},
  envDir:false,
  plugins:[react(),tailwindcss()],
  define:{__RIVASTOCK_BUILD_ID__:JSON.stringify('isolated-test')},
  resolve:{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}},
  server:{host:'127.0.0.1',strictPort:true,hmr:false},
});
