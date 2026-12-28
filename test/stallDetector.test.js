import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { logger } from '../src/utils/logger.js';
import { watchAudioStalls } from '../src/utils/stallDetector.js';

test('reports late packets and missing audio, but not pauses', (context) => {
  const warnings = [];
  context.mock.method(logger, 'warn', (message) => warnings.push(message));

  const audioPlayer = new EventEmitter();
  audioPlayer.state = { status: 'playing', playbackDuration: 0, missedFrames: 0 };
  audioPlayer._stepDispatch = () => {};
  audioPlayer._stepPrepare = () => {};

  let time = 0;
  watchAudioStalls(audioPlayer, () => time);
  const sendAt = (value) => {
    time = value;
    audioPlayer._stepDispatch();
  };

  sendAt(0);
  sendAt(20);
  assert.equal(warnings.length, 0);

  sendAt(320);
  assert.match(warnings[0], /300ms after the previous packet/);

  audioPlayer.emit('stateChange', audioPlayer.state, { status: 'paused' });
  sendAt(5000);
  assert.equal(warnings.length, 1);

  audioPlayer.state.missedFrames = 3;
  audioPlayer._stepPrepare();
  audioPlayer.state.missedFrames = 0;
  audioPlayer._stepPrepare();
  assert.match(warnings[1], /No audio ready from FFmpeg for 60ms/);
});
