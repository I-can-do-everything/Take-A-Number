#!/usr/bin/env node
import { webcrypto } from 'node:crypto';
// Generates the Web Push key pair once and writes it to .env, which is ignored
// by git. The public key is printed because it is public; the private one is
// only ever written to the file.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const ENV = '.env';
const SUBJECT = 'mailto:mrforgetful.04@gmail.com';

const held = existsSync(ENV) ? readFileSync(ENV, 'utf8') : '';
if (/^VAPID_PRIVATE_KEY=.+$/m.test(held)) {
  console.log('.env already holds a VAPID key pair. Delete those three lines to make a new one.');
  process.exit(0);
}

const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
  'sign',
  'verify',
]);
const raw = new Uint8Array(await webcrypto.subtle.exportKey('raw', pair.publicKey));
const privateJwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
if (typeof privateJwk.d !== 'string') throw new Error('the private key has no scalar');

const publicKey = Buffer.from(raw).toString('base64url');
const privateKey = privateJwk.d;

appendFileSync(
  ENV,
  `\nVAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}\nVAPID_SUBJECT=${SUBJECT}\n`,
);

console.log(`Wrote VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT to ${ENV}.`);
console.log(`Public key: ${publicKey}`);
console.log('Set the same three values as secrets before deploying.');
