import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { debugQueue, getExistingGuildQueue, toDisplayDuration } from '../music/musicManager.js';
import { isMusicDebugEnabled, logMusicError, logger } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('queue')
  .setDescription('Xem danh sách nhạc đang chờ theo trang')
  .addIntegerOption((option) => option.setName('page').setDescription('Số trang').setMinValue(1));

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

  try {
    const queue = getExistingGuildQueue(interaction.guildId, userChannel);
    if (isMusicDebugEnabled()) {
      logger.info('[Music Queue] /queue inspection');
      logger.info(`[Music Queue] Queue exists: ${Boolean(queue)}`);
      debugQueue(queue, '/queue inspection');
    }
    const currentTrack = queue?.currentTrack;
    const allUpcoming = queue?.tracks.toArray() ?? [];
    const page = interaction.options.getInteger('page') ?? 1;
    const pageSize = 10;
    const pageCount = Math.max(1, Math.ceil(allUpcoming.length / pageSize));
    const offset = (page - 1) * pageSize;
    if (page > pageCount) {
      await interaction.reply({ content: `Hàng chờ có ${pageCount} trang.`, flags: MessageFlags.Ephemeral });
      return;
    }
    const upcoming = allUpcoming.slice(offset, offset + pageSize);

    let message = '📋 Hàng chờ nhạc:\n';
    if (currentTrack) {
      message += `🎵 Đang phát: **${currentTrack.title.slice(0, 120)}** · ${toDisplayDuration(currentTrack.duration)}\n`;
    } else if (allUpcoming.length) {
      const queuedNext = allUpcoming[0];
      message += `🎵 Bài tiếp theo: **${queuedNext.title.slice(0, 120)}**\n`;
    } else {
      message += '🎵 Không có bài nào đang phát.\n';
    }

    if (!allUpcoming.length) {
      message += 'Queue hiện tại đang trống.';
    } else {
      message += `Trang ${page}/${pageCount} · ${allUpcoming.length} bài đang chờ\n`;
      message += upcoming.map((track, index) => `${offset + index + 1}. ${track.title.slice(0, 120)}`).join('\n');
    }

    await interaction.reply({
      content: message,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logMusicError('/queue', error);
    await interaction.reply({
      content: `❌ ${error instanceof Error ? error.message : 'Không thể xem queue.'}`,
      flags: MessageFlags.Ephemeral,
    });
  }
}
