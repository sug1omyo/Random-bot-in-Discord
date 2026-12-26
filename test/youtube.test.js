import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findYouTubeTracks, isLink, parseYouTubeLink } from '../src/music/youtube.js';

const video = { videoId: 'dQw4w9WgXcQ', playlistId: null, isMix: false };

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
