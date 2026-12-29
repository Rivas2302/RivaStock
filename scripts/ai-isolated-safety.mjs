import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const lifecycle = '20261104002800_platform_account_lifecycle.sql';
const schedules = new Map([
  ['platform-business-suspension-deadline', 'platform_apply_due_business_suspensions'],
  ['platform-usage-daily', 'platform_collect_usage'],
  ['facebook-watchdog', 'facebook_cron_watchdog'],
  ['ai-customer-preferences-expire', 'ai_customer_preferences_expire'],
  ['ai-internal-automations', 'ai_internal_automation_tick'],
  ['ai-teaching-expiration', 'ai_teaching_expire_due'],
]);

// Only the disposable copy is transformed. Fail closed if the original block changes.
export function isolatedMigration(name, sql) {
  if (name === '0006_fk_quote_client.sql') {
    // PostgreSQL cannot cast the historical text default to uuid during ALTER TYPE.
    // This compatibility adjustment affects only the disposable fresh installation.
    const marker='-- 2. Change column type';
    if(!sql.includes(marker)||!sql.includes("ALTER COLUMN client_id TYPE uuid USING NULLIF(client_id, '')::uuid")) {
      throw new Error('legacy_quote_migration_changed');
    }
    sql=sql.replace(marker,marker+'\nALTER TABLE quotes ALTER COLUMN client_id DROP DEFAULT;');
  }
  if (name === lifecycle) {
    const start = sql.search(/DO \$\$\s*DECLARE\s+v_token text;/);
    const end = sql.lastIndexOf('COMMIT;');
    if (start < 0 || end < start || !/^\s*$/.test(sql.slice(end + 7))) throw new Error('lifecycle_block_changed');
    const removed = sql.slice(start, end);
    for (const pattern of [/vault\.create_secret\(/i, /riva_project_url/, /cron\.schedule\(/i, /net\.http_post\(/i]) {
      if (!pattern.test(removed)) throw new Error('lifecycle_block_changed');
    }
    sql = sql.slice(0, start) + '-- Isolated validation: external purge scheduling and Vault setup disabled.\n' + sql.slice(end);
  }
  const statements = sql.replace(/^\s*--.*$/gm, '');
  if(/^\s*\\/m.test(statements)) throw new Error('psql_command_blocked');
  if (/\b(?:net\s*\.\s*http\w*|http(?:_(?:request|header|set_curlopt|post|get|put|delete|patch|head))?|dblink\w*|postgres_fdw)\s*\(/i.test(statements)
    || /\b(?:create\s+(?:server|extension\s+(?:if\s+not\s+exists\s+)?http\b)|copy\s+[\s\S]*?\bprogram\b)/i.test(statements)
    || /\bvault\s*\.\s*create_secret\s*\(/i.test(statements)
    || /https:\/\/[a-z0-9-]+\.supabase\.co\b/i.test(statements)
    || /\bcron\s*\.\s*(?:schedule_in_database|alter_job)\s*\(/i.test(statements)) {
    throw new Error('external_migration_blocked');
  }
  const calls = [...statements.matchAll(/\bcron\s*\.\s*schedule\s*\(/gi)];
  const approved = [...statements.matchAll(/\bcron\s*\.\s*schedule\s*\(\s*'([^']+)'\s*,\s*'[^']+'\s*,\s*'SELECT public\.([a-z_]+)\(\)'\s*\)/gi)];
  if (calls.length !== approved.length || approved.some(([, name, fn]) => schedules.get(name) !== fn)) {
    throw new Error('unknown_cron_schedule');
  }
  return sql;
}

async function visitMigrations(source, visit) {
  const entries = await readdir(source, { withFileTypes: true });
  if (!entries.some(e => e.name === lifecycle && e.isFile())) throw new Error('lifecycle_missing');
  let count = 0;
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !/^\d+_[a-zA-Z0-9_]+\.sql$/.test(entry.name)) throw new Error('unexpected_migration');
    const sql = isolatedMigration(entry.name, await readFile(join(source, entry.name), 'utf8'));
    await visit(entry.name, sql);
    count++;
  }
  return count;
}
export function auditIsolatedMigrations(source) {
  return visitMigrations(source, async () => {});
}
export async function copyIsolatedMigrations(source, destination) {
  await mkdir(destination, { recursive: true });
  return visitMigrations(source, (name, sql) => writeFile(join(destination, name), sql, { flag: 'wx' }));
}
