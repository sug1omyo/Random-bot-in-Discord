import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { deleteQueue } from '../music/musicManager.js';
import {
  endNowPlayingSession,
  markNowPlayingSessionStopped,
} from '../music/nowPlayingNotifier.js';
import { leaveVoice } from '../voice/voiceManager.js';

export const data = new SlashCommandBuilder()
  .setName('leave')
  .setDescription('Cho bot rời Voice Channel hiện tại');

export async function execute(interaction) {
  if (!interaction.inGuild()) {
    await interaction.reply({
      content: '❌ Lệnh này chỉ dùng được trong server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  markNowPlayingSessionStopped(interaction.guildId);
  const left = leaveVoice(interaction.guildId, { manual: true });
  deleteQueue(interaction.guildId);
  await endNowPlayingSession(interaction.guildId, 'leave');

  if (!left) {
    await interaction.reply({
      content: 'ℹ️ Bot hiện không ở Voice Channel nào.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply('👋 Đã rời Voice Channel.');
}
