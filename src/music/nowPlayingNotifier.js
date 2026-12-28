import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder } from 'discord.js';
import { GuildQueueEvent, QueueRepeatMode } from 'discord-player';
import { sanitizeDiagnosticText } from '../utils/performanceMonitor.js';
import { logger } from '../utils/logger.js';

const DEFAULT_STORE_FILE = fileURLToPath(new URL('../../data/now-playing-messages.json', import.meta.url));
const EMBED_MARKER = 'Live Now Playing';
const MANAGED_EVENTS = [
  GuildQueueEvent.PlayerStart,
  GuildQueueEvent.PlayerPause,
  GuildQueueEvent.PlayerResume,
  GuildQueueEvent.EmptyQueue,
  GuildQueueEvent.QueueDelete,
];

const notifications = new Map();
const sessionChannels = new Map();
const guildOperations = new Map();
const startVersions = new Map();
const stoppedGuilds = new Set();
let activeClient = null;
let activePlayer = null;
let activeConfig = null;
let activeStoreFile = DEFAULT_STORE_FILE;
let eventHandlers = null;
let startupCleanupPromise = Promise.resolve();
let persistenceQueue = Promise.resolve();
let tempFileSequence = 0;

function parseBoolean(env, name, fallback) {
  const value = env[name];
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  logger.warn(`[NowPlaying WARN] Invalid ${name}; using ${fallback}`);
  return fallback;
}

export function getNowPlayingConfig(env = process.env) {
  return {
    enabled: parseBoolean(env, 'NOW_PLAYING_NOTIFICATION_ENABLED', true),
    channelId: String(env.NOW_PLAYING_CHANNEL_ID ?? '').trim(),
    showThumbnail: parseBoolean(env, 'NOW_PLAYING_SHOW_THUMBNAIL', true),
    showRequester: parseBoolean(env, 'NOW_PLAYING_SHOW_REQUESTER', true),
    showQueueCount: parseBoolean(env, 'NOW_PLAYING_SHOW_QUEUE_COUNT', true),
    deleteOnEmpty: parseBoolean(env, 'NOW_PLAYING_DELETE_ON_EMPTY', true),
    deleteOnStop: parseBoolean(env, 'NOW_PLAYING_DELETE_ON_STOP', true),
    deleteOnLeave: parseBoolean(env, 'NOW_PLAYING_DELETE_ON_LEAVE', true),
  };
}

function getConfig() {
  return activeConfig ?? getNowPlayingConfig();
}

function cleanText(value, maxLength = 256) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLength);
}

function validWebUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function escapeMarkdown(value) {
  return value.replace(/[\\`*_{}\[\]()#+.!|>~-]/g, '\\$&');
}

function getRepeatLabel(repeatMode) {
  if (repeatMode === QueueRepeatMode.TRACK) return 'Track';
  if (repeatMode === QueueRepeatMode.QUEUE) return 'Queue';
  if (repeatMode === QueueRepeatMode.AUTOPLAY) return 'Autoplay';
  return 'OFF';
}

function getDuration(track) {
  if (Number.isFinite(track?.durationMS) && track.durationMS > 0) {
    const totalSeconds = Math.floor(track.durationMS / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return hours > 0
      ? [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':')
      : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return cleanText(track?.duration, 32);
}

function getRequesterName(track) {
  const requester = track?.requestedBy;
  if (!requester || typeof requester !== 'object') {
    return '';
  }
  return cleanText(requester.globalName || requester.username || requester.displayName, 80);
}

export function buildNowPlayingEmbed(queue, track, status = 'playing', config = getConfig()) {
  // track.title already has its Markdown escaped, so escaping it again would show backslashes.
  const title = cleanText(track?.raw?.title || track?.title, 256) || 'Unknown track';
  const artist = cleanText(track?.author, 128);
  const titleUrl = validWebUrl(track?.url);
  // Discord shows backslashes inside link text, so only keep the title from ending the link early.
  const titleText = titleUrl ? `[${title.replaceAll('](', '] (')}](<${titleUrl}>)` : `**${escapeMarkdown(title)}**`;
  const embed = new EmbedBuilder()
    .setColor(status === 'paused' ? 0xfee75c : 0x57f287)
    .setTitle(status === 'paused' ? '⏸️ NOW PAUSED' : '🎵 NOW PLAYING')
    .setDescription(`${titleText}${artist ? ` — ${artist}` : ''}`)
    .setFooter({ text: EMBED_MARKER });

  const fields = [];
  const duration = getDuration(track);
  if (duration) {
    fields.push({ name: 'Duration', value: duration, inline: true });
  }

  const requester = config.showRequester ? getRequesterName(track) : '';
  if (requester) {
    fields.push({ name: 'Requested by', value: `@${requester}`, inline: true });
  }

  if (config.showQueueCount && Number.isFinite(queue?.tracks?.size)) {
    fields.push({ name: 'Remaining tracks', value: String(queue.tracks.size), inline: true });
  }

  fields.push({ name: 'Loop', value: getRepeatLabel(queue?.repeatMode), inline: true });
  const source = cleanText(track?.source, 32);
  if (source) {
    fields.push({
      name: 'Source',
      value: source.toLowerCase() === 'youtube'
        ? 'YouTube'
        : source.charAt(0).toUpperCase() + source.slice(1),
      inline: true,
    });
  }
  embed.addFields(fields);

  const thumbnail = config.showThumbnail ? validWebUrl(track?.thumbnail) : null;
  if (thumbnail) {
    embed.setThumbnail(thumbnail);
  }
  return embed;
}

function logApiFailure(action, error) {
  const code = error?.code ?? error?.rawError?.code;
  if (code === 50001 || code === 50013) {
    logger.warn('[NowPlaying WARN] Missing channel permissions');
    return;
  }
  logger.error(`[NowPlaying ERROR] Failed to ${action}: ${sanitizeDiagnosticText(error?.message ?? error)}`);
}

function isNotFound(error) {
  const code = error?.code ?? error?.rawError?.code;
  return code === 10003 || code === 10008 || error?.status === 404;
}

function isManagedMessage(message) {
  return message?.author?.id === activeClient?.user?.id
    && message.embeds?.some((embed) => embed.footer?.text === EMBED_MARKER);
}

function persistNotifications() {
  const storeFile = activeStoreFile;
  const records = Array.from(notifications.entries(), ([guildId, record]) => ({
    guildId,
    channelId: record.channelId,
    messageId: record.messageId,
  }));
  persistenceQueue = persistenceQueue.then(async () => {
    await mkdir(dirname(storeFile), { recursive: true });
    const tempFile = `${storeFile}.${process.pid}.${tempFileSequence += 1}.tmp`;
    await writeFile(tempFile, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
    await rename(tempFile, storeFile);
  }).catch((error) => {
    logger.error(`[NowPlaying ERROR] Failed to persist notification records: ${sanitizeDiagnosticText(error.message)}`);
  });
  return persistenceQueue;
}

async function loadNotificationRecords() {
  let contents;
  try {
    contents = await readFile(activeStoreFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    logger.error(`[NowPlaying ERROR] Failed to read notification records: ${sanitizeDiagnosticText(error.message)}`);
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    logger.error(`[NowPlaying ERROR] Invalid notification records JSON: ${sanitizeDiagnosticText(error.message)}`);
    return null;
  }
  if (!Array.isArray(parsed)) {
    logger.warn('[NowPlaying WARN] Notification records file must contain an array');
    return null;
  }

  const records = parsed.filter((record) => (
    record
    && typeof record.guildId === 'string'
    && typeof record.channelId === 'string'
    && typeof record.messageId === 'string'
  ));
  if (records.length !== parsed.length) {
    logger.warn('[NowPlaying WARN] Ignoring malformed notification record(s)');
  }
  return records;
}

async function fetchTrackedMessage(record) {
  const channel = await activeClient.channels.fetch(record.channelId);
  if (!channel || channel.guildId !== record.guildId || !channel.messages?.fetch) {
    return { status: 'unsafe' };
  }
  const message = await channel.messages.fetch(record.messageId);
  if (!isManagedMessage(message)) {
    return { status: 'unsafe' };
  }
  return { status: 'found', channel, message };
}

async function deleteTrackedMessage(record) {
  try {
    const fetched = await fetchTrackedMessage(record);
    if (fetched.status !== 'found') {
      logger.warn('[NowPlaying WARN] Stored message is not owned by the now-playing notifier');
      return 'unsafe';
    }
    await fetched.message.delete();
    logger.debug('[NowPlaying] Previous notification deleted');
    return 'deleted';
  } catch (error) {
    if (isNotFound(error)) {
      logger.warn('[NowPlaying WARN] Message already deleted');
      return 'gone';
    }
    logApiFailure('delete notification', error);
    return 'failed';
  }
}

async function restoreAndDeletePreviousMessages() {
  const records = await loadNotificationRecords();
  if (!records) {
    return;
  }
  const remaining = [];
  for (const record of records) {
    const result = await deleteTrackedMessage(record);
    if (result === 'failed') {
      remaining.push(record);
    }
  }
  notifications.clear();
  for (const record of remaining) {
    notifications.set(record.guildId, {
      channelId: record.channelId,
      messageId: record.messageId,
      trackId: null,
    });
  }
  await persistNotifications();
}

function serializeGuildOperation(guildId, operation) {
  const previous = guildOperations.get(guildId) ?? startupCleanupPromise;
  const current = previous.catch(() => {}).then(operation);
  guildOperations.set(guildId, current);
  return current.finally(() => {
    if (guildOperations.get(guildId) === current) {
      guildOperations.delete(guildId);
    }
  });
}

async function resolveTargetChannel(queue, guildId) {
  const configuredChannelId = getConfig().channelId;
  const channelId = configuredChannelId || sessionChannels.get(guildId);
  if (!channelId) {
    logger.warn(`[NowPlaying WARN] No text channel selected for guild ${guildId}`);
    return null;
  }

  try {
    const channel = await activeClient.channels.fetch(channelId);
    if (
      !channel
      || channel.guildId !== guildId
      || typeof channel.isTextBased !== 'function'
      || !channel.isTextBased()
      || typeof channel.send !== 'function'
    ) {
      logger.warn(`[NowPlaying WARN] Target channel is not a text channel in guild ${guildId}`);
      return null;
    }
    return channel;
  } catch (error) {
    logApiFailure('resolve notification channel', error);
    return null;
  }
}

async function removeNotification(guildId, record) {
  const result = await deleteTrackedMessage({ guildId, ...record });
  if (result === 'failed') {
    return false;
  }
  notifications.delete(guildId);
  await persistNotifications();
  return true;
}

async function sendTrackNotification(queue, track, status, version) {
  const guildId = String(queue.guild.id);
  const channel = await resolveTargetChannel(queue, guildId);
  if (!channel) {
    return;
  }

  const existing = notifications.get(guildId);
  if (existing) {
    if (existing.trackId === track.id && existing.channelId === channel.id) {
      try {
        const fetched = await fetchTrackedMessage({ guildId, ...existing });
        if (fetched.status === 'found') {
          if (
            startVersions.get(guildId) !== version
            || queue.currentTrack?.id !== track.id
          ) {
            return;
          }
          await fetched.message.edit({
            embeds: [buildNowPlayingEmbed(queue, track, status)],
            allowedMentions: { parse: [] },
          });
          logger.info(`[NowPlaying] Notification updated: ${status === 'paused' ? 'Paused' : 'Playing'}`);
          return;
        }
        notifications.delete(guildId);
        await persistNotifications();
      } catch (error) {
        if (!isNotFound(error)) {
          logApiFailure('update notification', error);
          return;
        }
        logger.warn('[NowPlaying WARN] Message already deleted');
        notifications.delete(guildId);
        await persistNotifications();
      }
    } else if (!(await removeNotification(guildId, existing))) {
      return;
    }
  }

  if (
    startVersions.get(guildId) !== version
    || queue.currentTrack?.id !== track.id
  ) {
    return;
  }

  let message;
  try {
    message = await channel.send({
      embeds: [buildNowPlayingEmbed(queue, track, status)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logApiFailure('send notification', error);
    return;
  }

  notifications.set(guildId, {
    channelId: channel.id,
    messageId: message.id,
    trackId: track.id,
  });
  await persistNotifications();
  logger.debug('[NowPlaying] Notification created');
}

function handlePlayerStart(queue, track) {
  const guildId = String(queue.guild.id);
  const version = (startVersions.get(guildId) ?? 0) + 1;
  startVersions.set(guildId, version);
  stoppedGuilds.delete(guildId);
  const title = cleanText(track?.raw?.title || track?.title, 256) || 'Unknown track';
  logger.info(`[NowPlaying] ${sanitizeDiagnosticText(title)} (còn ${queue.tracks.size} bài)`);

  return serializeGuildOperation(guildId, async () => {
    if (
      startVersions.get(guildId) !== version
      || queue.currentTrack?.id !== track?.id
    ) {
      return;
    }
    await sendTrackNotification(queue, track, 'playing', version);
  }).catch((error) => {
    logger.error(`[NowPlaying ERROR] PlayerStart handler failed: ${sanitizeDiagnosticText(error?.message ?? error)}`);
  });
}

function updateTrackStatus(queue, status) {
  const guildId = String(queue.guild.id);
  const track = queue.currentTrack;
  if (!track) {
    return Promise.resolve();
  }
  const version = startVersions.get(guildId) ?? 0;
  return serializeGuildOperation(guildId, async () => {
    if (queue.currentTrack?.id !== track.id || startVersions.get(guildId) !== version) {
      return;
    }
    const existing = notifications.get(guildId);
    if (!existing) {
      return;
    }
    try {
      const fetched = await fetchTrackedMessage({ guildId, ...existing });
      if (fetched.status !== 'found') {
        notifications.delete(guildId);
        await persistNotifications();
        return;
      }
      await fetched.message.edit({
        embeds: [buildNowPlayingEmbed(queue, track, status)],
        allowedMentions: { parse: [] },
      });
      logger.info(`[NowPlaying] Notification updated: ${status === 'paused' ? 'Paused' : 'Playing'}`);
    } catch (error) {
      if (isNotFound(error)) {
        logger.warn('[NowPlaying WARN] Message already deleted');
        notifications.delete(guildId);
        await persistNotifications();
        return;
      }
      logApiFailure('update notification', error);
    }
  }).catch((error) => {
    logger.error(`[NowPlaying ERROR] Status update failed: ${sanitizeDiagnosticText(error?.message ?? error)}`);
  });
}

function handleEmptyQueue(queue) {
  const guildId = String(queue.guild.id);
  if (stoppedGuilds.has(guildId)) {
    return Promise.resolve();
  }
  return endNowPlayingSession(guildId, 'empty');
}

function handleQueueDelete(queue) {
  const guildId = String(queue.guild.id);
  stoppedGuilds.delete(guildId);
  return endNowPlayingSession(guildId, 'destroy').catch((error) => {
    logger.error(`[NowPlaying ERROR] Queue cleanup failed: ${sanitizeDiagnosticText(error?.message ?? error)}`);
  });
}

export function setNowPlayingSessionChannel(guildId, channel) {
  const config = getConfig();
  if (!config.enabled || config.channelId || !guildId || !channel?.id) {
    return false;
  }
  const channelGuildId = channel.guildId ?? channel.guild?.id;
  if (
    channelGuildId !== guildId
    || typeof channel.isTextBased !== 'function'
    || !channel.isTextBased()
    || typeof channel.send !== 'function'
  ) {
    logger.warn(`[NowPlaying WARN] Ignoring invalid session text channel for guild ${guildId}`);
    return false;
  }
  if (!sessionChannels.has(guildId)) {
    sessionChannels.set(guildId, channel.id);
  }
  return true;
}

export function markNowPlayingSessionStopped(guildId) {
  if (guildId) {
    stoppedGuilds.add(guildId);
    startVersions.set(guildId, (startVersions.get(guildId) ?? 0) + 1);
  }
}

export function refreshNowPlayingNotification(queue) {
  return updateTrackStatus(queue, queue?.node?.isPaused?.() ? 'paused' : 'playing');
}

export function endNowPlayingSession(guildId, reason) {
  if (!guildId) {
    return Promise.resolve();
  }
  const config = getConfig();
  const shouldDelete = reason === 'destroy'
    || (reason === 'empty' && config.deleteOnEmpty)
    || (reason === 'stop' && config.deleteOnStop)
    || (reason === 'leave' && config.deleteOnLeave);
  startVersions.set(guildId, (startVersions.get(guildId) ?? 0) + 1);

  return serializeGuildOperation(guildId, async () => {
    sessionChannels.delete(guildId);
    if (!shouldDelete) {
      return;
    }
    const existing = notifications.get(guildId);
    if (existing) {
      await removeNotification(guildId, existing);
    }
  }).catch((error) => {
    logger.error(`[NowPlaying ERROR] Session cleanup failed: ${sanitizeDiagnosticText(error?.message ?? error)}`);
  });
}

export async function initializeNowPlayingNotifier(player, client, options = {}) {
  if (eventHandlers) {
    await startupCleanupPromise;
    return;
  }
  activePlayer = player;
  activeClient = client;
  activeConfig = getNowPlayingConfig();
  activeStoreFile = options.storeFile ?? DEFAULT_STORE_FILE;

  startupCleanupPromise = restoreAndDeletePreviousMessages();
  if (!activeConfig.enabled || !player?.events) {
    await startupCleanupPromise;
    logger.info('[NowPlaying] Notification disabled');
    return;
  }

  eventHandlers = {
    [GuildQueueEvent.PlayerStart]: handlePlayerStart,
    [GuildQueueEvent.PlayerPause]: (queue) => updateTrackStatus(queue, 'paused'),
    [GuildQueueEvent.PlayerResume]: (queue) => updateTrackStatus(queue, 'playing'),
    [GuildQueueEvent.EmptyQueue]: handleEmptyQueue,
    [GuildQueueEvent.QueueDelete]: handleQueueDelete,
  };
  for (const event of MANAGED_EVENTS) {
    player.events.on(event, eventHandlers[event]);
  }
  logger.info('[NowPlaying] Notification enabled');
  await startupCleanupPromise;
}

export async function shutdownNowPlayingNotifier() {
  if (activePlayer?.events && eventHandlers) {
    for (const event of MANAGED_EVENTS) {
      activePlayer.events.off(event, eventHandlers[event]);
    }
  }
  eventHandlers = null;
  await startupCleanupPromise.catch(() => {});
  await Promise.all([...guildOperations.values()].map((operation) => operation.catch(() => {})));
  await persistenceQueue;
  notifications.clear();
  sessionChannels.clear();
  startVersions.clear();
  stoppedGuilds.clear();
  guildOperations.clear();
  activeClient = null;
  activePlayer = null;
  activeConfig = null;
  activeStoreFile = DEFAULT_STORE_FILE;
  startupCleanupPromise = Promise.resolve();
}
