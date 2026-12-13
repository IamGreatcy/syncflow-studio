import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildUsEasternScheduleRulesForAccounts } from '@clipflow/shared';
import { ClipFlowDb } from '../src/db/database.js';
import { seedDefaultChannelData } from '../src/db/seed.js';
import { StorageService } from '../src/services/storage.js';
import { YouTubeAdapter } from '../src/adapters/youtube.js';
import { generateMetadataWithAI } from '../src/services/metadata-engine.js';
import { autoFaststartRemuxIfNeeded, probeVideo } from '../src/services/media.js';

describe('Long-form international & automation upgrades', () => {
  it('buildUsEasternScheduleRulesForAccounts maps US Eastern prime time 1-to-1 across all 7 days with zero duplicates', () => {
    const accounts = [
      { id: 'yt_1', platform: 'YOUTUBE' as const },
      { id: 'fb_1', platform: 'FACEBOOK' as const },
      { id: 'tt_1', platform: 'TIKTOK' as const },
      { id: 'ig_1', platform: 'INSTAGRAM' as const },
    ];
    const nativeUs = buildUsEasternScheduleRulesForAccounts(accounts, 'America/New_York');
    assert.ok(nativeUs.some((r) => r.socialAccountId === 'yt_1' && r.clipType === 'LONG' && r.localTime === '15:00'));
    assert.ok(nativeUs.some((r) => r.socialAccountId === 'tt_1' && (r.localTime === '19:00' || r.localTime === '21:00')));

    const bangkokMapped = buildUsEasternScheduleRulesForAccounts(accounts, 'Asia/Bangkok');
    const seen = new Set<string>();
    for (const r of bangkokMapped) {
      const k = `${r.socialAccountId}:${r.dayOfWeek}:${r.clipType}`;
      assert.equal(seen.has(k), false, `duplicate US->ICT schedule slot detected: ${k}`);
      seen.add(k);
    }
    // Every account should cover all 7 days (0..6) for ANY, plus all 7 days LONG for YT & FB = 42 rules total
    assert.equal(bangkokMapped.length, 42);
    for (const accId of ['yt_1', 'fb_1', 'tt_1', 'ig_1']) {
      const days = new Set(bangkokMapped.filter((r) => r.socialAccountId === accId && r.clipType === 'ANY').map((r) => r.dayOfWeek));
      assert.equal(days.size, 7, `${accId} must cover all 7 days without gaps`);
    }
  });

  it('autoFaststartRemuxIfNeeded moves trailing moov atom to front losslessly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-faststart-'));
    try {
      const mp4Path = path.join(tmpDir, 'non_faststart.mp4');
      execFileSync('ffmpeg', [
        '-y', '-nostdin', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=1:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        '-t', '1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k',
        mp4Path,
      ]);

      const before = await probeVideo(mp4Path);
      assert.equal(before.hasFaststartMoov, false, 'default ffmpeg MP4 without +faststart should place mdat before moov');

      const res1 = await autoFaststartRemuxIfNeeded(mp4Path, before);
      assert.equal(res1.remuxed, true);
      assert.equal(res1.probe.hasFaststartMoov, true);

      const res2 = await autoFaststartRemuxIfNeeded(mp4Path, res1.probe);
      assert.equal(res2.remuxed, false, 'already-faststart file must be skipped cleanly');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('YouTubeAdapter sends defaultLanguage and localizations when present on YouTubeMetadata', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-yt-loc-'));
    const db = new ClipFlowDb(':memory:', 'e'.repeat(64));
    const storage = new StorageService(tmpDir);
    const originalFetch = globalThis.fetch;
    try {
      const ch = db.createChannel({ name: 'Global EN', defaultLanguage: 'en' });
      seedDefaultChannelData(db, ch.id);
      const ytAcc = db.listAccounts(ch.id).find((a) => a.platform === 'YOUTUBE')!;
      const filePath = path.join(tmpDir, 'clip.mp4');
      fs.writeFileSync(filePath, Buffer.alloc(4096, 1));

      let capturedInitUrl = '';
      let capturedInitBody: Record<string, any> | null = null;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('upload/youtube/v3/videos')) {
          capturedInitUrl = u;
          capturedInitBody = JSON.parse(String(init?.body || '{}'));
          return new Response('', {
            status: 200,
            headers: { location: 'https://upload.example.invalid/session-1' },
          });
        }
        return new Response(JSON.stringify({ id: 'yt_loc_ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const adapter = new YouTubeAdapter();
      const job: any = {
        id: 'job_yt_loc',
        format: 'YOUTUBE_LONG',
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        metadataSnapshot: {
          title: 'How Rome Built Concrete That Heals',
          description: 'Self-healing marine concrete explained.',
          tags: ['rome', 'engineering'],
          categoryId: '28',
          privacyStatus: 'public',
          madeForKids: false,
          notifySubscribers: true,
          containsSyntheticMedia: true,
          defaultLanguage: 'en',
          localizations: {
            th: {
              title: 'โรมันสร้างคอนกรีตซ่อมตัวเองได้อย่างไร',
              description: 'คำอธิบายวิศวกรรมคอนกรีตโบราณ',
            },
          },
        },
      };

      await adapter.preUploadSchedule({
        account: { ...ytAcc, connectionMode: 'OAUTH_LIVE' } as any,
        accessToken: 'valid-token',
        asset: { id: 'a1', mimeType: 'video/mp4', fileSizeBytes: 4096 } as any,
        job,
        localFilePath: filePath,
        storage,
        log: () => {},
      });

      assert.ok(capturedInitUrl.includes('part=snippet,status,localizations'));
      assert.equal(capturedInitBody?.snippet?.defaultLanguage, 'en');
      assert.equal(capturedInitBody?.localizations?.th?.title, 'โรมันสร้างคอนกรีตซ่อมตัวเองได้อย่างไร');
    } finally {
      globalThis.fetch = originalFetch;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('generateMetadataWithAI produces native YouTube localizations.th in bilingual mode', async () => {
    const db = new ClipFlowDb(':memory:', 'e'.repeat(64));
    const originalFetch = globalThis.fetch;
    try {
      db.updateSettings({ aiProvider: 'GEMINI', aiApiKey: 'test-gemini-key' });
      const settings = db.getSettingsFull();
      let capturedPrompt = '';
      globalThis.fetch = async (_url, init) => {
        const payload = JSON.parse(String(init?.body || '{}'));
        capturedPrompt = String(payload?.contents?.[0]?.parts?.[0]?.text || '');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        YOUTUBE_LONG: {
                          title: 'How Roman Marine Concrete Heals Cracks Automatically',
                          description: 'Inside the ancient volcanic ash reaction.\n#Engineering #History #Rome',
                          tags: ['roman concrete', 'ancient engineering'],
                          localizations: {
                            th: {
                              title: 'ทำไมคอนกรีตโรมันโบราณถึงซ่อมรอยร้าวเองได้',
                              description: 'เจาะลึกกลไกเถ้าภูเขาไฟโรมันที่มีอายุยืนกว่า 2,000 ปี',
                            },
                          },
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
      };

      const res = await generateMetadataWithAI({
        brief: {
          topic: 'Roman Self-Healing Marine Concrete',
          hook: 'Why do 2,000-year-old Roman piers outlast modern concrete?',
          summary: 'Volcanic ash and hot-mixed quicklime recrystallize inside seawater.',
          keyPoints: ['Quicklime clasts', 'Volcanic ash'],
          cta: 'Subscribe for more engineering mysteries',
          coreHashtags: ['#Engineering'],
          language: 'bilingual',
          tone: 'EDUCATIONAL',
          isSyntheticMedia: true,
        },
        formats: ['YOUTUBE_LONG'],
        templates: [],
        settings,
      });

      assert.ok(capturedPrompt.includes('BILINGUAL YOUTUBE LOCALIZATION RULE'));
      assert.equal(res.engineUsed, 'AI_GEMINI');
      assert.equal(res.metadata.YOUTUBE_LONG?.defaultLanguage, 'en');
      assert.equal(
        res.metadata.YOUTUBE_LONG?.localizations?.th?.title,
        'ทำไมคอนกรีตโรมันโบราณถึงซ่อมรอยร้าวเองได้'
      );
    } finally {
      globalThis.fetch = originalFetch;
      db.close();
    }
  });
});
