import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MediaProbeInfo } from '@clipflow/shared';
import {
  buildOptimizeFfmpegArgs,
  formatFfmpegError,
  optimizeVideoForPlatforms,
  probeVideo,
  resolveFfmpegThreadBudget,
} from '../src/services/media.js';

function makeProbe(overrides: Partial<MediaProbeInfo> = {}): MediaProbeInfo {
  return {
    durationSec: 22.08,
    width: 1080,
    height: 1920,
    rotation: 0,
    fps: 30,
    videoCodec: 'hevc',
    audioCodec: 'aac',
    audioSampleRate: 44100,
    bitrateKbps: 7405,
    fileSizeBytes: 20_400_000,
    hasFaststartMoov: false,
    ...overrides,
  };
}

describe('media FFmpeg resource limits & platform optimization', () => {
  it('resolveFfmpegThreadBudget defaults to 2 and clamps FFMPEG_THREADS', () => {
    const prev = process.env.FFMPEG_THREADS;
    try {
      delete process.env.FFMPEG_THREADS;
      assert.equal(resolveFfmpegThreadBudget(), 2);

      process.env.FFMPEG_THREADS = '4';
      assert.equal(resolveFfmpegThreadBudget(), 4);

      process.env.FFMPEG_THREADS = '64';
      assert.equal(resolveFfmpegThreadBudget(), 8);

      process.env.FFMPEG_THREADS = 'invalid';
      assert.equal(resolveFfmpegThreadBudget(), 2);
    } finally {
      if (prev === undefined) delete process.env.FFMPEG_THREADS;
      else process.env.FFMPEG_THREADS = prev;
    }
  });

  it('caps threads and libx264 lookahead memory when transcoding HEVC to H.264', () => {
    const { action, args } = buildOptimizeFfmpegArgs(
      '/in.mp4',
      '/out.mp4',
      makeProbe({ videoCodec: 'hevc', audioCodec: 'aac' }),
      2
    );
    assert.equal(action, 'TRANSCODE_H264_AAC');
    assert.ok(args.includes('-nostdin'));
    assert.ok(args.includes('-hide_banner'));
    assert.ok(args.includes('error'));
    assert.ok(args.includes('-filter_threads'));
    assert.equal(
      args[args.indexOf('-x264-params') + 1],
      'threads=2:lookahead-threads=1:rc-lookahead=10:ref=1:bframes=2'
    );
    assert.ok(args.includes('handler_name=SoundHandler'));
  });

  it('omits audio stream flags for silent videos in both REMUX and TRANSCODE paths', () => {
    const remux = buildOptimizeFfmpegArgs(
      '/silent_h264.mp4',
      '/out_remux.mp4',
      makeProbe({ videoCodec: 'h264', audioCodec: null }),
      2
    );
    assert.equal(remux.action, 'REMUX_FASTSTART');
    assert.ok(!remux.args.some((a) => a.includes('SoundHandler') || a === '-c:a'));

    const transcode = buildOptimizeFfmpegArgs(
      '/silent_hevc.mp4',
      '/out_transcode.mp4',
      makeProbe({ videoCodec: 'hevc', audioCodec: null }),
      2
    );
    assert.equal(transcode.action, 'TRANSCODE_H264_AAC');
    assert.ok(!transcode.args.some((a) => a.includes('SoundHandler') || a === '-c:a'));
  });

  it('formats SIGKILL OOM errors clearly without dumping FFmpeg build flags', () => {
    const formatted = formatFfmpegError(
      {
        killed: true,
        signal: 'SIGKILL',
        stderr:
          'ffmpeg version 5.1.9 Copyright\n  libavutil 57. 28.100\nframe= 120 fps=24 q=28.0 size= 512kB',
      },
      'Video optimization'
    );
    assert.match(formatted.message, /SIGKILL|หน่วยความจำไม่พอ/);
    assert.doesNotMatch(formatted.message, /ffmpeg version 5\.1\.9/);
  });

  it('transcodes real non-h264 with-audio and silent clips cleanly via FFmpeg with faststart and no leftover temp files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-media-opt-'));
    try {
      const mpegAudioIn = path.join(dir, 'in_mpeg4_audio.mp4');
      const mpegSilentIn = path.join(dir, 'in_mpeg4_silent.mp4');
      const outAudio = path.join(dir, 'out_audio.mp4');
      const outSilent = path.join(dir, 'out_silent.mp4');

      execFileSync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=720x1280:rate=30:duration=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'mpeg4',
        '-c:a',
        'aac',
        mpegAudioIn,
      ]);

      execFileSync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=720x1280:rate=30:duration=1',
        '-c:v',
        'mpeg4',
        mpegSilentIn,
      ]);

      const resAudio = await optimizeVideoForPlatforms(
        mpegAudioIn,
        outAudio,
        await probeVideo(mpegAudioIn)
      );
      assert.equal(resAudio.action, 'TRANSCODE_H264_AAC');
      assert.equal(resAudio.probe.videoCodec, 'h264');
      assert.equal(resAudio.probe.audioCodec, 'aac');
      assert.equal(resAudio.probe.hasFaststartMoov, true);

      const resSilent = await optimizeVideoForPlatforms(
        mpegSilentIn,
        outSilent,
        await probeVideo(mpegSilentIn)
      );
      assert.equal(resSilent.action, 'TRANSCODE_H264_AAC');
      assert.equal(resSilent.probe.videoCodec, 'h264');
      assert.equal(resSilent.probe.audioCodec, null);
      assert.equal(resSilent.probe.hasFaststartMoov, true);

      const leftovers = fs.readdirSync(dir).filter((f) => f.includes('.tmp.mp4'));
      assert.deepEqual(leftovers, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
