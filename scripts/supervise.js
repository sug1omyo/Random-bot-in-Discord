import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { claimSingleInstance, isInstanceRunning } from '../src/utils/singleInstance.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const logs = join(root, 'logs');
const logPath = join(logs, 'bot.log');
const maxLogBytes = 10 * 1024 * 1024;
const minDelayMs = 10_000;
const maxDelayMs = 5 * 60_000;
const shutdown = new AbortController();
let restartDelayMs = minDelayMs;
let log = null;
let logBytes = 0;
let child = null;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    shutdown.abort();
    child?.kill(signal);
  });
}

if (!await claimSingleInstance('supervisor')) {
  console.error('Bot is already running in the background.');
  process.exit(0);
}

function openLog() {
  log = openSync(logPath, 'a');
  logBytes = statSync(logPath).size;
}

// The bot can run for months, so the log is also rotated while it is running.
function writeLog(data) {
  if (logBytes + data.length > maxLogBytes) {
    closeSync(log);
    try {
      renameSync(logPath, join(logs, 'bot.previous.log'));
    } catch (error) {
      if (error.code !== 'EPERM' && error.code !== 'EBUSY' && error.code !== 'EACCES') throw error;
      // Another program has the log open. Keep appending and try again with the next line.
    }
    openLog();
  }
  logBytes += writeSync(log, data);
}

const writeNote = (text) => writeLog(Buffer.from(`[${new Date().toISOString()}] ${text}\n`));

function runBot() {
  child = spawn(process.execPath, ['src/index.js'], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', writeLog);
  child.stderr.on('data', writeLog);
  return new Promise((resolve) => {
    child.once('error', (error) => resolve(error.message));
    child.once('close', (code, signal) => resolve(signal || `exit ${code}`));
  });
}

const pause = (milliseconds) => delay(milliseconds, undefined, { signal: shutdown.signal }).catch((error) => {
  if (error.name !== 'AbortError') throw error;
});

// Lets `npm run dev` own the bot for as long as its window is open.
async function waitForOtherBot() {
  if (!await isInstanceRunning('bot')) return;
  writeNote('Another bot is running; taking over when it stops');
  while (!shutdown.signal.aborted && await isInstanceRunning('bot')) await pause(minDelayMs);
}

mkdirSync(logs, { recursive: true });
openLog();

while (!shutdown.signal.aborted) {
  await waitForOtherBot();
  if (shutdown.signal.aborted) break;

  const startedAt = Date.now();
  writeNote('Starting bot');
  const reason = await runBot();
  child = null;
  writeNote(`Bot stopped (${reason})`);

  // Back off when the bot keeps failing: Discord resets tokens that log in too often in a day.
  restartDelayMs = Date.now() - startedAt > maxDelayMs ? minDelayMs : Math.min(restartDelayMs * 2, maxDelayMs);
  await pause(restartDelayMs);
}
