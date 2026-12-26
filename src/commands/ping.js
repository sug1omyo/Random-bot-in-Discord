import { SlashCommandBuilder } from 'discord.js';
import { getPerformanceSnapshot } from '../utils/performanceMonitor.js';

export const data = new SlashCommandBuilder()
  .setName('ping')
  .setDescription('Kiểm tra độ trễ Gateway và Voice');

function formatPing(value) {
  return Number.isFinite(value) ? `${Math.round(value)}ms` : 'N/A';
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

export async function execute(interaction) {
  const snapshot = getPerformanceSnapshot(interaction.inGuild() ? interaction.guildId : null);
  await interaction.reply({
    content: [
      '🏓 Pong!',
      '',
      `Gateway Ping: ${formatPing(snapshot.gatewayPingMs)}`,
      `Voice WS Ping: ${formatPing(snapshot.voice.wsPingMs)}`,
      `Voice UDP Ping: ${formatPing(snapshot.voice.udpPingMs)}`,
      '',
      `Bot Uptime: ${formatUptime(process.uptime())}`,
    ].join('\n'),
  });
}
