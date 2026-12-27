import { execFile } from 'node:child_process';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Track } from 'discord-player';
import ffmpegPath from 'ffmpeg-static';

export const MAX_QUEUE_TRACKS = 5_000;
const supportedAudio = new Set(['.aac', '.flac', '.m4a', '.mp3', '.ogg', '.opus', '.wav']);
const playlistExtensions = new Set(['.m3u', '.m3u8']);
const libraryDirectory = () => resolve(process.env.MUSIC_LIBRARY_DIR?.trim() || 'music-library');
const extension = (file) => extname(file).toLowerCase();

export class LibraryError extends Error {}

function isInside(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function resolveLocal(root, target) {
  if (!isInside(root, target)) return null;
  try {
    const path = await realpath(target);
    if (isInside(root, path)) return { path, info: await stat(path) };
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  return null;
}

async function readDirectory(root, directory, includePlaylists, files) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((first, second) => first.name.localeCompare(second.name, 'vi', { numeric: true }));
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      await readDirectory(root, path, includePlaylists, files);
    } else if (entry.isFile() && (supportedAudio.has(extension(path))
      || (includePlaylists && playlistExtensions.has(extension(path))))) {
      files.push({ path, name: relative(root, path) });
    }
    if (files.length > MAX_QUEUE_TRACKS && !includePlaylists) return;
  }
}

async function readPlaylist(root, file) {
  const playlist = await open(file, 'r');
  try {
    if ((await playlist.stat()).size > 1_048_576) {
      throw new LibraryError('File playlist vượt quá 1 MB.');
    }
    const contents = await playlist.readFile('utf8');
    const tracks = [];
    let skipped = 0;
    for (const entry of contents.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = entry.trim();
      if (!line || line.startsWith('#')) continue;
      const candidate = resolve(dirname(file), line.replaceAll('\\', sep));
      const local = supportedAudio.has(extension(candidate)) && !line.includes('://')
        ? await resolveLocal(root, candidate)
        : null;
      if (!local?.info.isFile() || !supportedAudio.has(extension(local.path))) {
        skipped += 1;
        continue;
      }
      tracks.push({ path: local.path, name: relative(root, local.path) });
      if (tracks.length > MAX_QUEUE_TRACKS) break;
    }
    return { tracks, skipped };
  } finally {
    await playlist.close();
  }
}

export async function findLibraryTracks(query, player, requestedBy) {
  if (!query || query.includes('://') || query.includes('\0')) {
    throw new LibraryError('Nhập tên bài, thư mục hoặc file .m3u/.m3u8 trong thư viện nhạc.');
  }

  let root;
  try {
    root = await realpath(libraryDirectory());
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new LibraryError('Chưa có thư viện nhạc. Hãy thêm file vào thư mục music-library của bot.');
  }

  const requestedPath = resolve(root, query.replaceAll('\\', sep));
  if (!isInside(root, requestedPath)) throw new LibraryError('Hãy chọn một mục trong thư viện nhạc.');

  let selection = await resolveLocal(root, requestedPath);
  if (!selection) {
    const files = [];
    await readDirectory(root, root, true, files);
    const name = query.toLocaleLowerCase('vi');
    const matches = files.filter((file) => basename(file.path, extension(file.path)).toLocaleLowerCase('vi').includes(name));
    const exact = matches.filter((file) => basename(file.path, extension(file.path)).toLocaleLowerCase('vi') === name);
    const candidates = exact.length ? exact : matches;
    if (candidates.length > 1) {
      const examples = candidates.slice(0, 5).map((file) => file.name.slice(0, 130));
      throw new LibraryError(`Có nhiều mục trùng tên. Hãy nhập đường dẫn trong thư viện:\n${examples.join('\n')}`);
    }
    if (candidates.length === 1) selection = await resolveLocal(root, candidates[0].path);
  }

  if (!selection) throw new LibraryError('Không tìm thấy mục này trong thư viện nhạc.');
  const { path, info } = selection;
  let tracks = [];
  let skipped = 0;
  const isPlaylist = info.isDirectory() || playlistExtensions.has(extension(path));
  if (info.isDirectory()) {
    await readDirectory(root, path, false, tracks);
  } else if (info.isFile() && isPlaylist) {
    ({ tracks, skipped } = await readPlaylist(root, path));
  } else if (info.isFile() && supportedAudio.has(extension(path))) {
    tracks.push({ path, name: relative(root, path) });
  }

  if (!tracks.length) {
    throw new LibraryError(skipped
      ? `Playlist không có bài có thể phát (${skipped} mục thiếu hoặc không hợp lệ).`
      : 'Mục này không có file âm thanh được hỗ trợ.');
  }
  if (tracks.length > MAX_QUEUE_TRACKS) {
    throw new LibraryError(`Playlist vượt quá ${MAX_QUEUE_TRACKS} bài. Hãy chia playlist thành các phần nhỏ hơn.`);
  }

  return {
    tracks: tracks.map((file) => createLibraryTrack(player, requestedBy, file.path)),
    isPlaylist,
    title: path === root ? 'Thư viện nhạc' : basename(path),
    skipped,
  };
}

export function createLibraryTrack(player, requestedBy, path) {
  return new Track(player, {
    title: basename(path, extension(path)),
    source: 'local',
    metadata: { libraryFile: path },
    requestedBy,
  });
}

async function trackPath(track) {
  const root = await realpath(libraryDirectory());
  const path = track.metadata?.libraryFile;
  const local = path && await resolveLocal(root, path);
  if (!local?.info.isFile() || !supportedAudio.has(extension(local.path))) {
    throw new LibraryError('File âm thanh không còn trong thư viện.');
  }
  return local.path;
}

export async function openLibraryStream(track) {
  const file = await open(await trackPath(track), 'r');
  return file.createReadStream();
}

export async function getLibraryDuration(track) {
  if (track.metadata?.durationMs > 0) return track.metadata.durationMs;

  const path = await trackPath(track);
  const timestamp = await new Promise((resolveTimestamp) => {
    execFile(ffmpegPath, ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file', '-i', path],
      { timeout: 5000, windowsHide: true, maxBuffer: 256 * 1024 }, (_error, _stdout, stderr) => {
        resolveTimestamp(stderr.match(/Duration:\s*(\d+:\d{2}:\d{2}(?:\.\d+)?)/)?.[1]);
      });
  });
  if (!timestamp) throw new LibraryError('Không đọc được thời lượng của bài này.');

  const seconds = timestamp.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  track.duration = timestamp.split('.')[0];
  track.metadata.durationMs = Math.round(seconds * 1000);
  return track.metadata.durationMs;
}
