import 'dotenv/config';
import os from 'node:os';
import { Client, Collection, GatewayIntentBits } from 'discord.js';
import { loadCommands } from './loaders/commandLoader.js';
import { loadEvents } from './loaders/eventLoader.js';
import { logger } from './utils/logger.js';
import { initializePlayer } from './music/player.js';
import { shutdownNowPlayingNotifier } from './music/nowPlayingNotifier.js';
import { shutdownVoiceConnections } from './voice/voiceManager.js';
import { shutdownAutoDelete } from './utils/autoDelete.js';
import { stopPerformanceMonitor } from './utils/performanceMonitor.js';
import { claimSingleInstance } from './utils/singleInstance.js';

process.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  logger.error(`[Process] Unhandled rejection: ${error.message}${process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true' && error.stack ? `\n${error.stack}` : ''}`);
});

process.on('uncaughtException', (error) => {
  logger.error(`[Process] Uncaught exception: ${error.message}${process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true' && error.stack ? `\n${error.stack}` : ''}`);
  process.exit(1);
});

process.on('warning', (warning) => {
  logger.warn(`[Process WARN] ${warning.name}: ${warning.message}${process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true' && warning.stack ? `\n${warning.stack}` : ''}`);
});

const token = process.env.DISCORD_TOKEN;

if (!token?.trim()) {
  logger.error('[CONFIG ERROR] Missing DISCORD_TOKEN');
  process.exit(1);
}

if (!await claimSingleInstance('bot')) {
  logger.warn('Bot đang chạy ở cửa sổ khác hoặc chạy nền. Bấm stop-bot.cmd để tắt bản chạy nền trước.');
  process.exit(1);
}

// Audio packets are due every 20ms, so Windows should wake the bot before ordinary programs.
try {
  os.setPriority(os.constants.priority.PRIORITY_HIGH);
} catch (error) {
  logger.warn(`[Process] Could not raise the priority: ${error.message}`);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

client.commands = new Collection();
logger.info('Bot starting');

await loadCommands(client.commands);
await loadEvents(client);
const player = await initializePlayer(client);

try {
  await client.login(token);
} catch (error) {
  logger.error(`[Discord] Login failed: ${error.message}`);
  client.destroy();
  await player.destroy();
  process.exitCode = 1;
}

let shutdownStarted = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (shutdownStarted) {
      return;
    }

    shutdownStarted = true;
    logger.info(`[Process] ${signal} received; shutting down`);
    void shutdownNowPlayingNotifier().finally(async () => {
      shutdownAutoDelete();
      stopPerformanceMonitor();
      shutdownVoiceConnections();
      client.destroy();
      await player.destroy();
    });
  });
}
