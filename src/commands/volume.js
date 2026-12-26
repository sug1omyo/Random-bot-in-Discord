import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getExistingGuildQueue, withQueueTask } from '../music/musicManager.js';

export const data = new SlashCommandBuilder()
  .setName('volume')
  .setDescription('Xem hoặc chỉnh âm lượng nhạc')
  .addIntegerOption((option) => option
    .setName('percent').setDescription('Âm lượng từ 0 đến 100%').setMinValue(0).setMaxValue(100));

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!channel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào kênh thoại trước.');
    return;
  }

  try {
    const queue = getExistingGuildQueue(interaction.guildId, channel);
    const percent = interaction.options.getInteger('percent');
    const message = queue ? await withQueueTask(queue, () => {
      if (!queue.isPlaying()) return 'Hiện chưa có bài đang phát.';
      if (percent === null) return `🔊 Âm lượng hiện tại: **${queue.node.volume}%**.`;
      return queue.node.setVolume(percent) ? `🔊 Âm lượng: **${percent}%**.` : '❌ Không thể đổi âm lượng lúc này.';
    }) : 'Hiện chưa có bài đang phát.';
    await interaction.editReply(message);
  } catch (error) {
    await interaction.editReply(`❌ ${error.message || 'Không thể chỉnh âm lượng.'}`);
  }
}
