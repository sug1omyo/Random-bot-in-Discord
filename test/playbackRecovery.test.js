import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { getVoiceConnection, VoiceConnectionStatus } from '@discordjs/voice';
import { ChannelType, Client, Collection, GatewayIntentBits, PermissionsBitField } from 'discord.js';
import { GuildQueueEvent } from 'discord-player';
import { execute as skip } from '../src/commands/skip.js';
import { execute as stop } from '../src/commands/stop.js';
import { findLibraryTracks } from '../src/music/localLibrary.js';
import { deleteQueue, enqueueTracks, getGuildQueue } from '../src/music/musicManager.js';
import { initializePlayer } from '../src/music/player.js';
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
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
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
