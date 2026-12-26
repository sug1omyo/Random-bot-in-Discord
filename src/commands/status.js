import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { getPerformanceConfig, getPerformanceSnapshot } from '../utils/performanceMonitor.js';

export const data = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Hiển thị tình trạng hiệu năng của bot');

function formatNumber(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : 'N/A';
}

function formatUptime(seconds) {
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];

  if (days) parts.push(`${days}d`);
  if (hours || days) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(' ');
}

function getStatusColor(snapshot, thresholds) {
  if (snapshot.sampledAt === null) {
    return 0xfee75c;
  }
  if (
    (snapshot.eventLoop.p99Ms ?? 0) >= thresholds.eventLoopCriticalMs
    || (snapshot.processCpuPercent ?? 0) > thresholds.cpuWarnPercent * 1.5
    || (snapshot.memory.rssMb ?? 0) > thresholds.ramWarnMb * 1.5
    || (snapshot.audio.longestBufferingMs ?? 0) > thresholds.bufferingWarnMs * 3
  ) {
    return 0xed4245;
  }
  if (
    (snapshot.eventLoop.p99Ms ?? 0) >= thresholds.eventLoopWarnMs
    || (snapshot.processCpuPercent ?? 0) > thresholds.cpuWarnPercent
    || (snapshot.memory.rssMb ?? 0) > thresholds.ramWarnMb
    || (snapshot.gatewayPingMs ?? 0) > thresholds.gatewayPingWarnMs
    || (snapshot.voice.wsPingMs ?? 0) > thresholds.voicePingWarnMs
    || (snapshot.audio.longestBufferingMs ?? 0) > thresholds.bufferingWarnMs
  ) {
    return 0xfee75c;
  }
  return 0x57f287;
}

export async function execute(interaction) {
  const snapshot = getPerformanceSnapshot(interaction.inGuild() ? interaction.guildId : null);
  const totalQueueTracks = snapshot.queue.upcomingTracks
    + (snapshot.queue.currentTrack ? 1 : 0);
  const systemUsedGb = Number.isFinite(snapshot.memory.systemUsedRamBytes)
    ? snapshot.memory.systemUsedRamBytes / (1024 ** 3)
    : null;
  const systemTotalGb = Number.isFinite(snapshot.memory.systemTotalRamBytes)
    ? snapshot.memory.systemTotalRamBytes / (1024 ** 3)
    : null;
  const state = snapshot.queue.playing
    ? 'Playing'
    : snapshot.queue.paused
      ? 'Paused'
      : snapshot.queue.exists
        ? 'Idle'
        : 'N/A';

  const embed = new EmbedBuilder()
    .setColor(getStatusColor(snapshot, getPerformanceConfig()))
    .setTitle('📊 BOT PERFORMANCE')
    .addFields(
      {
        name: 'SYSTEM',
        value: [
          `Process CPU (host capacity): ${formatNumber(snapshot.processCpuPercent)}%`,
          `Process CPU (single-core equivalent): ${formatNumber(snapshot.processSingleCoreCpuPercent)}%`,
          `System CPU: ${formatNumber(snapshot.systemCpuPercent)}%`,
          `RAM (RSS): ${formatNumber(snapshot.memory.rssMb)} MB`,
          `Heap Used / Total: ${formatNumber(snapshot.memory.heapUsedMb)} / ${formatNumber(snapshot.memory.heapTotalMb)} MB`,
          `External / Array Buffers: ${formatNumber(snapshot.memory.externalMb)} / ${formatNumber(snapshot.memory.arrayBuffersMb)} MB`,
          `System RAM: ${formatNumber(systemUsedGb)} / ${formatNumber(systemTotalGb)} GB`,
          `Event Loop Mean / P95 / P99 / Max: ${formatNumber(snapshot.eventLoop.meanMs)} / ${formatNumber(snapshot.eventLoop.p95Ms)} / ${formatNumber(snapshot.eventLoop.p99Ms)} / ${formatNumber(snapshot.eventLoop.maxMs)}ms`,
          `Event Loop Utilization: ${formatNumber(snapshot.eventLoop.utilizationPercent)}%`,
          `Peak Process CPU: ${formatNumber(snapshot.processCpuMaxPercent)}%`,
          `Uptime: ${formatUptime(process.uptime())}`,
        ].join('\n'),
      },
      {
        name: 'NETWORK',
        value: [
          `Gateway Ping: ${Number.isFinite(snapshot.gatewayPingMs) ? `${Math.round(snapshot.gatewayPingMs)}ms` : 'N/A'}`,
          `Voice WS Ping: ${Number.isFinite(snapshot.voice.wsPingMs) ? `${Math.round(snapshot.voice.wsPingMs)}ms` : 'N/A'}`,
          'Voice UDP Ping: N/A (API deprecated)',
          `Voice State: ${snapshot.voice.state}`,
          `Disconnects / Reconnects: ${snapshot.voice.disconnectCount} / ${snapshot.voice.reconnectCount}`,
        ].join('\n'),
      },
      {
        name: 'MUSIC',
        value: [
          `Current: ${snapshot.queue.currentTrack ?? 'N/A'}`,
          `Track Duration: ${Number.isFinite(snapshot.queue.trackDurationMs) ? `${formatNumber(snapshot.queue.trackDurationMs / 1000, 0)}s` : 'N/A'}`,
          `Playback Duration: ${Number.isFinite(snapshot.queue.playbackDurationMs) ? `${formatNumber(snapshot.queue.playbackDurationMs / 1000, 0)}s` : 'N/A'}`,
          `Queue: ${totalQueueTracks} tracks`,
          `Repeat: ${snapshot.queue.repeatMode}`,
          `State: ${state}`,
        ].join('\n'),
      },
      {
        name: 'AUDIO',
        value: [
          `Audio State: ${snapshot.audio.state}`,
          `Startup Buffering: ${snapshot.audio.startupBufferingCount} events / ${formatNumber(snapshot.audio.startupBufferingTotalMs, 0)}ms`,
          'Playback Buffering: N/A (AudioPlayer remains Playing; see missed frames)',
          `Total Startup Buffering: ${formatNumber(snapshot.audio.totalBufferingMs, 0)}ms`,
          `Longest Startup Buffering: ${formatNumber(snapshot.audio.longestBufferingMs, 0)}ms`,
          `Missed Frames: ${snapshot.audio.missedFrames ?? 'N/A'}`,
          `Max Sampled Missed Frames: ${snapshot.audio.maxMissedFrames ?? 'N/A'}`,
          `Time To First Audio (estimated): ${snapshot.audio.timeToFirstAudioEstimateMs === null ? 'N/A' : `${formatNumber(snapshot.audio.timeToFirstAudioEstimateMs, 0)}ms`}`,
          `Stream Initialization: ${snapshot.audio.streamInitializationMs === null ? 'N/A' : `${formatNumber(snapshot.audio.streamInitializationMs, 0)}ms`}`,
          `Stream Errors: ${snapshot.audio.streamErrors}`,
          `Voice Reconnects: ${snapshot.voice.reconnectCount} (last ${snapshot.voice.lastReconnectDurationMs === null ? 'N/A' : `${formatNumber(snapshot.voice.lastReconnectDurationMs, 0)}ms`})`,
        ].join('\n'),
      },
    )
    .setTimestamp();

  await interaction.reply({ embeds: [embed] });
}
