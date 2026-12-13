import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CONTENT_FORMATS,
  type MasterBrief,
  type VideoAnalysisResult,
} from '@clipflow/shared';
import { ClipFlowDb } from '../src/db/database.js';
import { ensureInitialSeed } from '../src/db/seed.js';
import { StorageService } from '../src/services/storage.js';
import { SchedulerEngine } from '../src/scheduler/engine.js';
import { createApp } from '../src/app.js';
import {
  generateMetadataDeterministic,
  generateMetadataWithAI,
} from '../src/services/metadata-engine.js';
import { probeVideo } from '../src/services/media.js';

function makeSampleMp4(outPath: string) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=navy:s=360x640:d=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      outPath,
    ],
    { stdio: 'ignore' }
  );
}

describe('Metadata Language Selection', () => {
  it('generates pure English deterministic titles, finale badges, story CTAs, and strips seeded Thai templates when language is en', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-lang-det-'));
    const db = new ClipFlowDb(path.join(dir, 'test.sqlite'), path.join(dir, '.key'));
    ensureInitialSeed(db);
    try {
      const ch = db.listChannels()[0]!;
      const templates = db.listTemplates(ch.id);

      const brief: MasterBrief = {
        topic: 'The Secret Behind Room 404',
        hook: 'Why nobody ever checks out after midnight',
        summary: 'A security guard checks the security log and finds one room booked every night.',
        keyPoints: ['Midnight knock on the door', 'Empty hallway camera feed'],
        cta: '',
        coreHashtags: ['#Mystery'],
        language: 'en',
        tone: 'STORY',
        series: 'Night Shift',
        episodeNumber: 3,
        isFinale: true,
        storyPromise: 'What was written inside the final guest log?',
      };

      const meta = generateMetadataDeterministic({
        brief,
        formats: [...CONTENT_FORMATS],
        templates,
      });

      assert.ok(meta.YOUTUBE_SHORTS?.title.includes('EP.3 (Finale)'));
      assert.ok(meta.YOUTUBE_LONG?.title.includes('EP.3 (Finale)'));
      assert.ok(meta.FACEBOOK_REELS?.title.includes('EP.3 (Finale)'));

      const serialized = JSON.stringify(meta);
      assert.equal(
        /[\u0E00-\u0E7F]/.test(serialized),
        false,
        `Unexpected Thai script leaked into English deterministic metadata: ${serialized}`
      );
      assert.equal(serialized.includes('ขอบคุณที่รับชมครับ'), false);
      assert.equal(serialized.includes('#สาระน่ารู้'), false);
      assert.ok(
        meta.YOUTUBE_SHORTS?.description.includes('#ShortStory') ||
          meta.YOUTUBE_SHORTS?.description.includes('#Mystery')
      );
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('injects strict English, Thai, and Bilingual language directives into AI metadata prompts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-lang-ai-'));
    const db = new ClipFlowDb(path.join(dir, 'test.sqlite'), path.join(dir, '.key'));
    ensureInitialSeed(db);

    const capturedPrompts: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      const promptText =
        payload.contents?.[0]?.parts?.map((p) => p.text ?? '').join('\n') ?? '';
      capturedPrompts.push(promptText);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      YOUTUBE_SHORTS: {
                        title: 'Sample Title',
                        description: 'Sample Description\n#Shorts',
                        tags: ['sample'],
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
    }) as typeof fetch;

    try {
      db.updateSettings({
        aiProvider: 'GEMINI',
        aiModel: 'gemini-3.5-flash-lite',
        aiApiKey: 'test-gemini-key',
        synccutDataDir: path.join(dir, 'no-synccut'),
      });
      const settings = db.getSettingsFull();
      const baseBrief: MasterBrief = {
        topic: 'เรื่องลึกลับหลังเที่ยงคืน',
        hook: 'เสียงเคาะประตูตอนตีสอง',
        summary: 'เกิดเหตุการณ์ประหลาดในคืนฝนตก',
        keyPoints: ['เคาะสามครั้ง'],
        cta: '',
        coreHashtags: [],
        language: 'en',
        tone: 'STORY',
      };

      await generateMetadataWithAI({
        brief: { ...baseBrief, language: 'en' },
        formats: ['YOUTUBE_SHORTS'],
        templates: [],
        settings,
      });
      await generateMetadataWithAI({
        brief: { ...baseBrief, language: 'th' },
        formats: ['YOUTUBE_SHORTS'],
        templates: [],
        settings,
      });
      await generateMetadataWithAI({
        brief: { ...baseBrief, language: 'bilingual' },
        formats: ['YOUTUBE_SHORTS'],
        templates: [],
        settings,
      });

      assert.equal(capturedPrompts.length, 3);
      assert.ok(capturedPrompts[0]!.includes('MANDATORY OUTPUT LANGUAGE — ENGLISH ONLY'));
      assert.ok(capturedPrompts[1]!.includes('MANDATORY OUTPUT LANGUAGE — THAI (ภาษาไทย)'));
      assert.ok(capturedPrompts[2]!.includes('MANDATORY OUTPUT LANGUAGE — BILINGUAL (THAI + ENGLISH)'));
    } finally {
      globalThis.fetch = prevFetch;
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves locked user language on /api/metadata/generate, persists channel defaultLanguage, and honors SyncCut import language', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-lang-api-'));
    const db = new ClipFlowDb(path.join(dir, 'test.sqlite'), path.join(dir, '.key'));
    ensureInitialSeed(db);
    const storage = new StorageService(path.join(dir, 'data'));
    const scheduler = new SchedulerEngine(db, storage, false);
    const app = createApp({ db, storage, scheduler });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      YOUTUBE_SHORTS: {
                        title: 'Generated Clip Title',
                        description: 'Generated Clip Description\n#Shorts',
                        tags: ['clip', 'story'],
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
    }) as typeof fetch;

    try {
      db.updateSettings({
        aiProvider: 'GEMINI',
        aiModel: 'gemini-3.5-flash-lite',
        aiApiKey: 'test-gemini-key',
        synccutDataDir: path.join(dir, 'no-synccut'),
      });

      // 1. Channel defaultLanguage create & patch
      const createChRes = await app.request('/api/channels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'English Channel',
          defaultLanguage: 'en',
        }),
      });
      assert.equal(createChRes.status, 201);
      const createdBody = (await createChRes.json()) as {
        channel: { id: string; defaultLanguage: string };
      };
      assert.equal(createdBody.channel.defaultLanguage, 'en');

      const patchChRes = await app.request(`/api/channels/${createdBody.channel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultLanguage: 'bilingual' }),
      });
      assert.equal(patchChRes.status, 200);
      const patchedBody = (await patchChRes.json()) as {
        channel: { defaultLanguage: string };
      };
      assert.equal(patchedBody.channel.defaultLanguage, 'bilingual');

      // 2. Cached Thai video analysis vs locked 'en' and vice versa
      const storageKey = 'med_lang_1.mp4';
      const localPath = storage.resolveLocalPath(storageKey);
      makeSampleMp4(localPath);
      const probe = await probeVideo(localPath);

      const thaiAnalysis: VideoAnalysisResult = {
        analyzedAt: '2026-12-13T14:00:00.000Z',
        model: 'gemini-3.5-flash-lite',
        frameCount: 4,
        hasAudio: false,
        detectedLanguage: 'th',
        topic: 'วิดีโอทดสอบภาษาไทย',
        hook: 'ลองดูคลิปนี้',
        summary: 'สรุปเนื้อหาคลิปภาษาไทย',
        visualSummary: 'Blue frame video',
        keyPoints: ['ข้อหนึ่ง'],
        transcriptText: '',
        tone: 'STORY',
        suggestedHashtags: ['#เรื่องสั้น'],
        isSyntheticMedia: false,
      };

      const assetThai = db.createMediaAsset({
        id: 'med_lang_th',
        channelId: createdBody.channel.id,
        originalFilename: '1213 (1).mp4',
        storageProvider: 'LOCAL',
        storageKey,
        thumbnailPaths: [],
        sourceMeta: { videoAnalysis: thaiAnalysis },
        mimeType: 'video/mp4',
        fileSizeBytes: probe.fileSizeBytes,
        probe,
        orientation: 'VERTICAL',
        clipCategory: 'SHORT',
      });

      const genEnRes = await app.request('/api/metadata/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: createdBody.channel.id,
          mediaAssetId: assetThai.id,
          lockLanguage: true,
          formats: ['YOUTUBE_SHORTS'],
          brief: {
            topic: '1213 (1)',
            hook: '1213 (1)',
            summary: '',
            keyPoints: [],
            cta: '',
            coreHashtags: [],
            language: 'en',
            tone: 'FRIENDLY',
          },
        }),
      });
      assert.equal(genEnRes.status, 200);
      const genEnBody = (await genEnRes.json()) as { resolvedBrief: MasterBrief };
      assert.equal(genEnBody.resolvedBrief.language, 'en');

      // Reverse: cached English video analysis vs locked 'th'
      const assetEn = db.createMediaAsset({
        id: 'med_lang_en',
        channelId: createdBody.channel.id,
        originalFilename: '1214.mp4',
        storageProvider: 'LOCAL',
        storageKey,
        thumbnailPaths: [],
        sourceMeta: {
          episodeId: 'ep_cloud_lang_1',
          videoAnalysis: { ...thaiAnalysis, detectedLanguage: 'en' },
        },
        mimeType: 'video/mp4',
        fileSizeBytes: probe.fileSizeBytes,
        probe,
        orientation: 'VERTICAL',
        clipCategory: 'SHORT',
      });

      const genThRes = await app.request('/api/metadata/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: createdBody.channel.id,
          mediaAssetId: assetEn.id,
          lockLanguage: true,
          formats: ['YOUTUBE_SHORTS'],
          brief: {
            topic: '1214',
            hook: '1214',
            summary: '',
            keyPoints: [],
            cta: '',
            coreHashtags: [],
            language: 'th',
            tone: 'FRIENDLY',
          },
        }),
      });
      assert.equal(genThRes.status, 200);
      const genThBody = (await genThRes.json()) as { resolvedBrief: MasterBrief };
      assert.equal(genThBody.resolvedBrief.language, 'th');

      // 3. SyncCut cloud import honors explicit language override
      const importRes = await app.request('/api/integrations/synccut/import-episode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: createdBody.channel.id,
          episodeId: 'ep_cloud_lang_1',
          language: 'en',
        }),
      });
      assert.equal(importRes.status, 201);
      const importBody = (await importRes.json()) as { brief: MasterBrief };
      assert.equal(importBody.brief.language, 'en');
    } finally {
      globalThis.fetch = prevFetch;
      storage.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
