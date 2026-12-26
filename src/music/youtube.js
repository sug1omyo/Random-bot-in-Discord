import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { Track } from 'discord-player';
import { Constants, Innertube, Log } from 'youtubei.js';
import { LibraryError, MAX_QUEUE_TRACKS } from './localLibrary.js';

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const VIDEO_ID = /^[\w-]{11}$/;
const PLAYLIST_ID = /^[\w-]{2,}$/;
const CLIENT_LIFETIME_MS = 6 * 60 * 60_000;
const CHUNK_BYTES = 1024 * 1024;
const CHUNK_RETRY_DELAYS_MS = [1_000, 3_000, 8_000];
const REQUEST_TIMEOUT_MS = 20_000;
const PLAYLIST_TIMEOUT_MS = 90_000;
// Returns plain audio URLs for public videos, so no sign-in or token is involved.
const AUDIO_CLIENT = 'VISIONOS';

Log.setLevel(Log.Level.ERROR);

let clientPromise = null;
let clientCreatedAt = 0;

// A bot that runs for weeks must not keep the session from its first day.
function getClient() {
  if (!clientPromise || Date.now() - clientCreatedAt > CLIENT_LIFETIME_MS) {
    clientCreatedAt = Date.now();
    const created = Innertube.create({ retrieve_player: false });
    clientPromise = created;
    created.catch(() => {
      if (clientPromise === created) clientPromise = null;
    });
  }
  return clientPromise;
}

function withTimeout(promise, milliseconds) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('YouTube request timed out')), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Mixes are generated per viewer. RDCLAK playlists are the exception: YouTube Music curates them.
const isGeneratedMix = (playlistId) => playlistId.startsWith('RD') && !playlistId.startsWith('RDCLAK');

export const isLink = (query) => /^https?:\/\//i.test(query);

export function parseYouTubeLink(query) {
  let url;
  try {
    url = new URL(query);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname.split('/').filter(Boolean);
  let videoId = null;
  if (host === 'youtu.be') videoId = path[0];
  else if (!YOUTUBE_HOSTS.has(host)) return null;
  else if (path[0] === 'watch') videoId = url.searchParams.get('v');
  else if (['shorts', 'live', 'embed'].includes(path[0])) videoId = path[1];

  const list = url.searchParams.get('list');
  const playlistId = list && PLAYLIST_ID.test(list) ? list : null;
  return {
    videoId: videoId && VIDEO_ID.test(videoId) ? videoId : null,
    playlistId,
    isMix: Boolean(playlistId && isGeneratedMix(playlistId)),
  };
}

const videoUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const units = hours > 0 ? [hours, minutes, totalSeconds % 60] : [minutes, totalSeconds % 60];
  return units.map((unit) => String(unit).padStart(2, '0')).join(':');
}

function createTrack(player, requestedBy, { id, title, author, duration }) {
  return new Track(player, {
    title: title || 'Không rõ tên',
    author: author || '',
    url: videoUrl(id),
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    duration: duration || '',
    source: 'youtube',
    metadata: { youtubeId: id },
    requestedBy,
  });
}

// Throws LibraryError when the video itself cannot be played, so callers know not to retry.
async function getPlayableInfo(id) {
  const client = await getClient();
  let info;
  try {
    info = await client.getBasicInfo(id, { client: AUDIO_CLIENT });
  } catch (error) {
    if (/unavailable/i.test(error.message)) {
      throw new LibraryError('Video này không tồn tại hoặc đã bị xóa.');
    }
    throw error;
  }

  if (info.basic_info.is_live || info.basic_info.is_upcoming) {
    throw new LibraryError('Bot chưa hỗ trợ livestream. Hãy dùng link video thường.');
  }
  const status = info.playability_status?.status;
  if (status === 'LOGIN_REQUIRED') {
    throw new LibraryError('Video này ở chế độ riêng tư hoặc giới hạn độ tuổi nên bot không phát được.');
  }
  if (status !== 'OK') {
    throw new LibraryError('YouTube không cho phát video này (có thể bị chặn theo khu vực).');
  }
  return info;
}

function readPlaylistVideo(video) {
  const badges = (video.content_image?.overlays ?? []).flatMap((overlay) => overlay.badges ?? []);
  return {
    id: video.content_id ?? video.id,
    title: video.metadata?.title?.text ?? video.title?.text,
    author: video.metadata?.metadata?.metadata_rows?.[0]?.metadata_parts?.[0]?.text?.text ?? video.author?.name,
    duration: badges.map((badge) => badge.text).find((text) => /^\d+(:\d{2})+$/.test(text)) ?? video.duration?.text,
  };
}

async function findPlaylist(playlistId, player, requestedBy) {
  const client = await getClient();
  let page;
  try {
    page = await client.getPlaylist(playlistId);
  } catch (error) {
    if (/does not exist/i.test(error.message)) {
      throw new LibraryError('Playlist không tồn tại hoặc đang ở chế độ riêng tư.');
    }
    throw error;
  }

  const title = page.info.title || 'Playlist YouTube';
  const tracks = [];
  let skipped = 0;
  let truncated = false;
  for (;;) {
    for (const video of page.videos) {
      const details = readPlaylistVideo(video);
      if (!VIDEO_ID.test(details.id ?? '') || /^\[(private|deleted) video\]$/i.test(details.title ?? '')) {
        skipped += 1;
      } else if (tracks.length < MAX_QUEUE_TRACKS) {
        tracks.push(createTrack(player, requestedBy, details));
      } else {
        truncated = true;
      }
    }
    if (!page.has_continuation) break;
    if (tracks.length >= MAX_QUEUE_TRACKS) {
      truncated = true;
      break;
    }
    page = await page.getContinuation();
  }

  if (!tracks.length) throw new LibraryError('Playlist này không có video nào phát được.');
  return { tracks, isPlaylist: true, title, skipped, truncated };
}

export async function findYouTubeTracks(query, player, requestedBy) {
  const link = parseYouTubeLink(query);
  if (!link) throw new LibraryError('Bot chỉ nhận link YouTube. Hãy dán link video hoặc playlist YouTube.');

  const { videoId, playlistId, isMix } = link;
  try {
    if (videoId) {
      const { basic_info: info } = await withTimeout(getPlayableInfo(videoId), REQUEST_TIMEOUT_MS);
      const track = createTrack(player, requestedBy, {
        id: videoId,
        title: info.title,
        author: info.author,
        duration: info.duration ? formatDuration(info.duration) : '',
      });
      let note = '';
      if (isMix) note = 'Link này là mix YouTube tự tạo nên bot chỉ thêm bài trong link.';
      else if (playlistId) note = `Muốn thêm cả playlist, dùng: <https://www.youtube.com/playlist?list=${playlistId}>`;
      return { tracks: [track], isPlaylist: false, title: track.title, skipped: 0, note };
    }
    if (isMix) {
      throw new LibraryError('Mix do YouTube tự tạo thay đổi theo từng người nên bot không thêm được. Hãy dùng link playlist công khai.');
    }
    if (playlistId) return await withTimeout(findPlaylist(playlistId, player, requestedBy), PLAYLIST_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof LibraryError) throw error;
    throw new LibraryError('Không kết nối được YouTube. Hãy thử lại sau ít phút.', { cause: error });
  }
  throw new LibraryError('Không đọc được link YouTube này. Hãy dán link video hoặc playlist.');
}

async function fetchChunk(url, start, end) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(`${url}&range=${start}-${end}`, {
        headers: Constants.STREAM_HEADERS,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`YouTube audio request failed with status ${response.status}`);
      const chunk = Buffer.from(await response.arrayBuffer());
      if (chunk.length !== end - start + 1) throw new Error('YouTube audio response was incomplete');
      return chunk;
    } catch (error) {
      if (attempt >= CHUNK_RETRY_DELAYS_MS.length) throw error;
      await delay(CHUNK_RETRY_DELAYS_MS[attempt]);
    }
  }
}

// Small complete requests survive short network drops, and a paused song holds no open connection.
async function* readAudio(url, length, firstChunk) {
  yield firstChunk;
  for (let start = firstChunk.length; start < length; start += CHUNK_BYTES) {
    yield await fetchChunk(url, start, Math.min(start + CHUNK_BYTES, length) - 1);
  }
}

export async function openYouTubeStream(track) {
  const info = await withTimeout(getPlayableInfo(track.metadata.youtubeId), REQUEST_TIMEOUT_MS);
  const format = info.chooseFormat({ type: 'audio', quality: 'best', format: 'any' });
  const length = Number(format.content_length);
  if (!format.url || !length) throw new Error('YouTube returned no direct audio for this video');

  const url = `${format.url}&cpn=${info.cpn}`;
  const firstChunk = await fetchChunk(url, 0, Math.min(CHUNK_BYTES, length) - 1);
  return Readable.from(readAudio(url, length, firstChunk), { objectMode: false, highWaterMark: CHUNK_BYTES });
}

export async function isYouTubeReachable() {
  try {
    const response = await fetch('https://www.youtube.com/generate_204', { signal: AbortSignal.timeout(5_000) });
    return response.ok;
  } catch {
    return false;
  }
}
