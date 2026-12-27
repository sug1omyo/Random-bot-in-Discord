import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchChunk, findLinkedSong, findYouTubeTracks, isLink, parseYouTubeLink } from '../src/music/youtube.js';

const video = { videoId: 'dQw4w9WgXcQ', playlistId: null, index: null, isMix: false };

test('every fixed video link form resolves to the same video', () => {
  for (const link of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/shorts/dQw4w9WgXcQ',
  ]) assert.deepEqual(parseYouTubeLink(link), video, link);
});

test('generated mixes are told apart from fixed playlists', () => {
  const list = (id) => parseYouTubeLink(`https://www.youtube.com/playlist?list=${id}`);
  assert.equal(list('PL4o29bINVT4EG_y-k5jGoOu3-Am8Nvi10').isMix, false);
  assert.equal(list('OLAK5uy_example').isMix, false);
  assert.equal(list('RDCLAK5uy_example').isMix, false);
  assert.equal(list('RDdQw4w9WgXcQ').isMix, true);
  assert.equal(list('RDMMdQw4w9WgXcQ').isMix, true);
});

test('a playlist link points at the song with its index', () => {
  const link = (query) => parseYouTubeLink(`https://www.youtube.com/${query}`);
  assert.equal(link('watch?v=dQw4w9WgXcQ&list=PL123&index=80').index, 80);
  for (const index of ['0', '-3', '2.5', 'abc', '']) assert.equal(link(`watch?v=dQw4w9WgXcQ&index=${index}`).index, null);

  const tracks = ['a', 'b', 'c', 'b', 'd'].map((youtubeId) => ({ metadata: { youtubeId } }));
  const find = (videoId, index) => findLinkedSong(tracks, { videoId, index });
  assert.equal(find('c', 3), 2);
  assert.equal(find('b', null), 1);
  assert.equal(find('b', 4), 3, 'the index picks between two copies');
  assert.equal(find('d', 2), 4, 'the video wins after the playlist changed');
  assert.equal(find(null, 4), 3);
  assert.equal(find('gone', 2), 1);
  assert.equal(find('gone', 9), -1);
  assert.equal(find('gone', null), -1);
});

test('other sites and lookalike hosts are not treated as YouTube', async () => {
  for (const link of [
    'https://open.spotify.com/track/1',
    'https://youtube.com.example.com/watch?v=dQw4w9WgXcQ',
    'https://example.com/?u=youtube.com/watch?v=dQw4w9WgXcQ',
  ]) {
    assert.equal(parseYouTubeLink(link), null, link);
    await assert.rejects(findYouTubeTracks(link), /chỉ nhận link YouTube/);
  }
  assert.equal(isLink('Album/01.mp3'), false);
});

test('mix and unreadable links are refused with an explanation', async () => {
  await assert.rejects(findYouTubeTracks('https://www.youtube.com/playlist?list=RDdQw4w9WgXcQ'), /Mix/);
  await assert.rejects(findYouTubeTracks('https://www.youtube.com/@channel'), /Không đọc được link/);
});

test('a refused download continues from the same byte with a new link', async (t) => {
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(url);
    return url.startsWith('https://new.invalid/')
      ? new Response(Buffer.alloc(100, 1))
      : new Response(null, { status: 403 });
  });
  let renewals = 0;
  const audio = { id: 'dQw4w9WgXcQ', url: 'https://old.invalid/audio?a=1' };
  const chunk = await fetchChunk(audio, 500, 599, async (target) => {
    renewals += 1;
    target.url = 'https://new.invalid/audio?a=1';
  });

  assert.equal(chunk.length, 100);
  assert.equal(renewals, 1);
  assert.deepEqual(requested, [
    'https://old.invalid/audio?a=1&range=500-599',
    'https://new.invalid/audio?a=1&range=500-599',
  ]);
});
