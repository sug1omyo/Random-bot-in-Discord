import { Events } from 'discord.js';
import { logger } from '../utils/logger.js';
import { autoJoin } from '../voice/autoJoin.js';
import { initializeTempRooms } from '../voice/tempRoomManager.js';
import { getGuildVoiceConnection } from '../voice/voiceManager.js';
import { getPlayer } from '../music/player.js';
import { initializeNowPlayingNotifier } from '../music/nowPlayingNotifier.js';
import { resumeSavedLists } from '../music/resumeLists.js';
import { enableListSaving } from '../music/savedLists.js';
import { initializeAutoDelete } from '../utils/autoDelete.js';
import { initializePerformanceMonitor } from '../utils/performanceMonitor.js';

export const name = Events.ClientReady;
export const once = true;

export async function execute(readyClient) {
  console.log('====================================');
  console.log('OI CAI DISSCORD BOT');
  console.log('====================================');
  logger.info(`[Discord] Logged in as ${readyClient.user.tag}`);
  logger.info(`[Discord] Bot ID: ${readyClient.user.id}`);
  logger.info('Bot is ready.');
  initializePerformanceMonitor(readyClient, {
    playerProvider: getPlayer,
    voiceConnectionProvider: getGuildVoiceConnection,
  });
  const savedLists = await enableListSaving(getPlayer());
  await initializeNowPlayingNotifier(getPlayer(), readyClient);
  await initializeAutoDelete(readyClient);
  await initializeTempRooms(readyClient);
  await autoJoin(readyClient);
  await resumeSavedLists(readyClient, savedLists);
}
