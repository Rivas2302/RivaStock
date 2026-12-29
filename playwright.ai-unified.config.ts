import { defineConfig, devices } from '@playwright/test';

// The server uses an invalid Supabase host. Each test intercepts all remote requests.
export default defineConfig({
  testDir:'./e2e',
  fullyParallel:true,
  forbidOnly:Boolean(process.env.CI),
  retries:0,
  reporter:[['list'],['json',{outputFile:'test-results/ai-unified-results.json'}]],
  use:{baseURL:'http://127.0.0.1:4174',browserName:'chromium',trace:'retain-on-failure',
    launchOptions:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:undefined},
  projects:[
    ...[320,360,390,768,1440].flatMap(width=>(['light','dark'] as const).map(colorScheme=>({
      name:'skills-'+width+'-'+colorScheme,testMatch:'**/ai-unified.spec.ts',
      use:{viewport:{width,height:900},colorScheme},
    }))),
    {name:'actions-desktop',testMatch:'**/ai-action-review.spec.ts',use:{viewport:{width:1440,height:900}}},
    {name:'actions-mobile',testMatch:'**/ai-action-review.spec.ts',use:{...devices['Pixel 7']}},
    {name:'teaching-desktop',testMatch:'**/ai-teaching.spec.ts',use:{viewport:{width:1440,height:900}}},
    {name:'teaching-mobile',testMatch:'**/ai-teaching.spec.ts',use:{...devices['Pixel 7']}},
    {name:'chromium',testMatch:'**/ai-mobile.spec.ts',use:{viewport:{width:1280,height:900}}},
    {name:'android-mobile-ai',testMatch:'**/ai-mobile.spec.ts',use:{...devices['Pixel 7'],browserName:'chromium'}},
    {name:'iphone-mobile-ai',testMatch:'**/ai-mobile.spec.ts',use:{...devices['iPhone 13'],browserName:'chromium'}},
  ],
  webServer:{
    command:'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4174 --strictPort',
    url:'http://127.0.0.1:4174',
    reuseExistingServer:false,
    timeout:120_000,
    env:{VITE_SUPABASE_URL:'https://rivastock-test.invalid',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test_fixture',
      RIVASTOCK_E2E:'1',DISABLE_HMR:'true'},
  },
});
