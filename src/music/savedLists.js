import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GuildQueueEvent } from 'discord-player';
import { trackNumber, wholeList } from './trackList.js';
import { logger } from '../utils/logger.js';

const DEFAULT_FILE = fileURLToPath(new URL('../../data/saved-lists.json', import.meta.url));
const SAVE_DELAY_MS = 1_000;

// Nothing is read or written until enableListSaving() runs, so tests never touch the bot's file.
let file = null;
let savedLists = new Map();
let lastWrite = Promise.resolve();
const timers = new Map();

function describeTrack(track) {
  const { title, author, duration } = track.raw;
  const { youtubeId, libraryFile } = track.metadata;
  return youtubeId ? { youtubeId, title, author, duration } : { libraryFile };
}

function describeList(queue) {
  const next = queue.currentTrack ?? queue.tracks.at(0);
  if (!next) return null;

  const list = wholeList(queue);
  return {
    guildId: queue.guild.id,
    voiceChannelId: queue.channel?.id ?? null,
    textChannelId: queue.metadata.textChannelId ?? null,
    requestedById: next.requestedBy?.id ?? null,
    position: list.findIndex((track) => trackNumber(track) === trackNumber(next)),
    quickRestarts: queue.metadata.quickRestarts ?? 0,
    tracks: list.map(describeTrack),
  };
}

function writeLists() {
  const target = file;
  const contents = JSON.stringify([...savedLists.values()]);
  lastWrite = lastWrite.then(async () => {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(`${target}.tmp`, contents, 'utf8');
    await rename(`${target}.tmp`, target);
  }).catch((error) => {
    logger.error(`[SavedLists] Could not save the playing list: ${error.message}`);
  });
  return lastWrite;
}

export function saveList(queue) {
  clearTimeout(timers.get(queue.guild.id));
  timers.delete(queue.guild.id);
  // A queue is also deleted while the bot shuts down, which must not lose the list.
  if (!file || queue.deleted) return lastWrite;

  const list = describeList(queue);
  if (list) savedLists.set(list.guildId, list);
  else if (!savedLists.delete(queue.guild.id)) return lastWrite;
  return writeLists();
}

export function scheduleListSave(queue) {
  if (!file) return;
  clearTimeout(timers.get(queue.guild.id));
  timers.set(queue.guild.id, setTimeout(() => void saveList(queue), SAVE_DELAY_MS));
}

export function forgetList(guildId) {
  clearTimeout(timers.get(guildId));
  timers.delete(guildId);
  return file && savedLists.delete(guildId) ? writeLists() : lastWrite;
}

// Returns the lists that were playing when the bot last stopped.
export async function enableListSaving(player, target = DEFAULT_FILE) {
  let lists = [];
  try {
    lists = JSON.parse(await readFile(target, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') logger.error(`[SavedLists] Could not read saved lists: ${error.message}`);
  }
  if (!Array.isArray(lists)) lists = [];
  lists = lists.filter((list) => typeof list?.guildId === 'string' && Array.isArray(list.tracks));

  savedLists = new Map(lists.map((list) => [list.guildId, list]));
  file = target;
  player.events.on(GuildQueueEvent.PlayerStart, scheduleListSave);
  player.events.on(GuildQueueEvent.EmptyQueue, scheduleListSave);
  return lists;
}
