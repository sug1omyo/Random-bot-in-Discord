import { logger } from './logger.js';

// A packet is due every 20ms. Listeners start to hear a delay at a few frames.
const STALL_MS = 80;

// Logs why a song stutters: packets leaving the bot late (the voice library then sends the backlog in
// a burst), or FFmpeg having no audio ready (the library fills in silence).
export function watchAudioStalls(audioPlayer, now = () => performance.now()) {
  const dispatch = audioPlayer._stepDispatch?.bind(audioPlayer);
  const prepare = audioPlayer._stepPrepare?.bind(audioPlayer);
  if (!dispatch || !prepare) {
    logger.warn('[Stall] Cannot watch audio timing with this @discordjs/voice version');
    return;
  }

  let sentAt = null;
  let sentCpu = null;
  let missed = 0;
  const where = () => {
    const { resource, playbackDuration = 0 } = audioPlayer.state;
    return `at ${(playbackDuration / 1000).toFixed(1)}s of ${resource?.metadata?.title ?? 'unknown track'}`;
  };

  audioPlayer._stepDispatch = () => {
    if (audioPlayer.state.status === 'playing') {
      const time = now();
      if (sentAt !== null && time - sentAt >= STALL_MS) {
        // CPU close to the gap means the bot's own code was busy; far below it, the bot was waiting on Windows.
        const { user, system } = process.cpuUsage(sentCpu);
        logger.warn(`[Stall] Audio sent ${Math.round(time - sentAt)}ms after the previous packet (bot CPU ${Math.round((user + system) / 1000)}ms) ${where()}`);
      }
      sentAt = time;
      sentCpu = process.cpuUsage();
    }
    dispatch();
  };

  audioPlayer._stepPrepare = () => {
    prepare();
    const { status, missedFrames = 0 } = audioPlayer.state;
    if (status !== 'playing') return;
    if (missed && !missedFrames) logger.warn(`[Stall] No audio ready from FFmpeg for ${missed * 20}ms ${where()}`);
    missed = missedFrames;
  };

  // Pauses and song changes are not stalls.
  audioPlayer.on('stateChange', (_oldState, newState) => {
    if (newState.status === 'playing') return;
    sentAt = null;
    missed = 0;
  });
}
