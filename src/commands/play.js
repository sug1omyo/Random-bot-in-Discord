import { escapeMarkdown, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { findLibraryTracks, LibraryError } from '../music/localLibrary.js';
import { getPlayer } from '../music/player.js';
import { findYouTubeTracks, isLink } from '../music/youtube.js';
import { enqueueTracks, getGuildQueue } from '../music/musicManager.js';
import { setNowPlayingSessionChannel } from '../music/nowPlayingNotifier.js';
import { logMusicError } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('play')
  .setDescription('Phát link YouTube hoặc nhạc trong thư viện')
  .addStringOption((option) => option
    .setName('query')
    .setDescription('Link video/playlist YouTube, hoặc tên bài, thư mục, file .m3u8')
    .setMaxLength(512)
    .setRequired(true));

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const userChannel = interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;
  if (!userChannel?.isVoiceBased()) {
    await interaction.editReply('❌ Bạn cần vào một kênh thoại trước.');
    return;
  }

  try {
    const query = interaction.options.getString('query', true).trim();
    const findTracks = isLink(query) ? findYouTubeTracks : findLibraryTracks;
    const selection = await findTracks(query, getPlayer(), interaction.user);
    const queue = await getGuildQueue(interaction.guild, userChannel);
    setNowPlayingSessionChannel(interaction.guildId, interaction.channel);
    queue.metadata.textChannelId = interaction.channelId;
    // A link to one song of a playlist plays that song now, so it takes over from the current list.
    const replace = Boolean(selection.playNow && (queue.currentTrack || queue.tracks.size));
    const startIndex = selection.startIndex ?? 0;
    const startsNow = await enqueueTracks(queue, selection.tracks, startIndex, { replace });

    const title = escapeMarkdown(selection.title.slice(0, 160));
    const missing = selection.skipped ? ` Bỏ qua ${selection.skipped} mục thiếu hoặc không hợp lệ.` : '';
    const unavailable = selection.unavailable
      ? ` Danh sách còn ${selection.unavailable} video đã bị xóa hoặc riêng tư nên không phát được.`
      : '';
    const truncated = selection.truncated ? ' Playlist dài hơn nên chỉ lấy phần đầu.' : '';
    const count = selection.tracks.length;
    const firstTitle = escapeMarkdown(selection.tracks[startIndex].title.slice(0, 160));
    const start = startsNow ? ` và phát từ bài **${startIndex + 1}/${count}**: **${firstTitle}**` : ' vào hàng chờ';
    const replaced = replace ? ' Danh sách cũ đã được thay bằng danh sách này.' : '';
    const note = selection.note ? `\n${selection.note}` : '';
    await interaction.editReply({
      content: selection.isPlaylist
        ? `📃 Đã thêm **${count}** bài từ **${title}**${start}.${replaced}${missing}${unavailable}${truncated}${note}`
        : `${startsNow ? '▶️ Phát ngay' : '🎵 Đã thêm vào hàng chờ'}: **${selection.tracks[0].title}**${note}`,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (!(error instanceof LibraryError)) logMusicError(`/play in guild ${interaction.guildId}`, error);
    else if (error.cause) logMusicError('YouTube lookup', error.cause);
    await interaction.editReply({
      content: `❌ ${error instanceof LibraryError ? error.message : 'Không thể thêm nhạc. Hãy kiểm tra kênh thoại và thử lại.'}`,
      allowedMentions: { parse: [] },
    });
  }
}
