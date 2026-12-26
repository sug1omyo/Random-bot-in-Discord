import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { QueueRepeatMode } from 'discord-player';
import { debugQueue, getExistingGuildQueue } from '../music/musicManager.js';
import { isMusicDebugEnabled, logMusicError, logger } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('skip')
  .setDescription('Bỏ qua một hoặc nhiều bài nhạc')
  .addIntegerOption((option) => option
    .setName('count')
    .setDescription('Số bài bỏ qua, tính cả bài đang phát (mặc định 1)')
    .setMinValue(1)
    .setRequired(false));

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
    const count = interaction.options.getInteger('count') ?? 1;
    const queue = getExistingGuildQueue(interaction.guildId, userChannel);
    if (!queue) {
      await interaction.editReply('ℹ️ Hiện không có bài nào để bỏ qua.');
      return;
    }

    const entry = queue.tasksQueue.acquire();
    let response;
    try {
      await entry.getTask();
      const current = queue.currentTrack;
      const upcoming = queue.tracks.toArray();
      if (queue.deleted || !current || !queue.dispatcher || !queue.isPlaying()) {
        response = current
          ? 'ℹ️ Bài đang được tải. Hãy thử lại sau vài giây.'
          : 'ℹ️ Hiện không có bài đang phát để bỏ qua.';
      } else if (!Number.isSafeInteger(count) || count < 1 || count > upcoming.length + 1) {
        response = `⚠️ Chỉ có ${upcoming.length + 1} bài có thể bỏ qua (tính cả bài hiện tại). Queue không thay đổi.`;
      } else {
        debugQueue(queue, 'BEFORE SKIP');
        const target = upcoming[count - 1];
        if (!target || queue.repeatMode === QueueRepeatMode.TRACK) queue.setRepeatMode(QueueRepeatMode.OFF);
        const skipped = !target ? queue.node.stop() : count === 1 ? queue.node.skip() : queue.node.skipTo(count - 1);
        logger.info(`[Music] /skip count=${count}; current=${current.title}; target=${target?.title ?? 'none'}; result=${skipped}`);
        if (isMusicDebugEnabled()) {
          setTimeout(() => debugQueue(queue, 'AFTER SKIP'), 200);
        }
        response = skipped
          ? `⏭️ Đã bỏ qua **${count}** bài.${target ? ` Tiếp theo: **${target.title}**.` : ' Hàng chờ đã hết.'}`
          : '❌ Không thể bỏ qua bài hiện tại.';
      }
    } finally {
      queue.tasksQueue.release();
    }
    await interaction.editReply({ content: response, allowedMentions: { parse: [] } });
  } catch (error) {
    logMusicError('/skip', error);
    await interaction.editReply(`❌ ${error instanceof Error ? error.message : 'Không thể bỏ qua bài hiện tại.'}`);
  }
}
