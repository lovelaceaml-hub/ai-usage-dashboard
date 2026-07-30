#!/usr/bin/env node
// @ts-check
/**
 * scripts/send-test-notification.js
 *
 * Sends a test notification down the real delivery path — the same queue file
 * the collector writes and the "AI Usage" menu-bar app drains — so a banner
 * appearing here proves the whole chain works, not just osascript.
 *
 * Usage: node scripts/send-test-notification.js ["custom message"]
 *
 * The banner appears within ~30 seconds (the app checks the queue on its normal
 * refresh). If nothing shows up, see docs/TROUBLESHOOTING.md — the usual cause
 * is the app bundle not being registered with LaunchServices.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enqueueNotification, queuePathFor } from '../collector/lib/notify-queue.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'config', 'config.json'), 'utf8'));

const message =
  process.argv[2] || "Test ping — Claude's 5-hour limit has reset — you're good to go.";

const ok = enqueueNotification(message, (level, msg) => console.error(`[${level}] ${msg}`), config);

if (!ok) {
  console.error('Could not queue the notification. Is the data directory writable?');
  process.exit(1);
}

console.log(`Queued: "${message}"`);
console.log(`Queue file: ${queuePathFor(config)}`);
console.log('The AI Usage app posts it within ~30 seconds. Watch for a banner titled "AI Usage".');
