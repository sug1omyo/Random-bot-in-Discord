import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageFlags, MessagePayload, Routes } from 'discord.js';
import { logger } from './logger.js';

const DELETION_FILE = fileURLToPath(new URL('../../data/pending-message-deletions.json', import.meta.url));
const INTERACTION_TOKEN_LIFETIME_MS = 15 * 60 * 1000;
const EPHEMERAL_SAFETY_MARGIN_MS = 5_000;
const MAX_TIMER_DELAY_MS = 2_147_000_000;
const MAX_DELETE_RETRIES = 3;
const DELETE_RETRY_DELAY_MS = 60_000;
const DELETE_CONCURRENCY = 4;

const scheduledDeletions = new Map();
const deletionQueue = [];
const deletionJobs = new Map();
let activeClient = null;
let persistenceQueue = Promise.resolve();
let initialized = false;
let shuttingDown = false;
let activeDeletionCount = 0;

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return String(value).trim().toLowerCase() === 'true';
}

function parseDelay(value, fallback, name) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    logger.warn(`[AutoDelete WARN] Invalid ${name}; using ${fallback}ms`);
    return fallback;
  }
  return parsed;
}

export function getAutoDeleteConfig(env = process.env) {
  const requestedMode = String(env.AUTO_DELETE_RESPONSE_MODE ?? 'private').trim().toLowerCase();
  const responseMode = requestedMode === 'public' ? 'public' : 'private';
  if (requestedMode !== 'private' && requestedMode !== 'public') {
    logger.warn(`[AutoDelete WARN] Invalid AUTO_DELETE_RESPONSE_MODE "${requestedMode}"; using private`);
  }

  return {
    enabled: parseBoolean(env.AUTO_DELETE_ENABLED, true),
    responseMode,
    publicDelayMs: parseDelay(env.AUTO_DELETE_DELAY_MS, 3_600_000, 'AUTO_DELETE_DELAY_MS'),
    ephemeralDelayMs: parseDelay(env.AUTO_DELETE_EPHEMERAL_DELAY_MS, 840_000, 'AUTO_DELETE_EPHEMERAL_DELAY_MS'),
  };
}

export function normalizeResponseOptions(options, mode) {
  const normalized = typeof options === 'string'
    ? { content: options }
    : options instanceof MessagePayload
      ? { ...options.options }
      : { ...options };
  const flags = typeof normalized.flags === 'number'
    ? normalized.flags
    : normalized.flags?.bitfield ?? 0;

  if (mode === 'private') {
    normalized.flags = Number(flags) | MessageFlags.Ephemeral;
    delete normalized.ephemeral;
  } else {
    const publicFlags = Number(flags) & ~MessageFlags.Ephemeral;
    if (publicFlags) {
      normalized.flags = publicFlags;
    } else {
      delete normalized.flags;
    }
    delete normalized.ephemeral;
  }

  return normalized;
}

function deletionKey(record) {
  return `public:${record.channelId}:${record.messageId}`;
}

function clearTimer(entry) {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function armDeletion(key, entry, delayMs) {
  if (shuttingDown) {
    return;
  }
  clearTimer(entry);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void enqueueDeletion(key);
  }, Math.min(Math.max(0, delayMs), MAX_TIMER_DELAY_MS));
  entry.timer.unref?.();
}

function drainDeletionQueue() {
  while (activeDeletionCount < DELETE_CONCURRENCY && deletionQueue.length > 0) {
    const job = deletionQueue.shift();
    activeDeletionCount += 1;
    void processDeletion(job.key)
      .catch((error) => {
        logger.error(`[AutoDelete ERROR] Deletion worker failed: ${error.message}`);
      })
      .finally(() => {
        activeDeletionCount -= 1;
        deletionJobs.delete(job.key);
        job.resolve();
        drainDeletionQueue();
      });
  }
}

function enqueueDeletion(key) {
  const existing = deletionJobs.get(key);
  if (existing) {
    return existing.promise;
  }
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  deletionJobs.set(key, { promise, resolve });
  deletionQueue.push({ key, promise, resolve });
  drainDeletionQueue();
  return promise;
}

function persistPublicDeletions() {
  persistenceQueue = persistenceQueue.then(async () => {
    const records = [...scheduledDeletions.values()]
      .filter((entry) => entry.type === 'public')
      .map(({ record }) => ({
        channelId: record.channelId,
        messageId: record.messageId,
        deleteAt: record.deleteAt,
      }));

    await mkdir(dirname(DELETION_FILE), { recursive: true });
    const temporaryFile = `${DELETION_FILE}.${process.pid}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
    await rename(temporaryFile, DELETION_FILE);
  }).catch((error) => {
    logger.error(`[AutoDelete ERROR] Failed to persist deletion schedule: ${error.message}`);
  });
  return persistenceQueue;
}

function scheduleEphemeralDeletion(applicationId, token, messageId, delayMs, key) {
  const config = getAutoDeleteConfig();
  if (!config.enabled || !activeClient) {
    return null;
  }

  const entry = {
    type: 'ephemeral',
    applicationId,
    token,
    messageId,
    retries: 0,
    timer: null,
  };
  const existing = scheduledDeletions.get(key);
  if (existing) {
    clearTimer(existing);
  }
  scheduledDeletions.set(key, entry);
  armDeletion(key, entry, delayMs);
  return key;
}

export async function scheduleMessageDeletion(channelId, messageId, deleteAt) {
  if (!getAutoDeleteConfig().enabled) {
    return null;
  }

  const record = {
    channelId: String(channelId),
    messageId: String(messageId),
    deleteAt: Number.isSafeInteger(deleteAt) ? deleteAt : Date.now() + getAutoDeleteConfig().publicDelayMs,
  };
  const key = deletionKey(record);
  const existing = scheduledDeletions.get(key);
  if (existing) {
    clearTimer(existing);
  }

  const entry = { type: 'public', record, retries: 0, timer: null };
  scheduledDeletions.set(key, entry);
  armDeletion(key, entry, record.deleteAt - Date.now());
  await persistPublicDeletions();
  logger.info(`[AutoDelete] Scheduled public message ${record.messageId}`);
  return key;
}

export function scheduleReplyDeletion(interaction, message, { original = false, responseMode } = {}) {
  const config = getAutoDeleteConfig();
  if (!config.enabled || !activeClient) {
    return null;
  }

  if ((responseMode ?? config.responseMode) === 'private') {
    const elapsedMs = Math.max(0, Date.now() - interaction.createdTimestamp);
    const remainingTokenMs = Math.max(
      0,
      INTERACTION_TOKEN_LIFETIME_MS - elapsedMs - EPHEMERAL_SAFETY_MARGIN_MS,
    );
    const delayMs = Math.min(config.ephemeralDelayMs, 840_000, remainingTokenMs);
    const messageId = original ? '@original' : message?.id;
    if (!messageId) {
      logger.warn('[AutoDelete WARN] Could not schedule ephemeral response without a message ID');
      return null;
    }

    const key = `ephemeral:${interaction.id}:${messageId}`;
    scheduleEphemeralDeletion(
      interaction.applicationId,
      interaction.token,
      messageId,
      delayMs,
      key,
    );
    logger.info(`[AutoDelete] Scheduled: /${interaction.commandName}`);
    return key;
  }

  if (!message?.id || !message.channelId) {
    logger.warn(`[AutoDelete WARN] Could not schedule public response for /${interaction.commandName}`);
    return null;
  }

  return scheduleMessageDeletion(
    message.channelId,
    message.id,
    Date.now() + config.publicDelayMs,
  ).then((key) => {
    logger.info(`[AutoDelete] Scheduled: /${interaction.commandName}`);
    return key;
  });
}

export async function cancelScheduledDeletion(key) {
  if (!key) {
    return false;
  }
  const entry = scheduledDeletions.get(key);
  if (!entry) {
    return false;
  }

  clearTimer(entry);
  scheduledDeletions.delete(key);
  if (entry.type === 'public') {
    await persistPublicDeletions();
  }
  return true;
}

function errorCode(error) {
  return error?.code ?? error?.rawError?.code;
}

async function deletePublicMessage(record) {
  const channel = await activeClient.channels.fetch(record.channelId);
  if (!channel?.isTextBased() || !channel.messages) {
    throw new Error('Stored channel is unavailable or is not text-based');
  }

  const message = await channel.messages.fetch(record.messageId);
  if (message.author.id !== activeClient.user?.id) {
    logger.warn(`[AutoDelete WARN] Refusing to delete non-bot message ${record.messageId}`);
    return 'skip';
  }

  await message.delete();
  return 'deleted';
}

async function processDeletion(key) {
  const entry = scheduledDeletions.get(key);
  if (!entry || entry.processing || !activeClient) {
    return;
  }
  entry.processing = true;

  try {
    if (entry.type === 'public') {
      const result = await deletePublicMessage(entry.record);
      if (result === 'deleted') {
        logger.info(`[AutoDelete] Message deleted successfully: ${entry.record.messageId}`);
      }
    } else {
      await activeClient.rest.delete(
        Routes.webhookMessage(entry.applicationId, entry.token, entry.messageId),
      );
      logger.info('[AutoDelete] Ephemeral response deleted successfully');
    }

    clearTimer(entry);
    scheduledDeletions.delete(key);
    if (entry.type === 'public') {
      await persistPublicDeletions();
    }
  } catch (error) {
    const code = errorCode(error);
    if (entry.type === 'ephemeral' && (error?.status === 401 || code === 10015 || code === 50027)) {
      logger.warn('[AutoDelete WARN] Interaction token expired before ephemeral response deletion');
      scheduledDeletions.delete(key);
      return;
    }
    if (code === 10008) {
      const messageId = entry.type === 'public' ? entry.record.messageId : entry.messageId;
      logger.warn(`[AutoDelete WARN] Message already deleted: ${messageId}`);
      scheduledDeletions.delete(key);
      if (entry.type === 'public') {
        await persistPublicDeletions();
      }
      return;
    }
    if (error?.status === 403 || code === 50013 || code === 50001) {
      logger.warn('[AutoDelete WARN] Missing permissions to delete response message');
    } else {
      logger.error(`[AutoDelete ERROR] Failed to delete response (status=${error?.status ?? 'N/A'}, code=${code ?? 'N/A'})`);
    }

    entry.retries += 1;
    if (entry.type === 'public' && entry.retries <= MAX_DELETE_RETRIES) {
      armDeletion(key, entry, DELETE_RETRY_DELAY_MS);
    } else {
      scheduledDeletions.delete(key);
    }
  } finally {
    entry.processing = false;
  }
}

async function restorePublicDeletions() {
  let contents;
  try {
    contents = await readFile(DELETION_FILE, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }
    logger.error(`[AutoDelete ERROR] Could not load deletion schedule: ${error.message}`);
    return;
  }

  let records;
  try {
    records = JSON.parse(contents);
  } catch (error) {
    logger.error(`[AutoDelete ERROR] Deletion schedule is invalid JSON: ${error.message}`);
    return;
  }

  if (!Array.isArray(records)) {
    logger.error('[AutoDelete ERROR] Deletion schedule must contain a JSON array');
    return;
  }

  const validRecords = records.filter((record) => (
    typeof record?.channelId === 'string'
    && typeof record?.messageId === 'string'
    && Number.isSafeInteger(record?.deleteAt)
  ));
  if (validRecords.length !== records.length) {
    logger.warn('[AutoDelete WARN] Ignoring invalid deletion records');
  }

  const expired = [];
  for (const record of validRecords) {
    const key = deletionKey(record);
    if (record.deleteAt <= Date.now()) {
      scheduledDeletions.set(key, {
        type: 'public',
        record,
        retries: 0,
        timer: null,
      });
      expired.push(key);
    } else {
      const entry = { type: 'public', record, retries: 0, timer: null };
      scheduledDeletions.set(key, entry);
      armDeletion(key, entry, record.deleteAt - Date.now());
    }
  }

  await Promise.all(expired.map(enqueueDeletion));
  if (validRecords.length !== records.length) {
    await persistPublicDeletions();
  }
  logger.info(`[AutoDelete] Restored ${validRecords.length} public deletion(s)`);
}

export async function initializeAutoDelete(client) {
  if (initialized) {
    return;
  }
  initialized = true;
  shuttingDown = false;
  activeClient = client;

  const config = getAutoDeleteConfig();
  logger.info(`[AutoDelete] Enabled: ${config.enabled}`);
  logger.info(`[AutoDelete] Response mode: ${config.responseMode}`);
  logger.info(`[AutoDelete] Public delay: ${config.publicDelayMs / 1000}s`);
  logger.info(`[AutoDelete] Ephemeral delay: up to ${config.ephemeralDelayMs / 1000}s`);

  if (config.enabled) {
    await restorePublicDeletions();
  }
}

export function createAutoDeleteInteraction(interaction, { responseMode = getAutoDeleteConfig().responseMode } = {}) {
  const originalMethods = new Map();
  const scheduledKeys = new Map();
  let originalKey = null;

  const originalMethod = (name) => {
    if (!originalMethods.has(name)) {
      const method = Reflect.get(interaction, name, interaction);
      originalMethods.set(name, method.bind(interaction));
    }
    return originalMethods.get(name);
  };

  const schedule = async (message, isOriginal) => {
    try {
      const key = await scheduleReplyDeletion(interaction, message, { original: isOriginal, responseMode });
      if (key) {
        if (isOriginal) {
          originalKey = key;
        }
        if (message?.id) {
          scheduledKeys.set(message.id, key);
        }
      }
    } catch (error) {
      logger.error(`[AutoDelete ERROR] Could not schedule /${interaction.commandName}: ${error.message}`);
    }
  };

  return new Proxy(interaction, {
    get(target, property) {
      if (property === 'reply') {
        return async (options) => {
          const normalized = normalizeResponseOptions(options, responseMode);
          if (responseMode === 'public') {
            normalized.withResponse = true;
            delete normalized.fetchReply;
          }
          const response = await originalMethod('reply')(normalized);
          const message = response?.resource?.message ?? (response?.id ? response : null);
          await schedule(message, true);
          return response;
        };
      }

      if (property === 'deferReply') {
        return (options = {}) => originalMethod('deferReply')(
          normalizeResponseOptions(options, responseMode),
        );
      }

      if (property === 'editReply') {
        return async (options) => {
          const message = await originalMethod('editReply')(options);
          await schedule(message, true);
          return message;
        };
      }

      if (property === 'followUp') {
        return async (options) => {
          const message = await originalMethod('followUp')(
            normalizeResponseOptions(options, responseMode),
          );
          await schedule(message, false);
          return message;
        };
      }

      if (property === 'deleteReply') {
        return async (message) => {
          const result = await originalMethod('deleteReply')(message);
          const messageId = typeof message === 'string' ? message : message?.id;
          const key = messageId && messageId !== '@original'
            ? scheduledKeys.get(String(messageId))
            : originalKey;
          await cancelScheduledDeletion(key);
          return result;
        };
      }

      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function shutdownAutoDelete() {
  shuttingDown = true;
  for (const entry of scheduledDeletions.values()) {
    clearTimer(entry);
  }
  let ephemeralCount = 0;
  for (const [key, entry] of scheduledDeletions) {
    if (entry.type === 'ephemeral') {
      ephemeralCount += 1;
      scheduledDeletions.delete(key);
    }
  }
  if (ephemeralCount) {
    logger.warn(`[AutoDelete WARN] ${ephemeralCount} ephemeral deletion(s) cannot survive shutdown`);
  }
  initialized = false;
}
