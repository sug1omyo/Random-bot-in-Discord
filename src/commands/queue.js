import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { QueueRepeatMode } from 'discord-player';
import { getExistingGuildQueue, toDisplayDuration } from '../music/musicManager.js';
import { listTotal, trackNumber } from '../music/trackList.js';
import { logMusicError } from '../utils/logger.js';

const DEFAULT_COUNT = 20;
const MAX_COUNT = 500;
const MAX_TITLE_LENGTH = 70;
// Discord allows 4096 characters in one embed description.
const MAX_DESCRIPTION_LENGTH = 4000;
const loopNames = {
  [QueueRepeatMode.OFF]: 'tắt',
  [QueueRepeatMode.TRACK]: 'một bài',
  [QueueRepeatMode.QUEUE]: 'cả danh sách',
};

export const data = new SlashCommandBuilder()
  .setName('queue')
  .setDescription('Xem danh sách nhạc, tính từ bài đang phát')
  .addIntegerOption((option) => option
    .setName('count')
    .setDescription('Số bài muốn xem, ví dụ 50, 100, 200, 300 (bỏ trống là 20)')
    .setMinValue(1)
    .setMaxValue(MAX_COUNT))
  .addIntegerOption((option) => option
    .setName('from')
    .setDescription('Đếm từ bài đang phát: 1 là bài đang phát, 21 là 20 bài sau đó')
    .setMinValue(1));

function describeTrack(track, isCurrent) {
  // Titles arrive with Markdown escaped, so a cut must not leave a lone backslash behind.
  const title = track.title.slice(0, MAX_TITLE_LENGTH).replace(/\\+$/, '');
  const text = `${trackNumber(track)}\\. ${title}${track.duration ? ` · ${toDisplayDuration(track.duration)}` : ''}`;
  return isCurrent ? `▶️ **${text}**` : text;
}

function splitLines(lines) {
  const parts = [];
  let part = '';
  for (const line of lines) {
    if (part && part.length + 1 + line.length > MAX_DESCRIPTION_LENGTH) {
      parts.push(part);
      part = '';
    }
    part += part ? `\n${line}` : line;
  }
  return [...parts, part];
}

const upcomingTracks = (queue) => [queue.currentTrack, ...queue.tracks.toArray()].filter(Boolean);

// Lists songs in playing order. `from` counts from the playing song, which is 1. Returns one embed
// per message, or none when fewer songs are left.
export function buildQueueEmbeds(queue, { from = null, count = null } = {}) {
  const list = upcomingTracks(queue);
  const current = queue.currentTrack;
  const total = listTotal(queue);
  const start = (from ?? 1) - 1;
  if (start >= list.length) return [];

  const end = start + (count ?? DEFAULT_COUNT);
  const shown = list.slice(start, end);
  const footer = [`Bài ${trackNumber(shown[0])}–${trackNumber(shown.at(-1))}`, `Còn ${queue.tracks.size} bài chờ`,
    `Lặp: ${loopNames[queue.repeatMode] ?? 'tắt'}`];
  if (end < list.length) footer.push(`Xem tiếp: /queue from:${end + 1}`);

  const embeds = splitLines(shown.map((track) => describeTrack(track, track === current)))
    .map((part) => new EmbedBuilder().setColor(0x5865f2).setDescription(part));
  embeds[0].setTitle(current ? `📋 Đang phát bài ${trackNumber(current)}/${total}` : `📋 Danh sách có ${total} bài`);
  embeds.at(-1).setFooter({ text: footer.join(' · ') });
  return embeds;
}

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!channel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào kênh thoại trước.');
    return;
  }

  try {
    const queue = getExistingGuildQueue(interaction.guildId, channel);
    if (!queue || (!queue.currentTrack && !queue.tracks.size)) {
      await interaction.editReply('ℹ️ Danh sách đang trống. Dùng `/play` để thêm nhạc.');
      return;
    }
    const [firstEmbed, ...otherEmbeds] = buildQueueEmbeds(queue, {
      from: interaction.options.getInteger('from'),
      count: interaction.options.getInteger('count'),
    });
    if (!firstEmbed) {
      await interaction.editReply(`⚠️ Tính từ bài đang phát chỉ còn **${upcomingTracks(queue).length}** bài.`);
      return;
    }
    await interaction.editReply({ embeds: [firstEmbed], allowedMentions: { parse: [] } });
    for (const embed of otherEmbeds) {
      await interaction.followUp({ embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
  } catch (error) {
    logMusicError('/queue', error);
    await interaction.editReply(`❌ ${error.message || 'Không thể xem danh sách.'}`);
  }
}
