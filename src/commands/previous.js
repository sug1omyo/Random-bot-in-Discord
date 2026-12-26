import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getExistingGuildQueue, withQueueTask } from '../music/musicManager.js';

export const data = new SlashCommandBuilder()
  .setName('previous')
  .setDescription('Phát lại bài nhạc trước đó');

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!channel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào kênh thoại trước.');
    return;
  }

  try {
    const queue = getExistingGuildQueue(interaction.guildId, channel);
    const message = queue ? await withQueueTask(queue, async () => {
      if (!queue.history.tracks.size) return 'Chưa có bài trước đó để phát lại.';
      if (queue.currentTrack && !queue.getCapacity()) return 'Hàng chờ đang đầy. Hãy xóa bớt một bài trước.';
      await queue.history.previous();
      return '⏮️ Phát lại bài trước đó.';
    }) : 'Chưa có bài trước đó để phát lại.';
    await interaction.editReply(message);
  } catch (error) {
    await interaction.editReply(`❌ ${error.message || 'Không thể phát lại bài trước.'}`);
  }
}
