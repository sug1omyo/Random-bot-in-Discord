import ffmpegPath from 'ffmpeg-static';
import { GuildQueueEvent, Player } from 'discord-player';
import { joinChannel } from '../voice/voiceManager.js';
import { isMusicDebugEnabled, logger } from '../utils/logger.js';
import {
  cleanupGuildPerformance,
  recordStreamError,
  recordTrackStart,
  sanitizeDiagnosticText,
} from '../utils/performanceMonitor.js';

let playerInstance = null;

export async function initializePlayer(client) {
  if (playerInstance) {
    return playerInstance;
  }

  if (!ffmpegPath) {
    logger.error('[Music] FFmpeg not found');
    throw new Error('FFmpeg binary could not be located.');
  }

  logger.info('[Music] FFmpeg found');
  logger.info('[Music] Initializing Discord Player...');

  playerInstance = new Player(client);
  // Reuse the managed voice connection instead of discord-player v6's transport.
  playerInstance.voiceUtils.join = (channel) => joinChannel(channel);

  // Handling this event replaces the default handler, which deletes the whole queue whenever the
  // bot leaves a channel. voiceManager reconnects and musicManager resumes the queue instead.
  playerInstance.events.on(GuildQueueEvent.VoiceStateUpdate, () => {});

  const musicDebug = process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true';
  if (musicDebug) {
    playerInstance.on('debug', (message) => {
      logger.info(`[Music] Debug: ${sanitizeDiagnosticText(message)}`);
    });
  }

  playerInstance.on('error', (error) => {
    recordStreamError(null, 'Discord Player', error);
  });

  playerInstance.events.on(GuildQueueEvent.PlayerStart, (_queue, track) => {
    recordTrackStart(_queue.guild.id, track);
    if (!isMusicDebugEnabled()) {
      return;
    }
    const title = track?.title ?? track?.cleanTitle ?? 'unknown track';
    logger.info(`[Music Event] PlayerStart: ${title}`);
    logger.info(`[Music Queue] Current: ${_queue.currentTrack?.title ?? 'none'}`);
    logger.info(`[Music Queue] Upcoming count: ${_queue.tracks.size}`);
  });

  playerInstance.events.on(GuildQueueEvent.PlayerFinish, (queue, track) => {
    const title = track?.title ?? track?.cleanTitle ?? 'unknown track';
    if (isMusicDebugEnabled()) {
      logger.info(`[Music Event] PlayerFinish: ${title}`);
      logger.info(`[Music Queue] Current after finish: ${queue.currentTrack?.title ?? 'none'}`);
      logger.info(`[Music Queue] Upcoming after finish: ${queue.tracks.size}`);
    }
  });

  playerInstance.events.on(GuildQueueEvent.PlayerSkip, (_queue, track) => {
    if (!isMusicDebugEnabled()) {
      return;
    }
    const title = track?.title ?? track?.cleanTitle ?? 'unknown track';
    logger.info(`[Music Event] PlayerSkip: ${title}`);
  });

  playerInstance.events.on(GuildQueueEvent.EmptyQueue, (queue) => {
    if (!isMusicDebugEnabled()) {
      return;
    }
    const current = queue.currentTrack?.title ?? 'none';
    logger.info('[Music Event] EmptyQueue');
    logger.info(`[Music Queue] Current: ${current}`);
    logger.info(`[Music Queue] Upcoming count: ${queue.tracks.size}`);
  });

  playerInstance.events.on(GuildQueueEvent.QueueDelete, (queue) => {
    cleanupGuildPerformance(queue.guild.id);
    if (isMusicDebugEnabled()) {
      logger.warn(`[Music Queue] QueueDelete emitted for guild ${queue.guild.id}`);
    }
  });

  playerInstance.events.on(GuildQueueEvent.PlayerError, (_queue, error, track) => {
    const title = track?.title ?? track?.cleanTitle ?? 'unknown track';
    recordStreamError(_queue.guild.id, 'Discord Player', error, title);
  });

  playerInstance.events.on(GuildQueueEvent.Error, (queue, error) => {
    recordStreamError(queue.guild.id, 'Discord Player Queue', error);
  });

  logger.info('[Music] Player initialized');

  return playerInstance;
}

export function getPlayer() {
  return playerInstance;
}
