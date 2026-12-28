import { setTimeout as delay } from 'node:timers/promises';
import { AudioPlayerStatus, createAudioPlayer, VoiceConnectionStatus } from '@discordjs/voice';
import { GuildQueueEvent, QueueRepeatMode } from 'discord-player';
import { getGuildVoiceConnection, joinChannel, onVoiceReady } from '../voice/voiceManager.js';
import { getPlayer } from './player.js';
import { LibraryError, MAX_QUEUE_TRACKS, openLibraryStream } from './localLibrary.js';
import { forgetList, scheduleListSave } from './savedLists.js';
import { appendToList, fileAsPlayed, isLoopingList, startNewList } from './trackList.js';
import { isYouTubeReachable, openYouTubeStream } from './youtube.js';
import { isMusicDebugEnabled, logger } from '../utils/logger.js';
import {
  isPerformanceMonitorEnabled,
  observeQueueDispatcher,
  recordStreamError,
  sanitizeDiagnosticText,
} from '../utils/performanceMonitor.js';
import { watchAudioStalls } from '../utils/stallDetector.js';

const MAX_OPEN_ATTEMPTS = 3;
const MAX_FAILURES_IN_A_ROW = 5;
const OFFLINE_CHECK_MS = 5_000;
const SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

const loggedDispatchers = new WeakSet();
const latestRequests = new WeakMap();
const openedStreams = new WeakMap();

async function openStream(track, isLatest) {
  if (track.source !== 'youtube') return openLibraryStream(track);

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await openYouTubeStream(track);
    } catch (error) {
      if (error instanceof LibraryError || !isLatest()) throw error;

      if (!await isYouTubeReachable()) {
        logger.warn('[Music] YouTube is unreachable; keeping the queue until the network returns');
        while (isLatest() && !await isYouTubeReachable()) await delay(OFFLINE_CHECK_MS);
        attempt = 0;
      } else if (attempt >= MAX_OPEN_ATTEMPTS) {
        throw error;
      } else {
        await delay(attempt * 2_000);
      }
    }
  }
}

// Opens the audio before handing a track to discord-player. Its own play() drops a track on the
// first error, keeps a failed track as the current one, and lets a slow load start after /stop.
function managePlayback(queue) {
  const startTrack = queue.node.play.bind(queue.node);

  queue.node.play = async (requestedTrack, options = {}) => {
    const request = {};
    latestRequests.set(queue, request);
    const isLatest = () => !queue.deleted && latestRequests.get(queue) === request;

    let startOptions = options;
    let failures = 0;
    let track = requestedTrack ?? queue.tracks.dispatch();
    while (track) {
      queue.__current = track;
      let stream;
      try {
        stream = await openStream(track, isLatest);
      } catch (error) {
        if (!isLatest()) return;
        recordStreamError(queue.guild.id, 'Track stream', error, track.title);
        // /seek loads while the song is playing, which simply continues.
        if (queue.isPlaying()) throw error;

        if (!(error instanceof LibraryError)) failures += 1;
        if (failures >= MAX_FAILURES_IN_A_ROW) {
          logger.error(`[Music] Stopped after ${failures} failures in a row; /resume continues the queue`);
          break;
        }
        startOptions = {};
        track = queue.tracks.dispatch();
        continue;
      }

      if (!isLatest()) {
        stream.destroy();
        return;
      }
      // The library ends the song silently when its download breaks off.
      stream.on('error', (error) => recordStreamError(queue.guild.id, 'Track download', error, track.title));
      openedStreams.set(track, stream);
      await startTrack(track, { ...startOptions, queue: false });
      return;
    }

    queue.__current = null;
    queue.emit(GuildQueueEvent.EmptyQueue, queue);
  };
}

function startPlayback(queue) {
  queue.node.play().catch((error) => {
    recordStreamError(queue.guild.id, 'Playback start', error, queue.currentTrack?.title);
  });
}

function attachDispatcherDiagnostics(queue) {
  const { dispatcher } = queue;
  if (!dispatcher) return;

  observeQueueDispatcher(queue);
  if (!isMusicDebugEnabled() || loggedDispatchers.has(dispatcher)) return;
  loggedDispatchers.add(dispatcher);

  dispatcher.on('debug', (message) => {
    logger.info(`[Music Dispatcher] ${sanitizeDiagnosticText(message)}`);
  });
  if (!isPerformanceMonitorEnabled()) {
    dispatcher.audioPlayer.on('stateChange', (oldState, newState) => {
      logger.info(`[Music Audio] ${oldState.status} -> ${newState.status}`);
    });
  }
}

async function createDispatcher(queue, voiceChannel) {
  const connection = await joinChannel(voiceChannel);
  const lifecycleEvents = [VoiceConnectionStatus.Disconnected, VoiceConnectionStatus.Destroyed];
  const existing = new Map(lifecycleEvents.map((event) => [event, connection.listeners(event)]));
  await queue.connect(voiceChannel, { audioPlayer: createAudioPlayer(), timeout: 15_000 });

  // voiceManager owns reconnecting. Without this the library ends the song when voice drops.
  for (const [event, listeners] of existing) {
    for (const listener of connection.listeners(event)) {
      if (!listeners.includes(listener)) connection.off(event, listener);
    }
  }

  const { dispatcher } = queue;
  const { audioPlayer } = dispatcher;
  watchAudioStalls(audioPlayer);
  // A paused player never finishes a graceful stop, so /skip and /stop need a forced one.
  dispatcher.end = () => {
    audioPlayer.stop(audioPlayer.state.status !== AudioPlayerStatus.Playing);
    dispatcher.dsp.destroy();
  };
  // The library leaves FFmpeg and the song file open when a song is cut short, so close them here.
  const { ffmpeg } = queue.filters;
  const openFFmpeg = ffmpeg.createStream.bind(ffmpeg);
  const sources = new WeakMap();
  ffmpeg.createStream = (input, options) => {
    const transcoder = openFFmpeg(input, options);
    sources.set(transcoder, { input, process: transcoder.process });
    return transcoder;
  };
  const createResource = dispatcher.createStream.bind(dispatcher);
  dispatcher.createStream = async (transcoder, options) => {
    const resource = await createResource(transcoder, options);
    const { input, process: ffmpegProcess } = sources.get(transcoder);
    resource.playStream.once('close', () => {
      // Closing mid-song breaks FFmpeg's pipes, which is expected and not a playback error.
      transcoder.removeAllListeners('error');
      transcoder.on('error', () => {});
      input.destroy();
      ffmpegProcess.kill();
    });
    return resource;
  };
  // Start without waiting for voice: the player pauses itself until a connection is ready.
  dispatcher.playStream = async (resource = dispatcher.audioResource) => {
    if (resource.metadata !== queue.__current) {
      // Another song was requested, or playback stopped, while this one was being prepared.
      resource.playStream.destroy();
      if (dispatcher.audioResource === resource) dispatcher.audioResource = null;
      return;
    }
    if (resource.ended) {
      dispatcher.emit('finish', resource);
      return;
    }
    try {
      audioPlayer.play(resource);
    } catch (error) {
      dispatcher.emit('error', error);
    }
  };
}

// Moves playback to the current voice connection. The audio player keeps its song and position.
function moveQueueToConnection(queue, connection, voiceChannel) {
  const { dispatcher } = queue;
  dispatcher.channel = voiceChannel;
  if (dispatcher.voiceConnection === connection) return;
  dispatcher.voiceConnection = connection;
  connection.subscribe(dispatcher.audioPlayer);
  logger.info('[Music] Playback moved to the new voice connection');
}

onVoiceReady((connection, voiceChannel) => {
  const queue = getPlayer()?.nodes.get(voiceChannel.guild.id);
  if (queue?.dispatcher) moveQueueToConnection(queue, connection, voiceChannel);
});

export function debugQueue(queue, label) {
  if (!isMusicDebugEnabled()) return;

  logger.info(`[Music Queue] ${label}; current=${queue?.currentTrack?.title ?? 'none'}; upcoming=${queue?.tracks.size ?? 0}; repeat=${queue?.repeatMode ?? 'none'}; status=${queue?.dispatcher?.status ?? 'none'}`);
}

export async function withQueueTask(queue, task) {
  const entry = queue.tasksQueue.acquire();
  await entry.getTask();
  try {
    if (queue.deleted) throw new LibraryError('Hàng chờ đã bị đóng. Hãy thử lại.');
    return await task();
  } finally {
    queue.tasksQueue.release();
    scheduleListSave(queue);
  }
}

export async function getGuildQueue(guild, voiceChannel) {
  const player = getPlayer();
  if (!player || !voiceChannel?.isVoiceBased()) {
    throw new LibraryError('Bạn cần vào kênh thoại trước khi phát nhạc.');
  }

  let queue = player.nodes.get(guild.id);
  if (!queue) {
    queue = player.nodes.create(guild, {
      leaveOnEnd: false,
      leaveOnStop: false,
      leaveOnEmpty: false,
      pauseOnEmpty: false,
      repeatMode: QueueRepeatMode.OFF,
      maxSize: MAX_QUEUE_TRACKS,
      maxHistorySize: MAX_QUEUE_TRACKS,
      onBeforeCreateStream: async (track) => openedStreams.get(track),
      metadata: { guildId: guild.id },
    });
    managePlayback(queue);
  }

  return withQueueTask(queue, async () => {
    const connection = getGuildVoiceConnection(guild.id);
    if (connection && connection.joinConfig.channelId !== voiceChannel.id) {
      throw new LibraryError('Bạn cần ở cùng kênh thoại với bot.');
    }

    if (!queue.dispatcher) {
      await createDispatcher(queue, voiceChannel);
    } else {
      moveQueueToConnection(queue, await joinChannel(voiceChannel), voiceChannel);
    }
    attachDispatcherDiagnostics(queue);
    return queue;
  });
}

export function getExistingGuildQueue(guildId, voiceChannel) {
  const queue = getPlayer()?.nodes.get(guildId);
  if (!queue?.channel) return null;

  if (queue.channel.id !== voiceChannel.id) {
    throw new LibraryError('Bạn cần ở cùng kênh thoại với bot.');
  }
  return queue;
}

// Resolves to true when the added tracks start right away instead of waiting in the queue. A new
// list can start from a later song; the ones before it count as played. `replace` makes the tracks
// a new list even while another one is playing.
export async function enqueueTracks(queue, tracks, startIndex = 0, { replace = false } = {}) {
  return withQueueTask(queue, async () => {
    if (replace) {
      queue.tracks.clear();
      if (queue.currentTrack) cutCurrentTrack(queue);
    }
    if (queue.tracks.size + tracks.length > MAX_QUEUE_TRACKS) {
      throw new LibraryError(`Hàng chờ còn chỗ cho ${MAX_QUEUE_TRACKS - queue.tracks.size} bài. Hãy bớt bài đang chờ hoặc chọn playlist nhỏ hơn.`);
    }
    const startsNow = replace || (!queue.currentTrack && !queue.isPlaying());
    const isNewList = startsNow && !queue.tracks.size;
    if (isNewList) startNewList(queue);
    appendToList(queue, tracks);
    if (isNewList) fileAsPlayed(queue, queue.tracks.store.splice(0, startIndex));
    if (startsNow) startPlayback(queue);
    debugQueue(queue, 'AFTER ADD');
    return startsNow;
  });
}

// Discord asks for five silent packets before audio pauses. Without them the listener's app treats the
// next song as late audio, so it stutters and then speeds up.
function sendSilence({ audioPlayer, voiceConnection }) {
  if (audioPlayer.state.status !== AudioPlayerStatus.Playing) return;
  for (let frame = 0; frame < 5; frame += 1) voiceConnection?.playOpusPacket(SILENCE_FRAME);
}

function cutCurrentTrack(queue) {
  if (queue.repeatMode === QueueRepeatMode.TRACK) queue.setRepeatMode(QueueRepeatMode.OFF);
  const { currentTrack } = queue;
  // During a transition discord-player does not choose the next song itself.
  queue.setTransitioning(true);
  sendSilence(queue.dispatcher);
  queue.dispatcher.audioPlayer.stop(true);
  queue.setTransitioning(false);
  queue.__current = null;
  return currentTrack;
}

// Skips `count` songs including the current one, and returns the song that starts instead.
export function skipTracks(queue, count) {
  const passed = queue.tracks.store.splice(0, count - 1);
  fileAsPlayed(queue, [cutCurrentTrack(queue), ...passed]);
  startPlayback(queue);
  return queue.currentTrack;
}

export function playPrevious(queue) {
  const previous = queue.history.tracks.dispatch() ?? (isLoopingList(queue) ? queue.tracks.store.pop() : null);
  if (!previous) return null;
  const current = cutCurrentTrack(queue);
  queue.tracks.store.unshift(previous, ...(current ? [current] : []));
  startPlayback(queue);
  return previous;
}

export function resetQueueState(guildId) {
  const queue = getPlayer()?.nodes.get(guildId);
  if (!queue?.dispatcher || queue.deleted) return;

  // Abandons a song that is still loading, which stop() alone would let start afterwards.
  latestRequests.delete(queue);
  queue.setRepeatMode(QueueRepeatMode.OFF);
  queue.node.stop();
  if (!queue.isPlaying()) queue.__current = null;
  void forgetList(guildId);
}

export function deleteQueue(guildId) {
  void forgetList(guildId);
  getPlayer()?.nodes.get(guildId)?.delete();
}

export function toDisplayDuration(duration) {
  if (typeof duration === 'number' && Number.isFinite(duration)) {
    const totalSeconds = Math.max(0, Math.floor(duration / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const units = hours > 0 ? [hours, minutes, seconds] : [minutes, seconds];
    return units.map((value) => String(value).padStart(2, '0')).join(':');
  }

  return duration || 'N/A';
}
