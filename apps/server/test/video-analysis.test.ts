import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MasterBrief, MediaProbeInfo, VideoAnalysisResult } from '@clipflow/shared';
import { ClipFlowDb } from '../src/db/database.js';
import { ensureInitialSeed } from '../src/db/seed.js';
import { StorageService } from '../src/services/storage.js';
import { SchedulerEngine } from '../src/scheduler/engine.js';
import { createApp } from '../src/app.js';
import { extractVideoAnalysisPayload, probeVideo } from '../src/services/media.js';
import {
  isFilenamePlaceholderTopic,
  mergeBriefWithVideoAnalysis,
} from '../src/services/video-analyzer.js';

function makeSampleMp4(outPath: string, withAudio: boolean) {
  const args = withAudio
    ? [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=navy:s=360x640:d=3',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        outPath,
      ]
    : [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=maroon:s=360x640:d=3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        outPath,
      ];
  execFileSync('ffmpeg', args, { stdio: 'ignore' });
}

function makeSamplePng(outPath: string) {
  execFileSync(
    'ffmpeg',
    ['-y', '-f', 'lavfi', '-i', 'color=c=gold:s=360x640:d=1', '-frames:v', '1', outPath],
    { stdio: 'ignore' }
  );
}

describe('Hybrid Multimodal Video Analysis', () => {
  it('extracts chronological JPEG keyframes, cover, and compressed audio via FFmpeg', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-va-test-'));
    try {
      const avPath = path.join(dir, 'sample_av.mp4');
      const silentPath = path.join(dir, 'sample_silent.mp4');
      const coverPath = path.join(dir, 'cover.png');
      makeSampleMp4(avPath, true);
      makeSampleMp4(silentPath, false);
      makeSamplePng(coverPath);

      const avProbe: MediaProbeInfo = await probeVideo(avPath);
      const avPayload = await extractVideoAnalysisPayload({
        filePath: avPath,
        probe: avProbe,
        coverPath,
      });

      assert.ok(avPayload.frames.length >= 5);
      assert.equal(avPayload.frames[0]?.isCover, true);
      for (const frame of avPayload.frames) {
        assert.equal(frame.mimeType, 'image/jpeg');
        const buf = Buffer.from(frame.base64, 'base64');
        assert.equal(buf[0], 0xff);
        assert.equal(buf[1], 0xd8);
      }
      assert.ok(avPayload.audio);
      assert.ok(
        avPayload.audio.mimeType === 'audio/mpeg' ||
          avPayload.audio.mimeType === 'audio/mp4'
      );
      assert.ok(avPayload.audio.base64.length > 100);

      const silentProbe = await probeVideo(silentPath);
      const silentPayload = await extractVideoAnalysisPayload({
        filePath: silentPath,
        probe: silentProbe,
      });
      assert.ok(silentPayload.frames.length >= 4);
      assert.equal(silentPayload.audio, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects filename placeholders and merges AI video analysis without overwriting manual topics', () => {
    assert.equal(isFilenamePlaceholderTopic('1213 (1)', '1213 (1).mp4'), true);
    assert.equal(isFilenamePlaceholderTopic('IMG_4021', 'IMG_4021.MOV'), true);
    assert.equal(isFilenamePlaceholderTopic('   '), true);
    assert.equal(
      isFilenamePlaceholderTopic('ตำนานนักรบไทยกินข้าวกลางป่า', '1213 (1).mp4'),
      false
    );

    const analysis: VideoAnalysisResult = {
      analyzedAt: '2026-12-13T13:00:00.000Z',
      model: 'gemini-3.5-flash-lite',
      frameCount: 6,
      hasAudio: true,
      detectedLanguage: 'en',
      topic: 'Steve Leaves His Loyal Minecraft Wolf Waiting',
      hook: 'He logged off and never came back…',
      summary: 'Steve places the Ender Dragon Egg in his house and tells his wolf he will return.',
      visualSummary: 'Voxel Minecraft wooden interior with Ender Dragon egg on pedestal and seated wolf.',
      keyPoints: ['Ender Dragon egg on pedestal', 'Wolf howling as days pass in timelapse'],
      transcriptText: "Stay right here, buddy. I'll be right back.",
      tone: 'STORY',
      suggestedHashtags: ['#Minecraft', '#GamingStory'],
      isSyntheticMedia: false,
      visualStyleHint: 'voxel',
    };

    const placeholderBrief: MasterBrief = {
      topic: '1213 (1)',
      hook: '1213 (1)',
      summary: '',
      keyPoints: [],
      cta: '',
      coreHashtags: [],
      language: 'th',
      tone: 'FRIENDLY',
    };
    const mergedAuto = mergeBriefWithVideoAnalysis(
      placeholderBrief,
      analysis,
      '1213 (1).mp4'
    );
    assert.equal(mergedAuto.topic, analysis.topic);
    assert.equal(mergedAuto.hook, analysis.hook);
    assert.equal(mergedAuto.language, 'en');
    assert.equal(mergedAuto.tone, 'STORY');
    assert.equal(mergedAuto.transcriptText, analysis.transcriptText);
    assert.equal(mergedAuto.visualSummary, analysis.visualSummary);
    assert.equal(mergedAuto.isSyntheticMedia, false);

    const manualBrief: MasterBrief = {
      topic: 'เรื่องเศร้าใน Minecraft',
      hook: 'คำพูดสุดท้ายก่อนล็อกเอาต์',
      summary: 'สรุปเอง',
      keyPoints: ['ข้อ 1'],
      cta: '',
      coreHashtags: ['#เกม'],
      language: 'th',
      tone: 'STORY',
    };
    const mergedManual = mergeBriefWithVideoAnalysis(
      manualBrief,
      analysis,
      '1213 (1).mp4'
    );
    assert.equal(mergedManual.topic, manualBrief.topic);
    assert.equal(mergedManual.hook, manualBrief.hook);
    assert.equal(mergedManual.language, 'th');
    assert.equal(mergedManual.transcriptText, analysis.transcriptText);
    assert.equal(mergedManual.visualSummary, analysis.visualSummary);
  });

  it('analyzes video via POST /api/media/:id/analyze, caches result, and enriches /api/metadata/generate', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-va-api-'));
    const db = new ClipFlowDb(path.join(dir, 'test.sqlite'), path.join(dir, '.key'));
    ensureInitialSeed(db);
    const storage = new StorageService(path.join(dir, 'data'));
    const scheduler = new SchedulerEngine(db, storage, false);
    const app = createApp({ db, storage, scheduler });

    const prevFetch = globalThis.fetch;
    let geminiCalls = 0;
    let sawImageInlineData = false;
    let sawAudioInlineData = false;
    let sawVisualsInMetadataPrompt = false;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls++;
        const payload = JSON.parse(String(init?.body ?? '{}')) as {
          contents?: Array<{
            parts?: Array<{
              text?: string;
              inline_data?: { mime_type?: string; data?: string };
            }>;
          }>;
        };
        const parts = payload.contents?.[0]?.parts ?? [];
        const hasInline = parts.some((p) => p.inline_data);
        if (hasInline) {
          sawImageInlineData = parts.some(
            (p) => p.inline_data?.mime_type === 'image/jpeg' && Boolean(p.inline_data.data)
          );
          sawAudioInlineData = parts.some(
            (p) =>
              (p.inline_data?.mime_type === 'audio/mpeg' ||
                p.inline_data?.mime_type === 'audio/mp4') &&
              Boolean(p.inline_data.data)
          );
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          detectedLanguage: 'en',
                          topic: 'Lonely Wolf Waits in Wooden Cabin',
                          hook: 'Why did Steve never return to the cabin?',
                          summary: 'A loyal blocky wolf sits beside a purple egg while days turn to night.',
                          visualSummary: 'Blocky voxel cabin interior, glowing purple egg on pedestal, loyal white wolf looking at the rain window.',
                          transcriptText: "Stay right here, buddy. I'll be right back.",
                          keyPoints: ['Places Ender Egg', 'Wolf waits across days'],
                          tone: 'STORY',
                          suggestedHashtags: ['#Minecraft', '#Story'],
                          isSyntheticMedia: false,
                          visualStyleHint: 'voxel',
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const promptText = parts.map((p) => p.text ?? '').join('\n');
        sawVisualsInMetadataPrompt =
          promptText.includes('Observed Visuals in Video') &&
          promptText.includes('Ender Egg');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        YOUTUBE_SHORTS: {
                          title: 'Why Did Steve Never Come Back? #Shorts',
                          description:
                            'A loyal wolf waits inside the wooden cabin.\nWould you leave him behind?\n#Shorts #Minecraft #Story',
                          tags: ['minecraft wolf story', 'loyal wolf minecraft'],
                        },
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return prevFetch(input, init);
    }) as typeof fetch;

    try {
      db.updateSettings({
        aiProvider: 'GEMINI',
        aiModel: 'gemini-3.5-flash-lite',
        aiApiKey: 'test-gemini-key',
      });

      const ch = db.listChannels()[0]!;
      const storageKey = 'med_va_1_1213.mp4';
      const localPath = storage.resolveLocalPath(storageKey);
      makeSampleMp4(localPath, true);
      const probe = await probeVideo(localPath);
      const asset = db.createMediaAsset({
        id: 'med_va_1',
        channelId: ch.id,
        originalFilename: '1213 (1).mp4',
        storageProvider: 'LOCAL',
        storageKey,
        thumbnailPaths: [],
        mimeType: 'video/mp4',
        fileSizeBytes: probe.fileSizeBytes,
        probe,
        orientation: 'VERTICAL',
        clipCategory: 'SHORT',
      });

      // 1. Analyze endpoint inspects real video frames + audio via Gemini
      const analyzeRes = await app.request(`/api/media/${asset.id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(analyzeRes.status, 200);
      const analyzeBody = (await analyzeRes.json()) as {
        asset: typeof asset;
        analysis: VideoAnalysisResult | null;
      };
      assert.equal(geminiCalls, 1);
      assert.equal(sawImageInlineData, true);
      assert.equal(sawAudioInlineData, true);
      assert.equal(
        analyzeBody.analysis?.topic,
        'Lonely Wolf Waits in Wooden Cabin'
      );

      // 2. Second /analyze call returns cached analysis with 0 Gemini calls
      const cachedRes = await app.request(`/api/media/${asset.id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(cachedRes.status, 200);
      assert.equal(geminiCalls, 1);

      // 3. /api/metadata/generate enriches filename placeholder topic from cached analysis
      const genRes = await app.request('/api/metadata/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: ch.id,
          mediaAssetId: asset.id,
          formats: ['YOUTUBE_SHORTS'],
          brief: {
            topic: '1213 (1)',
            hook: '1213 (1)',
            summary: '',
            keyPoints: [],
            cta: '',
            coreHashtags: [],
            language: 'th',
            tone: 'FRIENDLY',
          },
        }),
      });
      assert.equal(genRes.status, 200);
      const genBody = (await genRes.json()) as {
        engineUsed: string;
        resolvedBrief: MasterBrief;
        metadata: { YOUTUBE_SHORTS?: { title: string; description: string } };
      };
      assert.equal(genBody.engineUsed, 'AI_GEMINI');
      assert.equal(geminiCalls, 2); // Only metadata call; analysis was reused from cache!
      assert.equal(sawVisualsInMetadataPrompt, true);
      assert.equal(
        genBody.resolvedBrief.topic,
        'Lonely Wolf Waits in Wooden Cabin'
      );
      assert.equal(genBody.resolvedBrief.language, 'en');
      assert.ok(
        genBody.metadata.YOUTUBE_SHORTS?.title.includes('Steve')
      );
    } finally {
      globalThis.fetch = prevFetch;
      storage.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
