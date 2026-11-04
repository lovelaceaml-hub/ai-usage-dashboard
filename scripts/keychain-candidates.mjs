#!/usr/bin/env node
// Prints, one per line and most likely first, the accounts stored under one exact
// Keychain service. Reads `security dump-keychain` output (attributes only, so no
// secret passes through here) on stdin. Used by refresh-claude-auth.sh, and it
// reuses the collector's own parsing and ranking.
//
// Usage: security dump-keychain | node keychain-candidates.mjs <service> [username]
import { parseKeychainDump } from '../collector/lib/keychain-dump.js';
import { rankKeychainCandidates } from '../collector/providers/claude.js';

const [service, username] = process.argv.slice(2);
if (!service) {
  process.stderr.write('usage: keychain-candidates.mjs <service> [username]\n');
  process.exit(2);
}

let dump = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) dump += chunk;

const exact = parseKeychainDump(dump, service).filter((e) => e.service === service);
const accounts = rankKeychainCandidates(exact, service, username || null)
  .map((e) => e.account)
  // The shell loop splits on whitespace, so only plain account names may pass.
  .filter((a) => typeof a === 'string' && /^[A-Za-z0-9._-]+$/.test(a));
process.stdout.write(accounts.join('\n'));
