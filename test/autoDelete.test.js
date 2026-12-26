import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageFlags } from 'discord.js';
import {
  createAutoDeleteInteraction,
  getAutoDeleteConfig,
  initializeAutoDelete,
  normalizeResponseOptions,
  shutdownAutoDelete,
} from '../src/utils/autoDelete.js';

test('auto-delete configuration uses requested safe defaults', () => {
  assert.deepEqual(getAutoDeleteConfig({}), {
    enabled: true,
    responseMode: 'private',
    publicDelayMs: 3_600_000,
    ephemeralDelayMs: 840_000,
  });
});

test('auto-delete configuration reads public mode and explicit delays', () => {
  assert.deepEqual(getAutoDeleteConfig({
    AUTO_DELETE_ENABLED: 'false',
    AUTO_DELETE_RESPONSE_MODE: 'public',
    AUTO_DELETE_DELAY_MS: '10000',
    AUTO_DELETE_EPHEMERAL_DELAY_MS: '5000',
  }), {
    enabled: false,
    responseMode: 'public',
    publicDelayMs: 10_000,
    ephemeralDelayMs: 5_000,
  });
});

test('private response mode makes string and object replies ephemeral', () => {
  const stringReply = normalizeResponseOptions('private response', 'private');
  const objectReply = normalizeResponseOptions({
    content: 'private response',
    flags: MessageFlags.SuppressNotifications,
  }, 'private');

  assert.equal(stringReply.content, 'private response');
  assert.ok((stringReply.flags & MessageFlags.Ephemeral) !== 0);
  assert.ok((objectReply.flags & MessageFlags.Ephemeral) !== 0);
  assert.ok((objectReply.flags & MessageFlags.SuppressNotifications) !== 0);
});

test('public response mode removes the ephemeral flag', () => {
  const options = normalizeResponseOptions({
    content: 'public response',
    flags: MessageFlags.Ephemeral | MessageFlags.SuppressNotifications,
    ephemeral: true,
  }, 'public');

  assert.equal(options.content, 'public response');
  assert.equal(options.ephemeral, undefined);
  assert.ok((options.flags & MessageFlags.Ephemeral) === 0);
  assert.ok((options.flags & MessageFlags.SuppressNotifications) !== 0);
});

test('deferred ephemeral replies schedule only after edit and follow-ups are tracked', async () => {
  const keys = [
    'AUTO_DELETE_ENABLED',
    'AUTO_DELETE_RESPONSE_MODE',
    'AUTO_DELETE_EPHEMERAL_DELAY_MS',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.AUTO_DELETE_ENABLED = 'true';
  process.env.AUTO_DELETE_RESPONSE_MODE = 'private';
  process.env.AUTO_DELETE_EPHEMERAL_DELAY_MS = '0';

  const deletedRoutes = [];
  try {
    await initializeAutoDelete({
      rest: {
        async delete(route) {
          deletedRoutes.push(route);
        },
      },
    });

    const interaction = {
      id: 'interaction-id',
      applicationId: 'application-id',
      token: 'interaction-token',
      createdTimestamp: Date.now(),
      commandName: 'test',
      async deferReply(options) {
        this.deferredOptions = options;
      },
      async editReply() {
        return { id: 'original-message', channelId: 'channel-id' };
      },
      async followUp(options) {
        this.followUpOptions = options;
        return { id: 'follow-up-message', channelId: 'channel-id' };
      },
    };
    const adapted = createAutoDeleteInteraction(interaction);

    await adapted.deferReply();
    assert.ok((interaction.deferredOptions.flags & MessageFlags.Ephemeral) !== 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(deletedRoutes.length, 0);

    await adapted.editReply('done');
    await adapted.followUp('also done');
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.ok(deletedRoutes.some((route) => route.endsWith('/messages/%40original')));
    assert.ok(deletedRoutes.some((route) => route.endsWith('/messages/follow-up-message')));
    assert.ok((interaction.followUpOptions.flags & MessageFlags.Ephemeral) !== 0);
  } finally {
    shutdownAutoDelete();
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});
