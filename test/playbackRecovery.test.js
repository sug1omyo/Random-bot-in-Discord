import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { getVoiceConnection, VoiceConnectionStatus } from '@discordjs/voice';
import { ChannelType, Client, Collection, GatewayIntentBits, PermissionsBitField } from 'discord.js';
import { GuildQueueEvent, QueueRepeatMode } from 'discord-player';
import { buildQueueEmbeds } from '../src/commands/queue.js';
import { execute as skip } from '../src/commands/skip.js';
import { execute as stop } from '../src/commands/stop.js';
import { findLibraryTracks } from '../src/music/localLibrary.js';
import {
  deleteQueue, enqueueTracks, getGuildQueue, playPrevious, skipTracks,
} from '../src/music/musicManager.js';
import { initializePlayer } from '../src/music/player.js';
import { resumeSavedLists } from '../src/music/resumeLists.js';
import { enableListSaving, forgetList, saveList } from '../src/music/savedLists.js';
import {
  listTotal, moveWaiting, removeWaiting, setLoopMode, shuffleWaiting, trackNumber, wholeList,
} from '../src/music/trackList.js';
import { joinChannel, leaveVoice } from '../src/voice/voiceManager.js';

const guild = { id: '123456789012345678', name: 'Test' };
const createChannel = (id) => ({
  id,
  name: id,
  guild,
  type: ChannelType.GuildVoice,
  isVoiceBased: () => true,
  permissionsFor: () => new PermissionsBitField(PermissionsBitField.All),
  members: new Collection(),
});
const first = createChannel('123456789012345679');
const second = createChannel('123456789012345680');
const channels = new Collection([[first.id, first], [second.id, second]]);
const botMember = { id: '99' };
let botChannelId = null;
let audioPackets = 0;
let directory;
let player;
let client;
let queue;
let starts;

function silentWave(seconds) {
  const bytes = 96_000 * seconds;
  const wave = Buffer.alloc(44 + bytes);
  wave.write('RIFF');
  wave.writeUInt32LE(36 + bytes, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(48_000, 24);
  wave.writeUInt32LE(96_000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(bytes, 40);
  return wave;
}

const createNetworking = () => Object.assign(new EventEmitter(), {
  state: {},
  prepareAudioPacket: (packet) => packet,
  dispatchAudio: () => { audioPackets += 1; return true; },
  setSpeaking() {},
  destroy() {},
});

function interactionFor(channel) {
  const voiceStates = { cache: new Map([['1', { channelId: channel.id, channel }]]) };
  return {
    guild: { channels: guild.channels, voiceStates },
    guildId: guild.id,
    user: { id: '1' },
    inGuild: () => true,
    options: { getInteger: () => null },
    async deferReply() {},
    async reply() {},
    async editReply() {},
  };
}

async function waitFor(condition, message) {
  for (let elapsed = 0; elapsed < 5000; elapsed += 20) {
    if (condition()) return;
    await sleep(20);
  }
  assert.fail(message);
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'oi-cai-recovery-'));
  process.env.MUSIC_LIBRARY_DIR = directory;
  client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  Object.assign(guild, {
    members: { me: botMember },
    channels: { cache: channels, fetch: async (id) => channels.get(id) },
    voiceAdapterCreator: () => ({
      destroy() {},
      // Answers like the Discord gateway: report the bot's new channel, then make voice ready.
      sendPayload({ d }) {
        setImmediate(() => {
          const oldState = { guild, channelId: botChannelId, member: botMember };
          botChannelId = d.channel_id;
          client.emit('voiceStateUpdate', oldState, { guild, channelId: botChannelId, member: botMember });
          const connection = getVoiceConnection(guild.id);
          if (connection && botChannelId) {
            connection.state = {
              ...connection.state,
              status: VoiceConnectionStatus.Ready,
              networking: createNetworking(),
            };
          }
        });
        return true;
      },
    }),
  });
  client.guilds.resolve = () => guild;
  client.guilds.cache.set(guild.id, guild);
  client.guilds.resolveId = (value) => value?.id ?? value;
  client.channels.resolve = (value) => channels.get(value?.id ?? value);
  for (const [id, channel] of channels) client.channels.cache.set(id, channel);
  player = await initializePlayer(client);
  player.events.on(GuildQueueEvent.PlayerStart, (_, track) => starts.push(track.title));
});

beforeEach(async () => {
  starts = [];
  await Promise.all(['A', 'B', 'C'].map((name) => writeFile(join(directory, `${name}.wav`), silentWave(3))));
  queue = await getGuildQueue(guild, first);
  await enqueueTracks(queue, (await findLibraryTracks('.', player)).tracks);
  await waitFor(() => queue.dispatcher.isPlaying(), 'first track should start');
});

afterEach(() => {
  leaveVoice(guild.id);
  deleteQueue(guild.id);
});

after(async () => {
  await player.destroy();
  await forgetList(guild.id);
  await rm(directory, { recursive: true, force: true });
});

test('skip and stop work while playback is paused', async () => {
  queue.node.pause();
  await skip(interactionFor(first));
  await waitFor(() => starts.length === 2, 'skip should start the next track');
  assert.deepEqual(starts, ['A', 'B']);

  queue.node.pause();
  await stop(interactionFor(first));
  await waitFor(() => !queue.currentTrack, 'stop should clear the current track');
  assert.equal(queue.tracks.size, 0);

  await enqueueTracks(queue, (await findLibraryTracks('C', player)).tracks);
  await waitFor(() => starts.at(-1) === 'C', 'new tracks should play after stop');
});

test('a new voice connection keeps the playlist and resumes the same song', async () => {
  const oldConnection = getVoiceConnection(guild.id);
  await joinChannel(second);
  assert.notEqual(getVoiceConnection(guild.id), oldConnection);

  const packets = audioPackets;
  await waitFor(() => audioPackets > packets + 10, 'audio should reach the new connection');
  assert.equal(queue.deleted, false);
  assert.equal(queue.channel.id, second.id);
  assert.equal(queue.currentTrack.title, 'A');
  assert.equal(queue.tracks.size, 2);
  assert.deepEqual(starts, ['A']);
});

test('tracks added after the last song fails to open still play', async () => {
  await rm(join(directory, 'B.wav'));
  await rm(join(directory, 'C.wav'));
  queue.node.skip();
  await waitFor(() => !queue.currentTrack && !queue.tracks.size, 'failed tracks should leave the queue');

  await enqueueTracks(queue, (await findLibraryTracks('A', player)).tracks);
  await waitFor(() => starts.length === 2, 'the added track should play');
  assert.deepEqual(starts, ['A', 'A']);
});

const currentNumber = () => trackNumber(queue.currentTrack);
const waitingNumbers = () => queue.tracks.toArray().map(trackNumber);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

async function playList(size, startIndex) {
  await stop(interactionFor(first));
  await waitFor(() => !queue.currentTrack, 'the old list should stop');
  const entries = range(1, size).map((number) => `${'ABC'[number % 3]}.wav`);
  await writeFile(join(directory, 'list.m3u8'), entries.join('\n'));
  await enqueueTracks(queue, (await findLibraryTracks('list.m3u8', player)).tracks, startIndex);
}

test('skipping any number of songs keeps every song and its number', async () => {
  await playList(40, 0);
  for (const [count, expected] of [[1, 2], [2, 4], [10, 14], [20, 34]]) {
    assert.equal(trackNumber(skipTracks(queue, count)), expected);
    assert.equal(listTotal(queue), 40);
    assert.deepEqual(wholeList(queue).map(trackNumber), range(1, 40));
  }
  await waitFor(() => queue.dispatcher.isPlaying(), 'the last requested song should play');
  assert.equal(currentNumber(), 34);
  assert.deepEqual(waitingNumbers(), range(35, 40));

  playPrevious(queue);
  assert.equal(currentNumber(), 33);
  assert.deepEqual(waitingNumbers(), range(34, 40));

  assert.equal(skipTracks(queue, 8), null);
  assert.equal(trackNumber(playPrevious(queue)), 40);
});

test('a linked song replaces the playing list and starts at its own number', async () => {
  await playList(5, 0);
  await waitFor(() => queue.dispatcher.isPlaying(), 'the first list should play');
  setLoopMode(queue, QueueRepeatMode.QUEUE);
  const { tracks } = await findLibraryTracks('list.m3u8', player);
  const list = [...tracks, ...(await findLibraryTracks('list.m3u8', player)).tracks];
  const startedBefore = starts.length;

  assert.equal(await enqueueTracks(queue, list, 7, { replace: true }), true);
  await waitFor(() => starts.length > startedBefore, 'the linked song should start');
  assert.equal(queue.currentTrack, list[7]);
  assert.equal(currentNumber(), 8);
  assert.equal(listTotal(queue), 10);
  assert.deepEqual(wholeList(queue), list);
  assert.deepEqual(waitingNumbers(), [9, 10, ...range(1, 7)]);
  assert.equal(starts.length, startedBefore + 1);
});

const lines = (from, count) => buildQueueEmbeds(queue, { from, count })
  .flatMap((embed) => embed.data.description.split('\n'))
  .map((line) => Number(line.match(/(\d+)\\\./)[1]));

test('/queue lists 20 songs from the current one in their original order', async () => {
  await playList(40, 11);
  assert.equal(currentNumber(), 12);
  assert.deepEqual(lines(null), range(12, 31));
  assert.deepEqual(lines(1), range(12, 31), 'from:1 is the playing song');
  assert.deepEqual(lines(21), range(32, 40));
  assert.match(buildQueueEmbeds(queue)[0].data.footer.text, /from:21/);
  assert.deepEqual(lines(null, 5), range(12, 16));
  assert.deepEqual(lines(1, 300), range(12, 40));
  assert.deepEqual(buildQueueEmbeds(queue, { from: 30 }), []);
  assert.match(buildQueueEmbeds(queue)[0].data.title, /12\/40/);
});

test('/queue splits long lists over messages without losing a song', async () => {
  await playList(331, 0);
  for (const track of wholeList(queue)) track.title = '長'.repeat(200);
  const embeds = buildQueueEmbeds(queue, { count: 300 });
  assert.ok(embeds.length > 1);
  assert.ok(embeds.every((embed) => embed.data.description.length <= 4096));
  assert.deepEqual(lines(null, 300), range(1, 300));
  assert.equal(embeds.filter((embed) => embed.data.title).length, 1);
  assert.match(embeds.at(-1).data.footer.text, /from:301/);
});

test('looping the list repeats all of it, and turning it off restores the order', async () => {
  await playList(40, 31);
  setLoopMode(queue, QueueRepeatMode.QUEUE);
  assert.deepEqual(waitingNumbers(), [...range(33, 40), ...range(1, 31)]);
  assert.deepEqual(lines(null), [...range(32, 40), ...range(1, 11)]);
  assert.equal(trackNumber(skipTracks(queue, 10)), 2);
  assert.equal(trackNumber(playPrevious(queue)), 1);
  assert.equal(trackNumber(playPrevious(queue)), 40);
  setLoopMode(queue, QueueRepeatMode.OFF);
  assert.deepEqual(waitingNumbers(), []);
  assert.deepEqual(wholeList(queue).map(trackNumber), range(1, 40));
});

test('editing waiting songs renumbers them in playing order', async () => {
  await playList(40, 4);
  const [sixth, seventh] = queue.tracks.toArray();
  moveWaiting(queue, 6, 7);
  assert.deepEqual([trackNumber(seventh), trackNumber(sixth)], [6, 7]);
  assert.equal(removeWaiting(queue, 6), seventh);
  assert.equal(removeWaiting(queue, 3), null);
  assert.equal(listTotal(queue), 39);
  shuffleWaiting(queue);
  assert.equal(currentNumber(), 5);
  assert.deepEqual(waitingNumbers(), range(6, 39));
});

test('a restarted bot continues the saved list, and /stop forgets it', async () => {
  const file = join(directory, 'saved', 'lists.json');
  const readLists = async () => JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(await enableListSaving(player, file), []);

  await playList(40, 11);
  skipTracks(queue, 5);
  setLoopMode(queue, QueueRepeatMode.QUEUE);
  await saveList(queue);
  const lists = await readLists();
  assert.equal(lists[0].tracks.length, 40);

  deleteQueue(guild.id);
  leaveVoice(guild.id);
  await resumeSavedLists(client, lists);
  queue = player.nodes.get(guild.id);
  assert.equal(currentNumber(), 17);
  assert.deepEqual(waitingNumbers(), range(18, 40));
  assert.deepEqual(wholeList(queue).map(trackNumber), range(1, 40));
  assert.equal(queue.repeatMode, QueueRepeatMode.OFF);
  await waitFor(() => queue.dispatcher.isPlaying(), 'the resumed song should play');
  assert.equal((await readLists())[0].position, 16);

  await stop(interactionFor(first));
  await waitFor(() => !queue.currentTrack, 'stop should end the list');
  await saveList(queue);
  assert.deepEqual(await readLists(), []);
});
