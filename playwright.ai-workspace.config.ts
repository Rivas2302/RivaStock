import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir:'./e2e',
  testMatch:'ai-workspace.spec.ts',
  fullyParallel:false,
  use:{
    baseURL:'http://127.0.0.1:4175',
    browserName:'chromium',
    launchOptions:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {},
  },
  webServer:process.env.WORKSPACE_EXTERNAL_SERVER ? undefined : {
    command:'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4175 --strictPort --mode e2e',
    url:'http://127.0.0.1:4175',
    env:{VITE_SUPABASE_URL:'https://rivastock-test.invalid',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test-fixture'},
    reuseExistingServer:false,
    timeout:120_000,
  },
});
