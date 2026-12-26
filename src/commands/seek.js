import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getLibraryDuration } from '../music/localLibrary.js';
import { getExistingGuildQueue, toDisplayDuration, withQueueTask } from '../music/musicManager.js';

export const data = new SlashCommandBuilder()
  .setName('seek')
  .setDescription('Tua đến một thời điểm trong bài đang phát')
  .addIntegerOption((option) => option
    .setName('seconds').setDescription('Số giây tính từ đầu bài').setMinValue(0).setRequired(true));

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!channel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào kênh thoại trước.');
    return;
  }

  try {
    const queue = getExistingGuildQueue(interaction.guildId, channel);
    const track = queue?.currentTrack;
    if (!track || !queue.isPlaying()) {
      await interaction.editReply('Hiện chưa có bài đang phát.');
      return;
    }

    const duration = track.source === 'youtube' ? track.durationMS : await getLibraryDuration(track);
    const target = interaction.options.getInteger('seconds', true) * 1000;
    const message = await withQueueTask(queue, async () => {
      if (queue.currentTrack !== track || !queue.isPlaying()) return 'Bài đang phát đã đổi. Hãy thử lại.';
      if (queue.node.isPaused()) return 'Dùng /resume để tiếp tục phát trước khi tua.';
      if (target >= duration) return `Hãy chọn thời điểm trước ${toDisplayDuration(duration)}.`;
      const seeked = await queue.filters.triggerReplay(target);
      return seeked ? `⏩ Đã tua đến **${toDisplayDuration(target)}**.` : '❌ Không thể tua bài lúc này.';
    });
    await interaction.editReply(message);
  } catch (error) {
    await interaction.editReply(`❌ ${error.message || 'Không thể tua bài.'}`);
  }
}
