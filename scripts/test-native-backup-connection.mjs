import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeBackupConnection } from './backup-db.mjs';

const ref = 'abcdefghijklmnopqrst';
test('accepts direct and session-pooler connections for the linked project', () => {
  const direct = parseNativeBackupConnection(
    'postgresql://postgres:example@db.' + ref + '.supabase.co:5432/postgres', ref);
  assert.equal(direct.PGHOST, 'db.' + ref + '.supabase.co');
  assert.equal(direct.PGSSLMODE, 'require');
  const pooled = parseNativeBackupConnection(
    'postgresql://postgres.' + ref + ':example@aws-0-region.pooler.supabase.com:5432/postgres?sslmode=verify-full', ref);
  assert.equal(pooled.PGUSER, 'postgres.' + ref);
  assert.equal(pooled.PGSSLMODE, 'verify-full');
});
test('rejects other projects, unsafe TLS, transaction pooling and missing credentials', () => {
  for (const url of [
    'postgresql://postgres:example@db.other.supabase.co:5432/postgres',
    'postgresql://postgres.' + ref + ':example@evil.example:5432/postgres',
    'postgresql://postgres.' + ref + ':example@aws-0-region.pooler.supabase.com:6543/postgres',
    'postgresql://postgres:example@db.' + ref + '.supabase.co:5432/postgres?sslmode=disable',
    'postgresql://postgres@db.' + ref + '.supabase.co:5432/postgres',
    'postgresql://postgres:example@db.' + ref + '.supabase.co:5432/other',
  ]) assert.throws(() => parseNativeBackupConnection(url, ref), /^Error: native-backup-/);
});
