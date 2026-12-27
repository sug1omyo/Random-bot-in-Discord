import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { debugQueue, getExistingGuildQueue, skipTracks, withQueueTask } from '../music/musicManager.js';
import { listTotal, trackNumber } from '../music/trackList.js';
import { logMusicError, logger } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('skip')
  .setDescription('Bỏ qua một hoặc nhiều bài nhạc')
  .addIntegerOption((option) => option
    .setName('count')
    .setDescription('Số bài muốn bỏ qua tính từ bài đang phát, ví dụ 1, 2, 10, 20 (bỏ trống là 1)')
    .setMinValue(1)
    .setRequired(false));

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!channel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào kênh thoại trước.');
    return;
  }

  try {
    const count = interaction.options.getInteger('count') ?? 1;
    const queue = getExistingGuildQueue(interaction.guildId, channel);
    const message = queue ? await withQueueTask(queue, () => skip(queue, count)) : 'ℹ️ Hiện không có bài nào để bỏ qua.';
    await interaction.editReply({ content: message, allowedMentions: { parse: [] } });
  } catch (error) {
    logMusicError('/skip', error);
    await interaction.editReply(`❌ ${error.message || 'Không thể bỏ qua bài hiện tại.'}`);
  }
}

function skip(queue, count) {
  if (!queue.currentTrack) return 'ℹ️ Hiện không có bài nào để bỏ qua.';

  const available = queue.tracks.size + 1;
  if (count > available) {
    return `⚠️ Chỉ còn **${available}** bài tính cả bài đang phát, nên không bỏ qua ${count} bài được.`;
  }

  debugQueue(queue, 'BEFORE SKIP');
  const next = skipTracks(queue, count);
  logger.info(`[Music] /skip count=${count}; next=${next?.title ?? 'none'}`);
  return next
    ? `⏭️ Đã bỏ qua **${count}** bài. Phát bài **${trackNumber(next)}/${listTotal(queue)}**: **${next.title}**`
    : `⏭️ Đã bỏ qua **${count}** bài. Danh sách đã hết, dùng \`/previous\` để quay lại.`;
}
