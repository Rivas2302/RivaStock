// Type declarations for shared Edge Function modules imported by the app tests.
declare module 'https://esm.sh/@supabase/supabase-js@2' {
  export type SupabaseClient = import('@supabase/supabase-js').SupabaseClient;
}

declare const Deno: {
  env: { get(name: string): string | undefined };
};
