import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getExistingGuildQueue, playPrevious, withQueueTask } from '../music/musicManager.js';
import { listTotal, trackNumber } from '../music/trackList.js';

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
    const message = queue ? await withQueueTask(queue, () => {
      const track = playPrevious(queue);
      return track
        ? `⏮️ Phát lại bài **${trackNumber(track)}/${listTotal(queue)}**: **${track.title}**`
        : 'Chưa có bài trước đó để phát lại.';
    }) : 'Chưa có bài trước đó để phát lại.';
    await interaction.editReply({ content: message, allowedMentions: { parse: [] } });
  } catch (error) {
    await interaction.editReply(`❌ ${error.message || 'Không thể phát lại bài trước.'}`);
  }
}
