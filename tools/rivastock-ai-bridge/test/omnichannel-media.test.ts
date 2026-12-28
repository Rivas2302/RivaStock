import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMedia } from '../src/omnichannel/media.ts';

test('media rejects empty and oversized inputs before loading models', async () => {
  await assert.rejects(analyzeMedia('audio', Buffer.alloc(0)), /Invalid media size/);
  await assert.rejects(analyzeMedia('image', Buffer.alloc(16 * 1024 * 1024 + 1)), /Invalid media size/);
});

test('media queue recovers after a rejected item', async () => {
  const invalid = analyzeMedia('video', Buffer.alloc(0));
  const unsupported = analyzeMedia('file', Buffer.from([1]));
  await assert.rejects(invalid);
  assert.equal(await unsupported, '');
});
