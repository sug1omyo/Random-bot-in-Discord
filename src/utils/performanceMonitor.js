import os from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { logger } from './logger.js';

const MAX_GUILD_METRICS = 500;
const MAX_TRACKED_DISPATCHERS = 500;

let client = null;
let playerProvider = null;
let voiceConnectionProvider = null;
let interval = null;
let histogram = null;
let previousProcessCpu = null;
let previousWallTime = null;
let previousSystemCpu = null;
let previousEventLoopUtilization = null;
let latestSnapshot = null;
let config = null;
let initialized = false;
let totalStreamErrors = 0;

const guildMetrics = new Map();
const dispatchers = new Map();
let countedStreamErrors = new WeakSet();

function readNumber(env, name, fallback, minimum = 0) {
  const raw = env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum) {
    logger.warn(`[Performance WARN] Invalid ${name}; using ${fallback}`);
    return fallback;
  }
  return value;
}

export function getPerformanceConfig(env = process.env) {
  return {
    enabled: String(env.PERFORMANCE_MONITOR_ENABLED ?? 'true').trim().toLowerCase() === 'true',
    intervalMs: Math.max(1_000, readNumber(env, 'PERFORMANCE_MONITOR_INTERVAL_MS', 30_000, 1_000)),
    cpuWarnPercent: readNumber(env, 'PERFORMANCE_CPU_WARN_PERCENT', 80),
    ramWarnMb: readNumber(env, 'PERFORMANCE_RAM_WARN_MB', 1_024),
    eventLoopWarnMs: readNumber(env, 'PERFORMANCE_EVENT_LOOP_WARN_MS', 50),
    eventLoopCriticalMs: readNumber(env, 'PERFORMANCE_EVENT_LOOP_CRITICAL_MS', 100),
    gatewayPingWarnMs: readNumber(env, 'PERFORMANCE_GATEWAY_PING_WARN_MS', 200),
    voicePingWarnMs: readNumber(env, 'PERFORMANCE_VOICE_PING_WARN_MS', 150),
    bufferingWarnMs: readNumber(env, 'PERFORMANCE_BUFFERING_WARN_MS', 500),
  };
}

export function calculateProcessCpuPercent(cpuDeltaMicroseconds, elapsedNanoseconds, logicalCpuCount) {
  if (
    !Number.isFinite(cpuDeltaMicroseconds)
    || !Number.isFinite(elapsedNanoseconds)
    || elapsedNanoseconds <= 0
    || !Number.isSafeInteger(logicalCpuCount)
    || logicalCpuCount < 1
  ) {
    return { hostCapacityPercent: null, singleCorePercent: null };
  }

  const singleCorePercent = cpuDeltaMicroseconds / (elapsedNanoseconds / 1_000) * 100;
  return {
    hostCapacityPercent: singleCorePercent / logicalCpuCount,
    singleCorePercent,
  };
}

function sumCpuTimes(cpuList) {
  return cpuList.reduce((total, cpu) => {
    const times = cpu.times;
    return {
      user: total.user + times.user,
      nice: total.nice + times.nice,
      sys: total.sys + times.sys,
      idle: total.idle + times.idle,
      irq: total.irq + times.irq,
    };
  }, { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 });
}

export function calculateSystemCpuPercent(previous, current) {
  if (!previous || !current) {
    return null;
  }
  const totalBefore = previous.user + previous.nice + previous.sys + previous.idle + previous.irq;
  const totalAfter = current.user + current.nice + current.sys + current.idle + current.irq;
  const totalDelta = totalAfter - totalBefore;
  const idleDelta = current.idle - previous.idle;
  if (totalDelta <= 0 || idleDelta < 0) {
    return null;
  }
  return Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100));
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function megabytes(bytes) {
  return bytes / (1024 * 1024);
}

function getGuildMetrics(guildId) {
  if (!guildId) {
    return null;
  }
  let metrics = guildMetrics.get(guildId);
  if (!metrics) {
    if (guildMetrics.size >= MAX_GUILD_METRICS) {
      const oldestGuildId = guildMetrics.keys().next().value;
      guildMetrics.delete(oldestGuildId);
    }
    metrics = {
      audioState: 'N/A',
      startupBufferingCount: 0,
      startupBufferingTotalMs: 0,
      totalBufferingMs: 0,
      longestBufferingMs: 0,
      streamErrors: 0,
      missedFrames: null,
      maxMissedFrames: null,
      lastMissedFramesLogged: 0,
      timeToFirstAudioEstimateMs: null,
      trackStartedAt: null,
      lastPlayingAt: null,
      trackTitle: null,
      hasPlayedTrack: false,
      bufferingSince: null,
      reconnectCount: 0,
      reconnectStartedAt: null,
      lastReconnectDurationMs: null,
      totalReconnectDurationMs: 0,
      disconnectCount: 0,
    };
    guildMetrics.set(guildId, metrics);
  }
  return metrics;
}

function getActiveVoiceMetrics(guildId) {
  if (!guildId || typeof voiceConnectionProvider !== 'function') {
    return { state: 'N/A', wsPingMs: null, udpPingMs: null };
  }

  const connection = voiceConnectionProvider(guildId);
  if (!connection) {
    return { state: 'Disconnected', wsPingMs: null, udpPingMs: null };
  }

  const connectionState = connection.state;
  const networkingState = connectionState?.networking?.state;
  return {
    state: connectionState?.status ?? 'N/A',
    wsPingMs: finiteOrNull(networkingState?.ws?.ping),
    udpPingMs: null,
  };
}

function getQueueMetrics(guildId) {
  const playerInstance = typeof playerProvider === 'function' ? playerProvider() : null;
  const queue = guildId ? playerInstance?.nodes.get(guildId) : null;
  if (!queue) {
    return {
      exists: false,
      currentTrack: null,
      trackDurationMs: null,
      upcomingTracks: 0,
      repeatMode: 'OFF',
      playing: false,
      paused: false,
      dispatcherExists: false,
      audioState: 'N/A',
      playbackDurationMs: null,
      missedFrames: null,
    };
  }

  const audioState = queue.dispatcher?.audioPlayer?.state;
  const currentTrack = queue.currentTrack;
  const repeatModes = ['OFF', 'TRACK', 'QUEUE', 'AUTOPLAY'];
  return {
    exists: true,
    currentTrack: currentTrack?.title ?? null,
    trackDurationMs: finiteOrNull(currentTrack?.durationMS),
    upcomingTracks: queue.tracks.size,
    repeatMode: repeatModes[queue.repeatMode] ?? String(queue.repeatMode ?? 'N/A'),
    playing: queue.isPlaying(),
    paused: queue.node.isPaused(),
    dispatcherExists: Boolean(queue.dispatcher),
    audioState: audioState?.status ?? 'N/A',
    playbackDurationMs: finiteOrNull(audioState?.playbackDuration ?? audioState?.resource?.playbackDuration),
    missedFrames: finiteOrNull(audioState?.missedFrames),
  };
}

function getVoiceCounters(guildId) {
  const metrics = getGuildMetrics(guildId);
  return {
    reconnectCount: metrics?.reconnectCount ?? 0,
    disconnectCount: metrics?.disconnectCount ?? 0,
    lastReconnectDurationMs: metrics?.lastReconnectDurationMs ?? null,
    totalReconnectDurationMs: metrics?.totalReconnectDurationMs ?? 0,
  };
}

function formatMetric(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : 'N/A';
}

export function sanitizeDiagnosticText(value) {
  return String(value)
    .replace(
      /\b(authorization|proxy-authorization|cookie|set-cookie|access[_ -]?token|refresh[_ -]?token)\b\s*[:=]\s*[^\r\n]*/gi,
      '$1=[REDACTED]',
    )
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (rawUrl) => {
      try {
        const url = new URL(rawUrl);
        url.username = '';
        url.password = '';
        if (/(^|\.)googlevideo\.com$/i.test(url.hostname)) {
          url.search = '';
          url.hash = '';
          return url.toString();
        }
        for (const parameter of [...url.searchParams.keys()]) {
          if (/^(sig|signature|lsig|token|access_token|auth|key|expire|x-goog-.+)$/i.test(parameter)) {
            url.searchParams.set(parameter, '[REDACTED]');
          }
        }
        return url.toString();
      } catch {
        return '[URL REDACTED]';
      }
    });
}

function readEventLoopMetrics() {
  if (!histogram) {
    return { meanMs: null, p95Ms: null, p99Ms: null, maxMs: null, utilizationPercent: null };
  }
  const utilization = performance.eventLoopUtilization(previousEventLoopUtilization);
  previousEventLoopUtilization = performance.eventLoopUtilization();
  const metrics = {
    meanMs: finiteOrNull(histogram.mean / 1e6),
    p95Ms: finiteOrNull(histogram.percentile(95) / 1e6),
    p99Ms: finiteOrNull(histogram.percentile(99) / 1e6),
    maxMs: finiteOrNull(histogram.max / 1e6),
    utilizationPercent: finiteOrNull(utilization.utilization * 100),
  };
  histogram.reset();
  return metrics;
}

function summarize() {
  const memory = process.memoryUsage();
  const cpuNow = process.cpuUsage();
  const wallNow = process.hrtime.bigint();
  const cpuDeltaUs = previousProcessCpu
    ? (cpuNow.user - previousProcessCpu.user) + (cpuNow.system - previousProcessCpu.system)
    : 0;
  const wallDeltaNs = previousWallTime ? Number(wallNow - previousWallTime) : 0;
  const processCpu = calculateProcessCpuPercent(
    cpuDeltaUs,
    wallDeltaNs,
    Math.max(1, os.cpus().length),
  );
  previousProcessCpu = cpuNow;
  previousWallTime = wallNow;

  const systemCpuNow = sumCpuTimes(os.cpus());
  const systemCpuPercent = calculateSystemCpuPercent(previousSystemCpu, systemCpuNow);
  previousSystemCpu = systemCpuNow;

  const eventLoop = readEventLoopMetrics();
  const gatewayPingMs = finiteOrNull(client?.ws?.ping);
  const systemTotalRamBytes = os.totalmem();
  const systemFreeRamBytes = os.freemem();

  return {
    sampledAt: Date.now(),
    processCpuPercent: finiteOrNull(processCpu.hostCapacityPercent),
    processSingleCoreCpuPercent: finiteOrNull(processCpu.singleCorePercent),
    processCpuMaxPercent: null,
    systemCpuPercent,
    logicalCpuCount: os.cpus().length,
    memory: {
      rssMb: megabytes(memory.rss),
      heapUsedMb: megabytes(memory.heapUsed),
      heapTotalMb: megabytes(memory.heapTotal),
      externalMb: megabytes(memory.external),
      arrayBuffersMb: megabytes(memory.arrayBuffers),
      systemTotalRamBytes,
      systemFreeRamBytes,
      systemUsedRamBytes: systemTotalRamBytes - systemFreeRamBytes,
      systemUsagePercent: systemTotalRamBytes
        ? ((systemTotalRamBytes - systemFreeRamBytes) / systemTotalRamBytes) * 100
        : null,
    },
    eventLoop,
    gatewayPingMs,
  };
}

function logSample() {
  const sample = summarize();
  const priorMax = latestSnapshot?.processCpuMaxPercent ?? 0;
  sample.processCpuMaxPercent = Math.max(priorMax, sample.processCpuPercent ?? 0);
  latestSnapshot = sample;

  const firstQueue = typeof playerProvider === 'function'
    ? playerProvider()?.nodes.cache.find((queue) => queue.currentTrack || queue.tracks.size > 0)
    : null;
  const queueMetrics = firstQueue ? getQueueMetrics(firstQueue.guild.id) : null;
  const voice = firstQueue ? getActiveVoiceMetrics(firstQueue.guild.id) : null;
  const voiceCounters = firstQueue ? getVoiceCounters(firstQueue.guild.id) : null;
  const audio = queueMetrics?.audioState ?? 'N/A';
  const queueSize = queueMetrics
    ? queueMetrics.upcomingTracks + (queueMetrics.currentTrack ? 1 : 0)
    : 0;
  const activeQueueMetrics = firstQueue ? getGuildMetrics(firstQueue.guild.id) : null;
  if (Number.isFinite(queueMetrics?.missedFrames)) {
    activeQueueMetrics.maxMissedFrames = Math.max(
      activeQueueMetrics.maxMissedFrames ?? 0,
      queueMetrics.missedFrames,
    );
    if (queueMetrics.missedFrames > activeQueueMetrics.lastMissedFramesLogged) {
      logger.warn(`[Audio WARN] Consecutive missed frames: ${queueMetrics.missedFrames}`);
    }
    activeQueueMetrics.lastMissedFramesLogged = queueMetrics.missedFrames;
  }

  logger.info(
    `[Performance] CPU=${formatMetric(sample.processCpuPercent)}% host (${formatMetric(sample.processSingleCoreCpuPercent)}% core) `
    + `| System CPU=${formatMetric(sample.systemCpuPercent)}% `
    + `| RSS=${formatMetric(sample.memory.rssMb)}MB `
    + `| Heap=${formatMetric(sample.memory.heapUsedMb)}MB `
    + `| EL-P99=${formatMetric(sample.eventLoop.p99Ms)}ms `
    + `| Gateway=${formatMetric(sample.gatewayPingMs, 0)}ms `
    + `| VoiceWS=${formatMetric(voice?.wsPingMs, 0)}ms `
    + `| VoiceUDP=N/A | Voice Disconnects=${voiceCounters?.disconnectCount ?? 0} `
    + `| Voice Reconnects=${voiceCounters?.reconnectCount ?? 0} `
    + `| Audio=${audio} | Current=${queueMetrics?.currentTrack ?? 'none'} `
    + `| Upcoming=${queueMetrics?.upcomingTracks ?? 0} | Repeat=${queueMetrics?.repeatMode ?? 'OFF'} `
    + `| State=${queueMetrics?.playing ? 'Playing' : queueMetrics?.paused ? 'Paused' : 'Idle'} `
    + `| MissedFrames=${queueMetrics?.missedFrames ?? 'N/A'} `
    + `| Queue=${queueSize} | Exists=${Boolean(firstQueue)} | Dispatcher=${queueMetrics?.dispatcherExists ?? false}`,
  );

  if ((sample.processCpuPercent ?? 0) > config.cpuWarnPercent) {
    logger.warn(`[Performance WARN] Process CPU (host capacity): ${formatMetric(sample.processCpuPercent)}%`);
  }
  if (sample.memory.rssMb > config.ramWarnMb) {
    logger.warn(`[Performance WARN] RSS memory: ${formatMetric(sample.memory.rssMb)}MB`);
  }
  if ((sample.eventLoop.p99Ms ?? 0) >= config.eventLoopCriticalMs) {
    logger.error(`[Performance CRITICAL] Event Loop P99: ${formatMetric(sample.eventLoop.p99Ms)}ms`);
  } else if ((sample.eventLoop.p99Ms ?? 0) >= config.eventLoopWarnMs) {
    logger.warn(`[Performance WARN] Event Loop P99: ${formatMetric(sample.eventLoop.p99Ms)}ms`);
  }
  if ((sample.gatewayPingMs ?? 0) > config.gatewayPingWarnMs) {
    logger.warn(`[Performance WARN] Gateway Ping: ${formatMetric(sample.gatewayPingMs, 0)}ms`);
  }
  if ((voice?.wsPingMs ?? 0) > config.voicePingWarnMs) {
    logger.warn(`[Performance WARN] Voice WebSocket Ping: ${formatMetric(voice.wsPingMs, 0)}ms`);
  }
}

export function initializePerformanceMonitor(readyClient, providers = {}) {
  if (initialized) {
    return;
  }
  initialized = true;
  client = readyClient;
  playerProvider = providers.playerProvider ?? null;
  voiceConnectionProvider = providers.voiceConnectionProvider ?? null;
  config = getPerformanceConfig();

  if (!config.enabled) {
    logger.info('[Performance] Monitor disabled');
    return;
  }

  histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  previousProcessCpu = process.cpuUsage();
  previousWallTime = process.hrtime.bigint();
  previousSystemCpu = sumCpuTimes(os.cpus());
  previousEventLoopUtilization = performance.eventLoopUtilization();
  latestSnapshot = summarize();

  logger.info(`[Performance] Monitor enabled; interval=${config.intervalMs}ms; logical CPUs=${os.cpus().length}`);
  interval = setInterval(logSample, config.intervalMs);
  interval.unref?.();
}

export function isPerformanceMonitorEnabled() {
  return Boolean(config?.enabled);
}

export function getPerformanceSnapshot(guildId) {
  const voice = getActiveVoiceMetrics(guildId);
  const queue = getQueueMetrics(guildId);
  const audioMetrics = getGuildMetrics(guildId);
  return {
    ...(latestSnapshot ?? {
      sampledAt: null,
      processCpuPercent: null,
      processSingleCoreCpuPercent: null,
      processCpuMaxPercent: null,
      systemCpuPercent: null,
      logicalCpuCount: os.cpus().length,
      memory: {
        rssMb: null,
        heapUsedMb: null,
        heapTotalMb: null,
        externalMb: null,
        arrayBuffersMb: null,
        systemTotalRamBytes: os.totalmem(),
        systemFreeRamBytes: os.freemem(),
        systemUsedRamBytes: null,
        systemUsagePercent: null,
      },
      eventLoop: { meanMs: null, p95Ms: null, p99Ms: null, maxMs: null, utilizationPercent: null },
      gatewayPingMs: finiteOrNull(client?.ws?.ping),
    }),
    voice: {
      ...voice,
      ...getVoiceCounters(guildId),
    },
    gatewayPingMs: finiteOrNull(client?.ws?.ping),
    queue,
    audio: {
      bufferingEvents: audioMetrics?.startupBufferingCount ?? 0,
      startupBufferingCount: audioMetrics?.startupBufferingCount ?? 0,
      startupBufferingTotalMs: audioMetrics?.startupBufferingTotalMs ?? 0,
      playbackBufferingCount: null,
      playbackBufferingTotalMs: null,
      totalBufferingMs: audioMetrics?.totalBufferingMs ?? 0,
      longestBufferingMs: audioMetrics?.longestBufferingMs ?? 0,
      streamErrors: totalStreamErrors,
      missedFrames: queue.audioState === 'playing'
        ? queue.missedFrames ?? audioMetrics?.missedFrames ?? null
        : null,
      maxMissedFrames: audioMetrics?.maxMissedFrames ?? null,
      timeToFirstAudioEstimateMs: audioMetrics?.timeToFirstAudioEstimateMs ?? null,
      streamInitializationMs: null,
      state: queue.audioState,
    },
  };
}

export function recordVoiceStateChange(guildId, oldStatus, newStatus, wasReady) {
  if (!config?.enabled) {
    return;
  }
  const metrics = getGuildMetrics(guildId);
  if (wasReady && oldStatus === 'ready' && newStatus !== 'ready') {
    metrics.disconnectCount += 1;
  }
  if (wasReady && newStatus !== 'ready' && newStatus !== 'destroyed' && !metrics.reconnectStartedAt) {
    metrics.reconnectStartedAt = Date.now();
  }
  if (metrics.reconnectStartedAt && newStatus === 'ready') {
    const durationMs = Date.now() - metrics.reconnectStartedAt;
    metrics.reconnectStartedAt = null;
    metrics.reconnectCount += 1;
    metrics.lastReconnectDurationMs = durationMs;
    metrics.totalReconnectDurationMs += durationMs;
    logger.info(`[Voice Performance] Reconnect completed in ${durationMs}ms`);
  }

  if (oldStatus !== newStatus) {
    logger.info(`[Voice Performance] State: ${newStatus}`);
  }
}

export function recordVoiceReconnectStart(guildId) {
  if (!config?.enabled) {
    return;
  }
  const metrics = getGuildMetrics(guildId);
  if (!metrics.reconnectStartedAt) {
    metrics.reconnectStartedAt = Date.now();
  }
}

export function recordTrackStart(guildId, track) {
  if (!config?.enabled) {
    return;
  }
  const metrics = getGuildMetrics(guildId);
  metrics.trackTitle = track?.title ?? track?.cleanTitle ?? 'unknown track';
  metrics.trackStartedAt = Date.now();
  const activeDispatcher = dispatchers.get(String(guildId));
  metrics.hasPlayedTrack = activeDispatcher?.audioPlayer.state.status === 'playing';
  metrics.timeToFirstAudioEstimateMs = null;
  const durationMs = finiteOrNull(track?.durationMS);
  logger.info(`[Track Performance] Track: ${metrics.trackTitle} | Duration: ${durationMs === null ? 'N/A' : `${durationMs}ms`}`);
}

export function recordStreamError(guildId, component, error, trackTitle = null) {
  const isObjectError = error !== null && (typeof error === 'object' || typeof error === 'function');
  const isNewError = !isObjectError || !countedStreamErrors.has(error);
  if (isObjectError && isNewError) {
    countedStreamErrors.add(error);
  }
  if (config?.enabled && isNewError) {
    totalStreamErrors += 1;
  }
  if (guildId) {
    const metrics = getGuildMetrics(guildId);
    if (config?.enabled && isNewError) {
      metrics.streamErrors += 1;
    }
    const title = trackTitle ?? metrics.trackTitle ?? 'unknown track';
    const message = sanitizeDiagnosticText(error instanceof Error ? error.message : error);
    logger.error(`[Audio ERROR] Component: ${component}`);
    logger.error(`[Audio ERROR] Track: ${title}`);
    logger.error(`[Audio ERROR] Message: ${message}`);
    if (process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true' && error instanceof Error && error.stack) {
      logger.error(`[Audio ERROR] Stack: ${sanitizeDiagnosticText(error.stack)}`);
    }
    return;
  }

  const message = sanitizeDiagnosticText(error instanceof Error ? error.message : error);
  logger.error(`[Audio ERROR] Component: ${component}`);
  logger.error(`[Audio ERROR] Message: ${message}`);
  if (process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true' && error instanceof Error && error.stack) {
    logger.error(`[Audio ERROR] Stack: ${sanitizeDiagnosticText(error.stack)}`);
  }
}

function finishBuffering(guildId, metrics, now) {
  if (metrics.bufferingSince === null) {
    return;
  }

  const durationMs = Math.max(0, now - metrics.bufferingSince);
  metrics.totalBufferingMs += durationMs;
  metrics.longestBufferingMs = Math.max(metrics.longestBufferingMs, durationMs);

  metrics.startupBufferingCount += 1;
  metrics.startupBufferingTotalMs += durationMs;
  logger.info(`[Audio] Initial buffering: ${durationMs}ms`);
  if (durationMs >= config.bufferingWarnMs) {
    logger.warn(`[Audio WARN] Initial buffering duration: ${durationMs}ms (guild ${guildId})`);
  }
  metrics.bufferingSince = null;
}

export function observeQueueDispatcher(queue) {
  if (!config?.enabled) {
    return;
  }
  const dispatcher = queue?.dispatcher;
  if (!dispatcher?.audioPlayer) {
    return;
  }
  const guildId = String(queue.guild.id);
  const previous = dispatchers.get(guildId);
  if (previous?.dispatcher === dispatcher) {
    return;
  }
  if (previous) {
    cleanupDispatcherPerformance(previous.dispatcher);
  }
  if (dispatchers.size >= MAX_TRACKED_DISPATCHERS) {
    logger.warn('[Performance WARN] Dispatcher monitoring limit reached');
    return;
  }

  const metrics = getGuildMetrics(guildId);
  const audioPlayer = dispatcher.audioPlayer;
  metrics.audioState = audioPlayer.state.status;
  if (audioPlayer.state.status === 'playing') {
    metrics.hasPlayedTrack = true;
  }
  const onStateChange = (oldState, newState) => {
    metrics.audioState = newState.status;
    if (newState.status === 'buffering' && oldState.status !== 'buffering') {
      metrics.bufferingSince = Date.now();
    }

    if (newState.status === 'playing') {
      const now = Date.now();
      if (metrics.bufferingSince !== null) {
        finishBuffering(guildId, metrics, now);
      }
      if (!metrics.hasPlayedTrack) {
        metrics.hasPlayedTrack = true;
        if (metrics.trackStartedAt !== null) {
          metrics.timeToFirstAudioEstimateMs = Math.max(0, now - metrics.trackStartedAt);
          logger.info(`[Track Performance] Estimated time to first audio: ${metrics.timeToFirstAudioEstimateMs}ms`);
        }
      }
      metrics.lastPlayingAt = now;
    }

    if (newState.status === 'idle' && metrics.bufferingSince !== null) {
      finishBuffering(guildId, metrics, Date.now());
    }
    if ('missedFrames' in newState && Number.isFinite(newState.missedFrames)) {
      metrics.missedFrames = newState.missedFrames;
    }
    logger.info(`[Audio] ${oldState.status} -> ${newState.status}`);
  };

  const onError = (error) => recordStreamError(guildId, 'AudioPlayer', error);
  const onDispatcherError = (error) => recordStreamError(guildId, 'StreamDispatcher', error);
  const onDispatcherStart = (resource) => {
    const title = resource?.metadata?.title;
    if (title) {
      metrics.trackTitle = String(title);
    }
  };
  const onDestroy = () => cleanupDispatcherPerformance(dispatcher);

  audioPlayer.on('stateChange', onStateChange);
  audioPlayer.on('error', onError);
  dispatcher.on('error', onDispatcherError);
  dispatcher.on('start', onDispatcherStart);
  dispatcher.once('destroy', onDestroy);
  dispatchers.set(guildId, {
    dispatcher,
    audioPlayer,
    onStateChange,
    onError,
    onDispatcherError,
    onDispatcherStart,
    onDestroy,
  });
}

export function cleanupDispatcherPerformance(dispatcher) {
  if (!dispatcher) {
    return;
  }
  for (const [guildId, entry] of dispatchers) {
    if (entry.dispatcher !== dispatcher) {
      continue;
    }
    entry.audioPlayer.off('stateChange', entry.onStateChange);
    entry.audioPlayer.off('error', entry.onError);
    dispatcher.off('error', entry.onDispatcherError);
    dispatcher.off('start', entry.onDispatcherStart);
    dispatcher.off('destroy', entry.onDestroy);
    const metrics = guildMetrics.get(guildId);
    if (metrics?.bufferingSince !== null && metrics?.bufferingSince !== undefined) {
      finishBuffering(guildId, metrics, Date.now());
    }
    dispatchers.delete(guildId);
    return;
  }
}

export function cleanupGuildPerformance(guildId) {
  const entry = dispatchers.get(String(guildId));
  if (entry) {
    cleanupDispatcherPerformance(entry.dispatcher);
  }
  const metrics = guildMetrics.get(String(guildId));
  if (metrics) {
    metrics.audioState = 'N/A';
    metrics.trackTitle = null;
    metrics.trackStartedAt = null;
    metrics.hasPlayedTrack = false;
  }
}

export function stopPerformanceMonitor() {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
  if (histogram) {
    histogram.disable();
    histogram = null;
  }
  for (const entry of [...dispatchers.values()]) {
    cleanupDispatcherPerformance(entry.dispatcher);
  }
  guildMetrics.clear();

  client = null;
  playerProvider = null;
  voiceConnectionProvider = null;
  config = null;
  totalStreamErrors = 0;
  countedStreamErrors = new WeakSet();
  latestSnapshot = null;
  previousProcessCpu = null;
  previousWallTime = null;
  previousSystemCpu = null;
  previousEventLoopUtilization = null;
  initialized = false;
}
