import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getExistingGuildQueue, withQueueTask } from '../music/musicManager.js';
import { logMusicError } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('queue-edit')
  .setDescription('Sửa các bài trong hàng chờ nhạc')
  .addSubcommand((command) => command
    .setName('remove').setDescription('Xóa một bài đang chờ')
    .addIntegerOption((option) => option.setName('position').setDescription('Số thứ tự trong /queue').setMinValue(1).setRequired(true)))
  .addSubcommand((command) => command
    .setName('move').setDescription('Đổi vị trí một bài đang chờ')
    .addIntegerOption((option) => option.setName('from').setDescription('Vị trí hiện tại').setMinValue(1).setRequired(true))
    .addIntegerOption((option) => option.setName('to').setDescription('Vị trí mới').setMinValue(1).setRequired(true)))
  .addSubcommand((command) => command
    .setName('clear').setDescription('Xóa các bài đang chờ và giữ bài đang phát'));

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!channel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào kênh thoại trước.');
    return;
  }

  try {
    const queue = getExistingGuildQueue(interaction.guildId, channel);
    const message = queue ? await withQueueTask(queue, () => editQueue(queue, interaction.options)) : 'Hàng chờ đang trống.';
    await interaction.editReply({ content: message, allowedMentions: { parse: [] } });
  } catch (error) {
    logMusicError('/queue-edit', error);
    await interaction.editReply(`❌ ${error.message || 'Không thể sửa hàng chờ.'}`);
  }
}

function editQueue(queue, options) {
  const count = queue.tracks.size;
  if (!count) return 'Hàng chờ đang trống.';

  const action = options.getSubcommand();
  if (action === 'clear') {
    queue.clear();
    return `Đã xóa ${count} bài đang chờ.`;
  }

  const from = options.getInteger(action === 'remove' ? 'position' : 'from', true);
  const to = options.getInteger('to');
  if (from > count || to > count) return `Hãy chọn số thứ tự từ 1 đến ${count} trong /queue.`;

  if (action === 'remove') {
    const track = queue.removeTrack(from - 1);
    return `Đã xóa **${track.title}** khỏi hàng chờ.`;
  }

  if (from !== to) queue.moveTrack(from - 1, to - 1);
  return `Đã chuyển bài từ vị trí ${from} đến ${to}.`;
}
