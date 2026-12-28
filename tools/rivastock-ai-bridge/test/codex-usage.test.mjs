import assert from 'node:assert/strict';
import test from 'node:test';
import { codexEnvironment, publicAccount, publicLimits } from '../windows/codex-usage.mjs';

test('projects only public account information', () => {
  assert.deepEqual(publicAccount({ account: { type: 'chatgpt', email: 'a@example.com', planType: 'plus', token: 'secret' } }),
    { state: 'chatgpt', email: 'a@example.com', plan: 'plus' });
  assert.equal(publicAccount({ account: null, requiresOpenaiAuth: true }).state, 'signed_out');
  assert.equal(publicAccount({ account: { type: 'apiKey' } }).state, 'api_key');
  assert.equal(publicAccount({ account: { type: 'chatgpt', email: 'bad\nvalue', planType: '../secret' } }).email, null);
  assert.equal(codexEnvironment('isolated', { AI_BRIDGE_TOKEN: 'secret', OPENAI_API_KEY: 'secret', PATH: 'p' }).AI_BRIDGE_TOKEN, undefined);
});

test('reports bounded windows and never infers permission from percentages', () => {
  assert.deepEqual(publicLimits({ ordinaryUsageAllowed: false, rateLimits: {
    primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: 1800000000 },
    secondary: { usedPercent: 110, windowDurationMins: 10080, resetsAt: null },
    credits: { balance: 'secret' },
  } }), { allowed: false, windows: [
    { used_percent: 35, window_minutes: 300, resets_at: 1800000000 },
    { used_percent: 100, window_minutes: 10080, resets_at: null },
  ] });
  assert.deepEqual(publicLimits(null), { windows: [], allowed: null });
});
