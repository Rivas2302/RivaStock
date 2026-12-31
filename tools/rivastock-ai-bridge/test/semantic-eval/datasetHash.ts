import { createHash } from 'node:crypto';

// Git may check out the same source with CRLF on Windows.
export function semanticDatasetHash(source: string | Buffer): string {
  return createHash('sha256').update(source.toString().replace(/\r\n/g, '\n')).digest('hex');
}
