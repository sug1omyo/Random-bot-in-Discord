import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getExistingGuildQueue, withQueueTask } from '../music/musicManager.js';
import { clearWaiting, listTotal, moveWaiting, removeWaiting, trackNumber } from '../music/trackList.js';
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
  if (!queue.tracks.size) return 'Hàng chờ đang trống.';

  const action = options.getSubcommand();
  if (action === 'clear') {
    return `Đã xóa ${clearWaiting(queue)} bài đang chờ.`;
  }

  const from = options.getInteger(action === 'remove' ? 'position' : 'from', true);
  const to = options.getInteger('to');
  const waiting = 'Hãy chọn số của bài đang chờ trong /queue'
    + ` (danh sách có ${listTotal(queue)} bài, đang ở bài ${trackNumber(queue.currentTrack)}).`;

  if (action === 'remove') {
    const track = removeWaiting(queue, from);
    return track ? `Đã xóa **${track.title}** khỏi hàng chờ.` : waiting;
  }

  const track = moveWaiting(queue, from, to);
  return track ? `Đã chuyển **${track.title}** từ vị trí ${from} đến ${to}.` : waiting;
}
