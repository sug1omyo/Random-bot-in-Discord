import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const logs = join(root, 'logs');
const logPath = join(logs, 'bot.log');
const shutdown = new AbortController();
const minDelayMs = 10_000;
const maxDelayMs = 5 * 60_000;
let restartDelayMs = minDelayMs;
let child;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    shutdown.abort();
    child?.kill(signal);
  });
}

// Two copies would log in as the same bot and answer every command twice. The pipe is released
// automatically when this process ends, however it ends.
if (process.platform === 'win32') {
  const lock = createServer();
  const name = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
  lock.listen(`\\\\.\\pipe\\oicai-discord-bot-${name}`);
  try {
    await once(lock, 'listening');
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error('Bot is already running.');
    process.exit(0);
  }
  lock.unref();
}

mkdirSync(logs, { recursive: true });

while (!shutdown.signal.aborted) {
  if (statSync(logPath, { throwIfNoEntry: false })?.size > 10 * 1024 * 1024) {
    renameSync(logPath, join(logs, 'bot.previous.log'));
  }

  const startedAt = Date.now();
  const log = openSync(logPath, 'a');
  try {
    writeSync(log, `[${new Date().toISOString()}] Starting bot\n`);
    child = spawn(process.execPath, ['src/index.js'], {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', log, log],
    });
    const outcome = await new Promise((resolve) => {
      child.once('error', (error) => resolve(error.message));
      child.once('exit', (code, signal) => resolve(signal || `exit ${code}`));
    });
    writeSync(log, `[${new Date().toISOString()}] Bot stopped (${outcome})\n`);
  } finally {
    child = null;
    closeSync(log);
  }

  // Back off when the bot keeps failing: Discord resets tokens that log in too often in a day.
  restartDelayMs = Date.now() - startedAt > maxDelayMs ? minDelayMs : Math.min(restartDelayMs * 2, maxDelayMs);
  await delay(restartDelayMs, undefined, { signal: shutdown.signal }).catch((error) => {
    if (error.name !== 'AbortError') throw error;
  });
}
