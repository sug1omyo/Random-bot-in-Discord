import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAudioPlayer, NoSubscriberBehavior, VoiceConnectionStatus } from '@discordjs/voice';
import { Client, GatewayIntentBits } from 'discord.js';
import { GuildQueueEvent, Player, QueueRepeatMode } from 'discord-player';
import { findLibraryTracks, getLibraryDuration, openLibraryStream } from '../src/music/localLibrary.js';
import { enqueueTracks } from '../src/music/musicManager.js';

function silentWave() {
  const wave = Buffer.alloc(44 + 19_200);
  wave.write('RIFF');
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(48_000, 24);
  wave.writeUInt32LE(96_000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  return wave;
}

async function createLibrary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'oi-cai-library-'));
  const oldValue = process.env.MUSIC_LIBRARY_DIR;
  process.env.MUSIC_LIBRARY_DIR = join(directory, 'library');
  t.after(async () => {
    if (oldValue === undefined) delete process.env.MUSIC_LIBRARY_DIR;
    else process.env.MUSIC_LIBRARY_DIR = oldValue;
    await rm(directory, { recursive: true });
  });
  await mkdir(join(process.env.MUSIC_LIBRARY_DIR, 'Album'), { recursive: true });
  await Promise.all([
    writeFile(join(process.env.MUSIC_LIBRARY_DIR, 'Album', '02.wav'), silentWave()),
    writeFile(join(process.env.MUSIC_LIBRARY_DIR, 'Album', '10.wav'), silentWave()),
    writeFile(join(directory, 'outside.wav'), silentWave()),
  ]);
  return process.env.MUSIC_LIBRARY_DIR;
}

test('large M3U playlists preserve order and repeats and skip invalid paths', async (t) => {
  const directory = await createLibrary(t);
  const tracks = Array.from({ length: 1500 }, (_, index) => index % 2 ? 'Album\\02.wav' : 'Album/10.wav');
  await writeFile(join(directory, 'Danh sách.m3u8'), [
    '\uFEFF#EXTM3U', ...tracks, '../outside.wav', 'https://example.invalid/audio.wav', 'missing.wav',
  ].join('\r\n'));

  const playlist = await findLibraryTracks('danh sách');
  assert.equal(playlist.tracks.length, 1500);
  assert.deepEqual(playlist.tracks.slice(0, 4).map((track) => track.title), ['10', '02', '10', '02']);
  assert.equal(playlist.skipped, 3);
  assert.deepEqual((await findLibraryTracks('Album')).tracks.map((track) => track.title), ['02', '10']);
  await assert.rejects(findLibraryTracks('../outside.wav'), /trong thư viện/);
});

test('FFmpeg playback advances automatically and leaves voice connected', { timeout: 10_000 }, async (t) => {
  await createLibrary(t);
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  const player = new Player(client, { lagMonitor: 0 });
  t.after(() => player.destroy());

  const guild = { id: '123456789012345678', name: 'Test' };
  const channel = { id: '123456789012345679', guild, isVoiceBased: () => true };
  client.guilds.cache.set(guild.id, guild);
  client.channels.cache.set(channel.id, channel);

  const voice = Object.assign(new EventEmitter(), {
    state: { status: VoiceConnectionStatus.Ready },
    subscribe() {},
    destroy() { this.state.status = VoiceConnectionStatus.Destroyed; },
  });
  player.voiceUtils.join = async () => voice;
  const audioPlayer = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
  const queue = player.nodes.create(guild.id, {
    onBeforeCreateStream: openLibraryStream,
    repeatMode: QueueRepeatMode.OFF,
    leaveOnEnd: false,
  });
  await queue.connect(channel.id, { audioPlayer });
  const starts = [];
  player.events.on(GuildQueueEvent.PlayerStart, (_, track) => starts.push(track.title));
  player.events.on(GuildQueueEvent.PlayerError, (_, error) => assert.fail(error));
  const finished = once(player.events, GuildQueueEvent.EmptyQueue, { signal: AbortSignal.timeout(8000) });

  const { tracks } = await findLibraryTracks('Album', player);
  assert.equal(await getLibraryDuration(tracks[0]), 200);
  await enqueueTracks(queue, tracks);
  await finished;

  assert.deepEqual(starts, ['02', '10']);
  assert.equal(queue.tracks.size, 0);
  assert.equal(voice.state.status, VoiceConnectionStatus.Ready);
});
