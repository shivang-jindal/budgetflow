/**
 * Where the encryption passphrase comes from: NEX_BUDGETFLOW_PASSPHRASE, or
 * the terminal. Nothing is ever stored: a passphrase that is not in the
 * environment has to be typed each time.
 */

import { readSync } from 'node:fs';

export const PASSPHRASE_ENV = 'NEX_BUDGETFLOW_PASSPHRASE';

/** Read a line from the terminal with echo off. Returns '' when stdin is not a TTY. */
export function promptPassphrase(question: string): string {
  const stdin = process.stdin;
  if (!stdin.isTTY) return '';
  process.stderr.write(question);
  stdin.resume();
  const wasRaw = stdin.isRaw ?? false;
  stdin.setRawMode?.(true);
  const bytes: number[] = [];
  const buffer = Buffer.alloc(1);
  try {
    for (;;) {
      const read = readSync(0, buffer, 0, 1, null);
      if (read === 0) break;
      const byte = buffer[0]!;
      if (byte === 0x0d || byte === 0x0a) break; // Enter
      if (byte === 0x03) throw new Error('cancelled'); // Ctrl-C
      if (byte === 0x04) break; // Ctrl-D
      if (byte === 0x7f || byte === 0x08) {
        bytes.pop(); // Backspace
        continue;
      }
      bytes.push(byte);
    }
  } finally {
    stdin.setRawMode?.(wasRaw);
    stdin.pause();
    process.stderr.write('\n');
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Yes/no question on the terminal. False when stdin is not a TTY. */
export function confirm(question: string): boolean {
  const stdin = process.stdin;
  if (!stdin.isTTY) return false;
  process.stderr.write(question);
  const bytes: number[] = [];
  const buffer = Buffer.alloc(1);
  for (;;) {
    const read = readSync(0, buffer, 0, 1, null);
    if (read === 0) break;
    const byte = buffer[0]!;
    if (byte === 0x0d || byte === 0x0a) break;
    if (byte === 0x03) throw new Error('cancelled');
    bytes.push(byte);
  }
  const answer = Buffer.from(bytes).toString('utf8').trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
}
