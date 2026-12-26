import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GuildQueueEvent, QueueRepeatMode } from 'discord-player';
import {
  buildNowPlayingEmbed,
  endNowPlayingSession,
  getNowPlayingConfig,
  initializeNowPlayingNotifier,
  markNowPlayingSessionStopped,
  refreshNowPlayingNotification,
  setNowPlayingSessionChannel,
  shutdownNowPlayingNotifier,
} from '../src/music/nowPlayingNotifier.js';

class FakeEvents {
  handlers = new Map();

  on(event, handler) {
    this.handlers.set(event, handler);
  }

  off(event, handler) {
    if (this.handlers.get(event) === handler) {
      this.handlers.delete(event);
    }
  }

  emit(event, ...args) {
    return this.handlers.get(event)?.(...args);
  }
}

class FakeMessage {
  constructor(channel, id, options, authorId) {
    this.channel = channel;
    this.id = id;
    this.author = { id: authorId };
    this.embeds = options.embeds.map((embed) => embed.toJSON());
  }

  async edit(options) {
    this.embeds = options.embeds.map((embed) => embed.toJSON());
    return this;
  }

  async delete() {
    this.channel.messages.store.delete(this.id);
  }
}

class FakeChannel {
  constructor(id, guildId, authorId) {
    this.id = id;
    this.guildId = guildId;
    this.authorId = authorId;
    this.messages = {
      store: new Map(),
      fetch: async (messageId) => {
        const message = this.messages.store.get(messageId);
        if (!message) {
          throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        }
        return message;
      },
    };
    this.send = async (options) => {
      if (this.sendError) {
        throw this.sendError;
      }
      const id = String(this.messages.store.size + 1);
      const message = new FakeMessage(this, id, options, this.authorId);
      this.messages.store.set(id, message);
      return message;
    };
  }

  isTextBased() {
    return true;
  }
}

async function createFixture(t, envOverrides = {}) {
  const envNames = [
    'NOW_PLAYING_NOTIFICATION_ENABLED',
    'NOW_PLAYING_CHANNEL_ID',
    'NOW_PLAYING_SHOW_THUMBNAIL',
    'NOW_PLAYING_SHOW_REQUESTER',
    'NOW_PLAYING_SHOW_QUEUE_COUNT',
    'NOW_PLAYING_DELETE_ON_EMPTY',
    'NOW_PLAYING_DELETE_ON_STOP',
    'NOW_PLAYING_DELETE_ON_LEAVE',
  ];
  const previousEnv = new Map(envNames.map((name) => [name, process.env[name]]));
  for (const name of envNames) {
    delete process.env[name];
  }
  Object.assign(process.env, envOverrides);

  const tempDir = await mkdtemp(join(tmpdir(), 'now-playing-notifier-'));
  const storeFile = join(tempDir, 'now-playing-messages.json');
  const events = new FakeEvents();
  const channel = new FakeChannel('text-1', 'guild-1', 'bot-1');
  const channels = new Map([[channel.id, channel]]);
  const guild = {
    id: 'guild-1',
    channels: {
      fetch: async (channelId) => {
        const result = channels.get(channelId);
        if (!result) {
          throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
        }
        return result;
      },
    },
  };
  const client = {
    user: { id: 'bot-1' },
    channels: {
      fetch: async (channelId) => channels.get(channelId) ?? null,
    },
  };
  const player = { events };
  const queue = {
    guild,
    currentTrack: null,
    tracks: { size: 0 },
    repeatMode: QueueRepeatMode.OFF,
    node: { isPaused: () => false },
  };

  await initializeNowPlayingNotifier(player, client, { storeFile });
  setNowPlayingSessionChannel('guild-1', channel);
  t.after(async () => {
    await shutdownNowPlayingNotifier();
    for (const [name, value] of previousEnv) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    await rm(tempDir, { recursive: true, force: true });
  });
  return { channel, channels, client, events, guild, player, queue, storeFile };
}

function createTrack(id, title = id) {
  return {
    id,
    title,
    author: 'Artist',
    url: `https://www.youtube.com/watch?v=${id}`,
    thumbnail: `https://img.youtube.com/${id}.jpg`,
    source: 'youtube',
    durationMS: 7_200_000,
    requestedBy: { username: 'listener' },
  };
}

async function startTrack(events, queue, track) {
  queue.currentTrack = track;
  return events.emit(GuildQueueEvent.PlayerStart, queue, track);
}

test('notification config defaults on and embeds omit absent metadata', () => {
  assert.deepEqual(getNowPlayingConfig({}), {
    enabled: true,
    channelId: '',
    showThumbnail: true,
    showRequester: true,
    showQueueCount: true,
    deleteOnEmpty: true,
    deleteOnStop: true,
    deleteOnLeave: true,
  });

  const embed = buildNowPlayingEmbed(
    { tracks: { size: 49 }, repeatMode: QueueRepeatMode.OFF },
    { title: 'Untitled', durationMS: 7_200_000 },
  ).toJSON();
  const rendered = JSON.stringify(embed);
  assert.ok(!rendered.includes('undefined'));
  assert.ok(!rendered.includes('null'));
  assert.equal(embed.fields.find((field) => field.name === 'Duration').value, '02:00:00');
  assert.equal(embed.fields.find((field) => field.name === 'Remaining tracks').value, '49');
  assert.equal(embed.fields.find((field) => field.name === 'Loop').value, 'OFF');
});

test('natural transitions and rapid advanced skips keep one notification for the actual track', async (t) => {
  const { channel, events, queue, storeFile } = await createFixture(t);
  const trackA = createTrack('A');
  await startTrack(events, queue, trackA);
  assert.equal(channel.messages.store.size, 1);
  const persisted = JSON.parse(await readFile(storeFile, 'utf8'));
  assert.deepEqual(Object.keys(persisted[0]).sort(), ['channelId', 'guildId', 'messageId']);

  queue.tracks.size = 2;
  queue.currentTrack = trackA;
  assert.equal(channel.messages.store.size, 1);

  const trackB = createTrack('B');
  await startTrack(events, queue, trackB);
  assert.equal(channel.messages.store.size, 1);
  assert.match(channel.messages.store.values().next().value.embeds[0].description, /B/);

  const trackC = createTrack('C');
  const trackD = createTrack('D');
  const trackE = createTrack('E');
  queue.currentTrack = trackC;
  const pendingC = events.emit(GuildQueueEvent.PlayerStart, queue, trackC);
  queue.currentTrack = trackD;
  const pendingD = events.emit(GuildQueueEvent.PlayerStart, queue, trackD);
  queue.currentTrack = trackE;
  const pendingE = events.emit(GuildQueueEvent.PlayerStart, queue, trackE);
  await Promise.all([pendingC, pendingD, pendingE]);

  assert.equal(channel.messages.store.size, 1);
  assert.match(channel.messages.store.values().next().value.embeds[0].description, /E/);
});

test('pause, resume and loop-track restarts edit instead of duplicating', async (t) => {
  const { channel, events, queue } = await createFixture(t);
  const track = createTrack('looped');
  await startTrack(events, queue, track);
  const message = channel.messages.store.values().next().value;

  await events.emit(GuildQueueEvent.PlayerPause, queue);
  assert.equal(message.embeds[0].title, '⏸️ NOW PAUSED');
  await events.emit(GuildQueueEvent.PlayerResume, queue);
  assert.equal(message.embeds[0].title, '🎵 NOW PLAYING');

  queue.repeatMode = QueueRepeatMode.TRACK;
  await startTrack(events, queue, track);
  assert.equal(channel.messages.store.size, 1);
  assert.equal(message.embeds[0].fields.find((field) => field.name === 'Loop').value, 'Track');

  queue.repeatMode = QueueRepeatMode.QUEUE;
  await refreshNowPlayingNotification(queue);
  assert.equal(message.embeds[0].fields.find((field) => field.name === 'Loop').value, 'Queue');
  queue.repeatMode = QueueRepeatMode.OFF;
  await refreshNowPlayingNotification(queue);
  assert.equal(message.embeds[0].fields.find((field) => field.name === 'Loop').value, 'OFF');
});

test('empty queue deletes the message and restart clears persisted notifier messages', async (t) => {
  const { channel, events, player, client, queue, storeFile } = await createFixture(t);
  await startTrack(events, queue, createTrack('A'));
  assert.equal(channel.messages.store.size, 1);

  await events.emit(GuildQueueEvent.EmptyQueue, queue);
  assert.equal(channel.messages.store.size, 0);

  setNowPlayingSessionChannel('guild-1', channel);
  await startTrack(events, queue, createTrack('B'));
  assert.equal(channel.messages.store.size, 1);
  await shutdownNowPlayingNotifier();
  await initializeNowPlayingNotifier(player, client, { storeFile });
  assert.equal(channel.messages.store.size, 0);
});

test('manually deleted messages are replaced on the next track and send permission errors do not escape', async (t) => {
  const { channel, events, queue } = await createFixture(t);
  await startTrack(events, queue, createTrack('A'));
  const oldMessage = channel.messages.store.values().next().value;
  await oldMessage.delete();

  await startTrack(events, queue, createTrack('B'));
  assert.equal(channel.messages.store.size, 1);
  assert.match(channel.messages.store.values().next().value.embeds[0].description, /B/);

  channel.sendError = Object.assign(new Error('Missing permissions'), { code: 50013 });
  await assert.doesNotReject(startTrack(events, queue, createTrack('C')));
  assert.equal(channel.messages.store.size, 0);
});

test('delete-on-stop configuration can be disabled without an EmptyQueue race', async (t) => {
  const { channel, events, queue } = await createFixture(t, {
    NOW_PLAYING_DELETE_ON_STOP: 'false',
  });
  await startTrack(events, queue, createTrack('A'));
  markNowPlayingSessionStopped('guild-1');
  await endNowPlayingSession('guild-1', 'stop');
  await events.emit(GuildQueueEvent.EmptyQueue, queue);
  assert.equal(channel.messages.store.size, 1);
});

test('stop and leave session cleanup remove active notifications by default', async (t) => {
  const { channel, events, queue } = await createFixture(t);
  await startTrack(events, queue, createTrack('A'));
  markNowPlayingSessionStopped('guild-1');
  await endNowPlayingSession('guild-1', 'stop');
  assert.equal(channel.messages.store.size, 0);

  setNowPlayingSessionChannel('guild-1', channel);
  await startTrack(events, queue, createTrack('B'));
  markNowPlayingSessionStopped('guild-1');
  await endNowPlayingSession('guild-1', 'leave');
  assert.equal(channel.messages.store.size, 0);

  setNowPlayingSessionChannel('guild-1', channel);
  await startTrack(events, queue, createTrack('C'));
  await events.emit(GuildQueueEvent.QueueDelete, queue);
  assert.equal(channel.messages.store.size, 0);
});

test('configured channels from another guild are rejected without sending there', async (t) => {
  const { channel, channels, events, queue } = await createFixture(t, {
    NOW_PLAYING_CHANNEL_ID: 'text-2',
  });
  channels.set('text-2', new FakeChannel('text-2', 'guild-2', 'bot-1'));
  await startTrack(events, queue, createTrack('A'));
  assert.equal(channel.messages.store.size, 0);
  assert.equal(channels.get('text-2').messages.store.size, 0);
});
