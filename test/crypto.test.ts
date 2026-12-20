import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decryptText, encryptText, isEncrypted } from '../src/crypto.ts';
import {
  configureStorage,
  convertStore,
  defaultStore,
  loadStore,
  saveStore,
  storePath,
} from '../src/store.ts';

const PASSPHRASE = 'correct horse battery staple';

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'budgetflow-crypto-'));
}

function asEncrypted(t: { after(fn: () => void): void }, passphrase = PASSPHRASE): void {
  configureStorage({ passphrase });
  t.after(() => configureStorage({}));
}

test('crypto: encrypt then decrypt round-trips', () => {
  const data = encryptText('{"schemaVersion":1}', PASSPHRASE);
  assert.equal(isEncrypted(data), true);
  assert.equal(decryptText(data, PASSPHRASE), '{"schemaVersion":1}');
});

test('crypto: a wrong passphrase fails closed', () => {
  assert.throws(() => decryptText(encryptText('secret', PASSPHRASE), 'wrong'), /decryption failed: wrong passphrase/);
});

test('crypto: tampered ciphertext fails authentication', () => {
  const tampered = Buffer.from(encryptText('secret', PASSPHRASE));
  const last = tampered.length - 1;
  tampered.writeUInt8(tampered.readUInt8(last) ^ 0xff, last);
  assert.throws(() => decryptText(tampered, PASSPHRASE), /decryption failed/);
});

test('store: without a passphrase the file stays plain JSON', (t) => {
  configureStorage({});
  t.after(() => configureStorage({}));
  const home = tempHome();
  saveStore(home, defaultStore());
  assert.match(fs.readFileSync(storePath(home), 'utf8'), /^\{\n  "schemaVersion": 1/);
  assert.deepEqual(loadStore(home), defaultStore());
});

test('store: with a passphrase the file is encrypted and reads decrypt', (t) => {
  asEncrypted(t);
  const home = tempHome();
  const store = defaultStore();
  store.currency = { symbol: '€', code: 'EUR' };
  saveStore(home, store);
  const data = fs.readFileSync(storePath(home));
  assert.equal(isEncrypted(data), true);
  assert.ok(!data.toString('utf8').includes('EUR'));
  assert.deepEqual(loadStore(home), store);
});

test('store: an encrypted file without a passphrase is an error', (t) => {
  asEncrypted(t);
  const home = tempHome();
  saveStore(home, defaultStore());
  configureStorage({});
  assert.throws(() => loadStore(home), /no passphrase: set NEX_BUDGETFLOW_PASSPHRASE/);
  t.after(() => configureStorage({}));
});

test('store: a plaintext file is refused while a passphrase is set', (t) => {
  configureStorage({});
  const home = tempHome();
  saveStore(home, defaultStore());
  asEncrypted(t);
  assert.throws(() => loadStore(home), /is not encrypted but NEX_BUDGETFLOW_PASSPHRASE is set/);
});

test('store: a wrong passphrase never falls back to plaintext', (t) => {
  asEncrypted(t);
  const home = tempHome();
  saveStore(home, defaultStore());
  configureStorage({ passphrase: 'wrong' });
  assert.throws(() => loadStore(home), /decryption failed/);
});

test('store: convert encrypts an existing file and keeps a .bak', (t) => {
  configureStorage({});
  const home = tempHome();
  saveStore(home, defaultStore());
  asEncrypted(t);
  assert.equal(convertStore(home, 'encrypt'), 'converted');
  assert.equal(isEncrypted(fs.readFileSync(storePath(home))), true);
  assert.match(fs.readFileSync(`${storePath(home)}.bak`, 'utf8'), /schemaVersion/);
  assert.deepEqual(loadStore(home), defaultStore());
  assert.equal(convertStore(home, 'encrypt'), 'already');
});

test('store: convert decrypts back and keeps the encrypted original', (t) => {
  asEncrypted(t);
  const home = tempHome();
  saveStore(home, defaultStore());
  assert.equal(convertStore(home, 'decrypt'), 'converted');
  assert.match(fs.readFileSync(storePath(home), 'utf8'), /schemaVersion/);
  assert.equal(isEncrypted(fs.readFileSync(`${storePath(home)}.bak`)), true);
});

test('store: convert refuses to overwrite an existing .bak', (t) => {
  configureStorage({});
  const home = tempHome();
  saveStore(home, defaultStore());
  fs.writeFileSync(`${storePath(home)}.bak`, 'keep me');
  asEncrypted(t);
  assert.throws(() => convertStore(home, 'encrypt'), /Backup already exists/);
  assert.equal(fs.readFileSync(`${storePath(home)}.bak`, 'utf8'), 'keep me');
});

test('store: convert with no store file reports missing', (t) => {
  asEncrypted(t);
  assert.equal(convertStore(tempHome(), 'encrypt'), 'missing');
});

test('store: convert without a passphrase is an error', (t) => {
  configureStorage({});
  t.after(() => configureStorage({}));
  const home = tempHome();
  saveStore(home, defaultStore());
  assert.throws(() => convertStore(home, 'encrypt'), /no passphrase: set NEX_BUDGETFLOW_PASSPHRASE/);
});

test('cli: encrypt --yes converts the store and decrypt --yes restores it', async (t) => {
  const home = tempHome();
  const saved = { home: process.env.BUDGETFLOW_HOME, pass: process.env.NEX_BUDGETFLOW_PASSPHRASE };
  process.env.BUDGETFLOW_HOME = home;
  delete process.env.NEX_BUDGETFLOW_PASSPHRASE;
  configureStorage({});
  t.after(() => {
    if (saved.home === undefined) delete process.env.BUDGETFLOW_HOME;
    else process.env.BUDGETFLOW_HOME = saved.home;
    if (saved.pass === undefined) delete process.env.NEX_BUDGETFLOW_PASSPHRASE;
    else process.env.NEX_BUDGETFLOW_PASSPHRASE = saved.pass;
    configureStorage({});
  });

  const { run } = await import('../src/cli.ts');
  assert.equal(run(['config', '--currency', '$']), 0);
  process.env.NEX_BUDGETFLOW_PASSPHRASE = PASSPHRASE;
  assert.equal(run(['encrypt', '--yes']), 0);
  assert.equal(isEncrypted(fs.readFileSync(storePath(home))), true);
  assert.equal(run(['config']), 0);
  fs.rmSync(`${storePath(home)}.bak`);
  assert.equal(run(['decrypt', '--yes']), 0);
  assert.match(fs.readFileSync(storePath(home), 'utf8'), /schemaVersion/);
});

test('cli: encrypt refuses without confirmation and without --yes', async (t) => {
  const home = tempHome();
  const saved = { home: process.env.BUDGETFLOW_HOME, pass: process.env.NEX_BUDGETFLOW_PASSPHRASE };
  process.env.BUDGETFLOW_HOME = home;
  process.env.NEX_BUDGETFLOW_PASSPHRASE = PASSPHRASE;
  configureStorage({});
  saveStore(home, defaultStore());
  configureStorage({ passphrase: PASSPHRASE });
  t.after(() => {
    if (saved.home === undefined) delete process.env.BUDGETFLOW_HOME;
    else process.env.BUDGETFLOW_HOME = saved.home;
    if (saved.pass === undefined) delete process.env.NEX_BUDGETFLOW_PASSPHRASE;
    else process.env.NEX_BUDGETFLOW_PASSPHRASE = saved.pass;
    configureStorage({});
  });
  const { run } = await import('../src/cli.ts');
  assert.equal(run(['encrypt']), 2);
  assert.match(fs.readFileSync(storePath(home), 'utf8'), /schemaVersion/);
});
