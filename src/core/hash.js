// Canonical JSON + SHA-256 for proposal payload hashes and the audit
// receipt chain. Pure JS apart from node:crypto (Forge nodejs runtime and
// local Node both provide it). Replaces the scaffold FNV-1a demo hash in
// the approval path; engine.receiptHash remains for backward compat tests.
import { createHash, randomBytes } from 'node:crypto';

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function hashObject(value) {
  return sha256(canonical(value));
}

export function randomToken() {
  return randomBytes(24).toString('hex');
}
