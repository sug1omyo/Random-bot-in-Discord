import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { debugQueue, getExistingGuildQueue } from '../music/musicManager.js';
import { logMusicError, logger } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('shuffle')
  .setDescription('Xáo trộn một lần các bài đang chờ');

export async function execute(interaction) {
  if (!interaction.inGuild()) {
    await interaction.reply({
      content: '❌ Lệnh này chỉ dùng được trong server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const voiceState = interaction.guild.voiceStates.cache.get(interaction.user.id);
  const userChannel = voiceState?.channelId
    ? await interaction.guild.channels.fetch(voiceState.channelId)
    : null;

  if (!userChannel?.isVoiceBased()) {
    await interaction.reply({
      content: '❌ Bạn cần vào một Voice Channel trước.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const queue = getExistingGuildQueue(interaction.guildId, userChannel);
    if (!queue) {
      await interaction.editReply('ℹ️ Hiện chưa có hàng chờ nhạc để xáo trộn.');
      return;
    }

    const entry = queue.tasksQueue.acquire();
    let queuedTrackCount;
    try {
      await entry.getTask();
      queuedTrackCount = queue.tracks.size;
      if (queue.deleted) throw new Error('Hàng chờ đã bị đóng.');
      if (queuedTrackCount >= 2) {
        debugQueue(queue, 'BEFORE SHUFFLE');
        queue.disableShuffle();
        queue.tracks.shuffle();
        logger.info(`[Music] Queue shuffled once: ${queuedTrackCount} tracks`);
        debugQueue(queue, 'AFTER SHUFFLE');
      }
    } finally {
      queue.tasksQueue.release();
    }

    if (queuedTrackCount < 2) {
      await interaction.editReply('ℹ️ Cần ít nhất 2 bài đang chờ để xáo trộn.');
      return;
    }

    await interaction.editReply(`🔀 Đã xáo trộn một lần **${queuedTrackCount}** bài đang chờ. Bài đang phát không bị thay đổi.`);
  } catch (error) {
    logMusicError('/shuffle', error);
    await interaction.editReply({
      content: `❌ ${error instanceof Error ? error.message : 'Không thể xáo trộn hàng chờ.'}`,
    });
  }
}
