import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  envDir:false,
  plugins:[react(),tailwindcss()],
  define:{__RIVASTOCK_BUILD_ID__:JSON.stringify('isolated-test')},
  resolve:{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}},
  server:{host:'127.0.0.1',strictPort:true,hmr:false},
});
