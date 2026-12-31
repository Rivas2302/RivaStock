import { expect, it } from 'vitest';

it('uses a synthetic Supabase configuration in tests', () => {
  expect(import.meta.env.VITE_SUPABASE_URL).toBe('http://127.0.0.1:54321');
  expect(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY).toBe('sb_publishable_test_public_key');
});
