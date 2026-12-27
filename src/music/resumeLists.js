import { setTimeout as delay } from 'node:timers/promises';
import { getGuildVoiceConnection, joinChannel } from '../voice/voiceManager.js';
import { createLibraryTrack } from './localLibrary.js';
import { enqueueTracks, getGuildQueue } from './musicManager.js';
import { setNowPlayingSessionChannel } from './nowPlayingNotifier.js';
import { getPlayer } from './player.js';
import { saveList } from './savedLists.js';
import { createYouTubeTrack, isVideoId } from './youtube.js';
import { logger } from '../utils/logger.js';

const VOICE_ATTEMPTS = 5;
const VOICE_RETRY_MS = 30_000;
const STABLE_AFTER_MS = 60_000;
const MAX_QUICK_RESTARTS = 5;

function restoreTrack(player, requestedBy, saved) {
  if (isVideoId(saved?.youtubeId)) {
    return createYouTubeTrack(player, requestedBy, { ...saved, id: saved.youtubeId });
  }
  return typeof saved?.libraryFile === 'string' ? createLibraryTrack(player, requestedBy, saved.libraryFile) : null;
}

async function openQueue(guild, saved) {
  const connection = getGuildVoiceConnection(guild.id);
  const channel = await guild.channels.fetch(saved.voiceChannelId).catch(() => null)
    ?? guild.channels.cache.get(connection?.joinConfig.channelId);
  if (!channel?.isVoiceBased()) throw new Error('the voice channel is no longer available');
  if (connection?.joinConfig.channelId !== channel.id) await joinChannel(channel);
  return getGuildQueue(guild, channel);
}

const isInUse = (guildId) => {
  const queue = getPlayer().nodes.get(guildId);
  return Boolean(queue?.currentTrack || queue?.tracks.size);
};

async function resumeList(client, saved) {
  const guild = client.guilds.cache.get(saved.guildId);
  if (!guild) return;

  // Looked up first: from here to enqueueTracks() the new queue is empty and must not be saved.
  const requestedBy = saved.requestedById
    ? await client.users.fetch(saved.requestedById).catch(() => null)
    : null;
  const textChannel = saved.textChannelId
    ? await guild.channels.fetch(saved.textChannelId).catch(() => null)
    : null;

  let queue;
  for (let attempt = 1; !queue; attempt += 1) {
    // Someone may have used /play before the bot got this far.
    if (isInUse(guild.id)) return;
    try {
      queue = await openQueue(guild, saved);
    } catch (error) {
      if (attempt >= VOICE_ATTEMPTS) throw error;
      logger.warn(`[SavedLists] Waiting to resume in ${guild.name}: ${error.message}`);
      await delay(VOICE_RETRY_MS);
    }
  }

  let position = Number.isInteger(saved.position) ? saved.position : 0;
  let quickRestarts = (Number(saved.quickRestarts) || 0) + 1;
  if (quickRestarts > MAX_QUICK_RESTARTS) {
    logger.warn('[SavedLists] The bot keeps restarting on the same song; continuing with the next one');
    position += 1;
    quickRestarts = 0;
  }

  // Unreadable entries are dropped, so count the position in what remains.
  const restored = saved.tracks.map((track) => restoreTrack(getPlayer(), requestedBy, track));
  const startIndex = restored.slice(0, position).filter(Boolean).length;
  const tracks = restored.filter(Boolean);
  if (startIndex >= tracks.length || isInUse(guild.id)) return;

  Object.assign(queue.metadata, { textChannelId: textChannel?.id ?? null, quickRestarts });
  if (textChannel) setNowPlayingSessionChannel(guild.id, textChannel);
  await enqueueTracks(queue, tracks, startIndex);
  logger.info(`[SavedLists] Resumed song ${startIndex + 1}/${tracks.length} in ${guild.name}`);
  // Written at once, so a crash right after this still counts as a quick restart.
  await saveList(queue);
  setTimeout(() => {
    queue.metadata.quickRestarts = 0;
    void saveList(queue);
  }, STABLE_AFTER_MS).unref();
}

export async function resumeSavedLists(client, lists) {
  await Promise.all(lists.map((saved) => resumeList(client, saved).catch((error) => {
    logger.error(`[SavedLists] Could not resume a list: ${error.message}`);
  })));
}
