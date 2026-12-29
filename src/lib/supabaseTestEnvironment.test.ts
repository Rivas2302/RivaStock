import { expect, it } from 'vitest';

it('uses a synthetic Supabase configuration in tests', () => {
  expect(import.meta.env.VITE_SUPABASE_URL).toBe('https://example.supabase.co');
  expect(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY).toBe('sb_publishable_test_public_key');
});
