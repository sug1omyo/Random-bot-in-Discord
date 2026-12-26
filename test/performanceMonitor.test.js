import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateProcessCpuPercent,
  calculateSystemCpuPercent,
  getPerformanceConfig,
  getPerformanceSnapshot,
  initializePerformanceMonitor,
  sanitizeDiagnosticText,
  stopPerformanceMonitor,
} from '../src/utils/performanceMonitor.js';

test('process CPU reports host-capacity and single-core percentages separately', () => {
  const result = calculateProcessCpuPercent(500_000, 1_000_000_000, 4);
  assert.deepEqual(result, {
    hostCapacityPercent: 12.5,
    singleCorePercent: 50,
  });
});

test('process CPU rejects invalid sampling intervals', () => {
  assert.deepEqual(calculateProcessCpuPercent(100, 0, 4), {
    hostCapacityPercent: null,
    singleCorePercent: null,
  });
});

test('system CPU uses the idle-time delta across the sample interval', () => {
  assert.equal(
    calculateSystemCpuPercent(
      { user: 100, nice: 0, sys: 100, idle: 800, irq: 0 },
      { user: 150, nice: 0, sys: 150, idle: 900, irq: 0 },
    ),
    50,
  );
});

test('performance monitor exposes the configured defaults', () => {
  assert.deepEqual(getPerformanceConfig({}), {
    enabled: true,
    intervalMs: 30_000,
    cpuWarnPercent: 80,
    ramWarnMb: 1_024,
    eventLoopWarnMs: 50,
    eventLoopCriticalMs: 100,
    gatewayPingWarnMs: 200,
    voicePingWarnMs: 150,
    bufferingWarnMs: 500,
  });
});

test('diagnostic logs redact signed stream URLs and credential values', () => {
  const result = sanitizeDiagnosticText(
    'stream https://r1.googlevideo.com/videoplayback?signature=secret&expire=123 Authorization: Bearer abc123',
  );
  assert.ok(!result.includes('secret'));
  assert.ok(!result.includes('abc123'));
  assert.ok(result.includes('googlevideo.com/videoplayback'));
});

test('monitor snapshots live gateway and process metrics and can stop cleanly', () => {
  const previous = process.env.PERFORMANCE_MONITOR_ENABLED;
  process.env.PERFORMANCE_MONITOR_ENABLED = 'true';
  const queue = {
    currentTrack: { title: 'test track', durationMS: 60_000 },
    tracks: { size: 2 },
    repeatMode: 0,
    isPlaying: () => true,
    node: { isPaused: () => false },
    dispatcher: { audioPlayer: { state: { status: 'playing', missedFrames: 3 } } },
  };
  try {
    initializePerformanceMonitor(
      { ws: { ping: 42 } },
      {
        playerProvider: () => ({
          nodes: {
            get: () => queue,
            cache: { find: () => queue },
          },
        }),
        voiceConnectionProvider: () => null,
      },
    );
    const snapshot = getPerformanceSnapshot('test-guild');
    assert.equal(snapshot.gatewayPingMs, 42);
    assert.equal(snapshot.audio.playbackBufferingCount, null);
    assert.equal(snapshot.audio.playbackBufferingTotalMs, null);
    assert.equal(snapshot.audio.missedFrames, 3);
    assert.ok(Number.isFinite(snapshot.memory.rssMb));
    assert.ok(Number.isFinite(snapshot.memory.arrayBuffersMb));
    assert.ok(Number.isFinite(snapshot.memory.systemTotalRamBytes));
    stopPerformanceMonitor();
  } finally {
    stopPerformanceMonitor();
    if (previous === undefined) {
      delete process.env.PERFORMANCE_MONITOR_ENABLED;
    } else {
      process.env.PERFORMANCE_MONITOR_ENABLED = previous;
    }
  }
});
