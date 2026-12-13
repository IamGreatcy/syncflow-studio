import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClipFlowDb } from '../src/db/database.js';
import { ensureInitialSeed } from '../src/db/seed.js';
import { StorageService } from '../src/services/storage.js';
import { SchedulerEngine } from '../src/scheduler/engine.js';
import { createApp } from '../src/app.js';
import type { MasterBrief } from '@clipflow/shared';

function makeEnv(withWebDist = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-opt-'));
  const db = new ClipFlowDb(path.join(dir, 'test.sqlite'), path.join(dir, '.key'));
  ensureInitialSeed(db);
  const storage = new StorageService(path.join(dir, 'data'));
  const scheduler = new SchedulerEngine(db, storage, false);
  let webDistDir: string | undefined;
  if (withWebDist) {
    webDistDir = path.join(dir, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><head><title>SyncFlow</title></head><body><script src="/assets/index-abc123.js"></script></body></html>'
    );
    fs.writeFileSync(
      path.join(webDistDir, 'assets', 'index-abc123.js'),
      'console.log("syncflow");'
    );
  }
  const app = createApp({ db, storage, scheduler, webDistDir });
  return { dir, db, storage, scheduler, app, webDistDir };
}

function makeDummyAsset(
  env: ReturnType<typeof makeEnv>,
  channelId: string,
  id: string,
  createFile = false
) {
  const storageKey = `${id}.mp4`;
  if (createFile) {
    fs.writeFileSync(
      env.storage.resolveLocalPath(storageKey),
      Buffer.from('dummy-mp4-bytes')
    );
  }
  return env.db.createMediaAsset({
    id,
    channelId,
    originalFilename: `${id}.mp4`,
    storageProvider: 'LOCAL',
    storageKey,
    thumbnailPaths: [],
    mimeType: 'video/mp4',
    fileSizeBytes: 1024,
    probe: {
      durationSec: 20,
      width: 1080,
      height: 1920,
      rotation: 0,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioSampleRate: 48000,
      bitrateKbps: 1500,
      fileSizeBytes: 1024,
      hasFaststartMoov: true,
    },
    orientation: 'VERTICAL',
    clipCategory: 'SHORT',
  });
}

const SAMPLE_BRIEF: MasterBrief = {
  topic: 'Optimization Test',
  hook: 'Fast clip',
  summary: 'Testing batch hydration and ETag',
  keyPoints: [],
  cta: '',
  coreHashtags: [],
  language: 'th',
  tone: 'FRIENDLY',
};

describe('SyncFlow Full-Stack Optimizations', () => {
  it('caches getSettingsFull(), detects env updates, and invalidates on updateSettings()', () => {
    const env = makeEnv();
    const prevKey = process.env.AI_API_KEY;
    try {
      const first = env.db.getSettingsFull();
      let cipherDecryptCalls = 0;
      const origDecrypt = env.db.cipher.decrypt.bind(env.db.cipher);
      env.db.cipher.decrypt = (val) => {
        cipherDecryptCalls++;
        return origDecrypt(val);
      };

      const second = env.db.getSettingsFull();
      assert.equal(cipherDecryptCalls, 0);
      assert.deepEqual(second, first);

      // Update invalidates cache cleanly
      env.db.updateSettings({ aiModel: 'gemini-3.8-flash' });
      const third = env.db.getSettingsFull();
      assert.equal(third.aiModel, 'gemini-3.8-flash');

      // Mutating env invalidates signature cleanly
      process.env.AI_API_KEY = 'temp-env-key';
      const fourth = env.db.getSettingsFull();
      assert.equal(fourth.aiApiKey, 'temp-env-key');
    } finally {
      if (prevKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = prevKey;
      env.storage.close();
      env.db.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });

  it('batch-hydrates listContents() and matches getHealthStats() to actual job counts', () => {
    const env = makeEnv();
    try {
      const ch = env.db.listChannels()[0]!;
      const accounts = env.db.listAccounts(ch.id);
      const yt = accounts.find((a) => a.platform === 'YOUTUBE')!;
      const tt = accounts.find((a) => a.platform === 'TIKTOK')!;
      const a1 = makeDummyAsset(env, ch.id, 'med_batch_1');
      const a2 = makeDummyAsset(env, ch.id, 'med_batch_2');

      const c1 = env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: a1.id,
        targetDate: '2026-12-20',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-20T10:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'YT 1' },
          },
          {
            socialAccountId: tt.id,
            platform: 'TIKTOK',
            format: 'TIKTOK',
            strategy: 'JIT_PUBLISH',
            scheduledAt: '2026-12-20T12:00:00.000Z',
            prewarmAt: '2026-12-20T11:48:00.000Z',
            metadataSnapshot: { caption: 'TT 1' },
          },
        ],
      });

      const c2 = env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: a2.id,
        targetDate: '2026-12-21',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-21T10:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'YT 2' },
          },
        ],
      });

      // Mark one job published and one failed
      env.db.updateJob(c1.jobs![0]!.id, { status: 'PUBLISHED' });
      env.db.updateJob(c2.jobs![0]!.id, { status: 'FAILED' });

      const list = env.db.listContents({ channelId: ch.id });
      assert.equal(list.length, 2);
      const item1 = list.find((c) => c.id === c1.id)!;
      const item2 = list.find((c) => c.id === c2.id)!;
      assert.equal(item1.mediaAsset?.id, a1.id);
      assert.equal(item2.mediaAsset?.id, a2.id);
      assert.equal(item1.jobs?.length, 2);
      assert.equal(item2.jobs?.length, 1);

      const stats = env.db.getHealthStats();
      assert.equal(stats.channels, 1);
      assert.equal(stats.totalJobs, 3);
      assert.equal(stats.publishedJobs, 1);
      assert.equal(stats.failedJobs, 1);
      assert.equal(stats.queuedJobs, 1);
      assert.equal(stats.activeJobs, 1);
    } finally {
      env.storage.close();
      env.db.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });

  it('supports conditional ETag / 304 on /api/contents & /api/jobs and immutable static asset headers', async () => {
    const env = makeEnv(true);
    try {
      const ch = env.db.listChannels()[0]!;
      const yt = env.db.listAccounts(ch.id).find((a) => a.platform === 'YOUTUBE')!;
      const asset = makeDummyAsset(env, ch.id, 'med_etag_1');

      const cRes1 = await env.app.request(`/api/contents?channelId=${ch.id}`);
      assert.equal(cRes1.status, 200);
      const cEtag1 = cRes1.headers.get('etag');
      assert.ok(cEtag1);

      const cRes304 = await env.app.request(`/api/contents?channelId=${ch.id}`, {
        headers: { 'If-None-Match': cEtag1! },
      });
      assert.equal(cRes304.status, 304);

      const jRes1 = await env.app.request(`/api/jobs?channelId=${ch.id}`);
      assert.equal(jRes1.status, 200);
      const jEtag1 = jRes1.headers.get('etag');
      assert.ok(jEtag1);

      const jRes304 = await env.app.request(`/api/jobs?channelId=${ch.id}`, {
        headers: { 'If-None-Match': jEtag1! },
      });
      assert.equal(jRes304.status, 304);

      // Mutation updates ETag
      env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: asset.id,
        targetDate: '2026-12-22',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-22T10:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'Changed' },
          },
        ],
      });

      const cRes2 = await env.app.request(`/api/contents?channelId=${ch.id}`, {
        headers: { 'If-None-Match': cEtag1! },
      });
      assert.equal(cRes2.status, 200);
      assert.notEqual(cRes2.headers.get('etag'), cEtag1);

      const jRes2 = await env.app.request(`/api/jobs?channelId=${ch.id}`, {
        headers: { 'If-None-Match': jEtag1! },
      });
      assert.equal(jRes2.status, 200);
      assert.notEqual(jRes2.headers.get('etag'), jEtag1);

      // Static asset caching
      const assetRes = await env.app.request('/assets/index-abc123.js');
      assert.equal(assetRes.status, 200);
      assert.equal(
        assetRes.headers.get('cache-control'),
        'public, max-age=31536000, immutable'
      );

      const indexRes = await env.app.request('/');
      assert.equal(indexRes.status, 200);
      assert.equal(
        indexRes.headers.get('cache-control'),
        'no-cache, must-revalidate'
      );
    } finally {
      env.storage.close();
      env.db.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });

  it('executes cross-platform jobs cleanly while staggering duplicate LIVE_OFFICIAL account jobs', async () => {
    const env = makeEnv();
    try {
      const ch = env.db.listChannels()[0]!;
      const accounts = env.db.listAccounts(ch.id);
      const yt = accounts.find((a) => a.platform === 'YOUTUBE')!;
      const tt = accounts.find((a) => a.platform === 'TIKTOK')!;
      // Make YT LIVE_OFFICIAL to test per-account stagger, keep TT SIMULATION
      env.db.updateAccount(yt.id, { connectionMode: 'LIVE_OFFICIAL' });

      const a1 = makeDummyAsset(env, ch.id, 'med_sched_1', true);
      const a2 = makeDummyAsset(env, ch.id, 'med_sched_2', true);
      const futurePastDue = new Date(Date.now() + 60 * 60_000).toISOString();

      const c1 = env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: a1.id,
        targetDate: '2026-12-15',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: futurePastDue,
            prewarmAt: null,
            metadataSnapshot: { title: 'YT A', description: 'D', tags: [], categoryId: '22', privacyStatus: 'public', madeForKids: false, notifySubscribers: true },
          },
          {
            socialAccountId: tt.id,
            platform: 'TIKTOK',
            format: 'TIKTOK',
            strategy: 'INBOX_DRAFT',
            scheduledAt: futurePastDue,
            prewarmAt: null,
            metadataSnapshot: { caption: 'TT A', privacyLevel: 'PUBLIC_TO_EVERYONE', allowComment: true, allowDuet: true, allowStitch: true, brandOrganicToggle: false, brandContentToggle: false, isAigc: false, coverTimestampMs: 0 },
          },
        ],
      });

      const c2 = env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: a2.id,
        targetDate: '2026-12-15',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: futurePastDue,
            prewarmAt: null,
            metadataSnapshot: { title: 'YT B', description: 'D', tags: [], categoryId: '22', privacyStatus: 'public', madeForKids: false, notifySubscribers: true },
          },
        ],
      });

      // Avoid real YouTube API call on c1 YT job by failing or making yt missing token -> still verifies stagger & parallel execution
      const tickRes = await env.scheduler.tick(new Date());
      assert.equal(tickRes.processed, 3);

      const ytJobsAfter = [
        env.db.getJob(c1.jobs![0]!.id)!,
        env.db.getJob(c2.jobs![0]!.id)!,
      ];
      const staggered = ytJobsAfter.filter(
        (j) => j.retryCount === 0 && j.lastError === null && Boolean(j.nextRetryAt)
      );
      const executed = ytJobsAfter.filter((j) => j.retryCount === 1);
      assert.equal(staggered.length, 1);
      assert.equal(executed.length, 1);

      // TikTok simulation INBOX_DRAFT should succeed concurrently
      const ttAfter = env.db.getJob(c1.jobs![1]!.id)!;
      assert.equal(ttAfter.status, 'NATIVE_SCHEDULED');
    } finally {
      env.storage.close();
      env.db.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });

  it('prunes stale orphan uploads while protecting referenced and fresh files', async () => {
    const env = makeEnv();
    try {
      const ch = env.db.listChannels()[0]!;
      const asset = makeDummyAsset(env, ch.id, 'med_keep_1', true);

      const staleOrphan = env.storage.resolveLocalPath('orphan_old.mp4');
      fs.writeFileSync(staleOrphan, Buffer.from('old'));
      const oldDate = new Date(Date.now() - 2 * 60 * 60_000);
      fs.utimesSync(staleOrphan, oldDate, oldDate);

      const freshOrphan = env.storage.resolveLocalPath('orphan_fresh.mp4');
      fs.writeFileSync(freshOrphan, Buffer.from('fresh'));

      const known = env.db.listAllActiveMediaStorageKeys();
      const removed = await env.storage.pruneOrphanUploads(known, 60 * 60_000);

      assert.equal(removed, 1);
      assert.equal(fs.existsSync(staleOrphan), false);
      assert.equal(fs.existsSync(freshOrphan), true);
      assert.equal(
        fs.existsSync(env.storage.resolveLocalPath(asset.storageKey)),
        true
      );
    } finally {
      env.storage.close();
      env.db.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });

  it('clears terminal job history via POST /api/jobs/clear-history while preserving active queue and media', async () => {
    const env = makeEnv();
    try {
      const ch = env.db.listChannels()[0]!;
      const accounts = env.db.listAccounts(ch.id);
      const yt = accounts.find((a) => a.platform === 'YOUTUBE')!;
      const tt = accounts.find((a) => a.platform === 'TIKTOK')!;
      const ig = accounts.find((a) => a.platform === 'INSTAGRAM')!;
      const a1 = makeDummyAsset(env, ch.id, 'med_clr_1', true);
      const a2 = makeDummyAsset(env, ch.id, 'med_clr_2', true);

      // Mixed content: 1 PUBLISHED job + 1 QUEUED job (should delete PUBLISHED only and keep content + QUEUED)
      const mixed = env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: a1.id,
        targetDate: '2026-12-20',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-20T10:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'Done' },
          },
          {
            socialAccountId: tt.id,
            platform: 'TIKTOK',
            format: 'TIKTOK',
            strategy: 'JIT_PUBLISH',
            scheduledAt: '2026-12-20T12:00:00.000Z',
            prewarmAt: '2026-12-20T11:48:00.000Z',
            metadataSnapshot: { caption: 'Still queued' },
          },
        ],
      });
      const mixedPubJob = mixed.jobs!.find((j) => j.platform === 'YOUTUBE')!;
      const mixedQueueJob = mixed.jobs!.find((j) => j.platform === 'TIKTOK')!;
      env.db.updateJob(mixedPubJob.id, { status: 'PUBLISHED' });
      env.db.addJobLog(mixedPubJob.id, 'INFO', 'PUBLISHED', 'Done');

      // Pure terminal content: 1 FAILED + 1 CANCELLED (should delete both jobs & empty content_item)
      const terminal = env.db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: a2.id,
        targetDate: '2026-12-21',
        masterBrief: SAMPLE_BRIEF,
        platformMetadata: {},
        jobs: [
          {
            socialAccountId: yt.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-21T10:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'Failed' },
          },
          {
            socialAccountId: ig.id,
            platform: 'INSTAGRAM',
            format: 'INSTAGRAM_REELS',
            strategy: 'JIT_PUBLISH',
            scheduledAt: '2026-12-21T12:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { caption: 'Cancelled' },
          },
        ],
      });
      const failedJob = terminal.jobs!.find((j) => j.platform === 'YOUTUBE')!;
      const cancelledJob = terminal.jobs!.find(
        (j) => j.platform === 'INSTAGRAM'
      )!;
      env.db.updateJob(failedJob.id, { status: 'FAILED', lastError: 'Err' });
      env.db.updateJob(cancelledJob.id, { status: 'CANCELLED' });

      // 1. Clear only FAILED first
      const resFailed = await env.app.request('/api/jobs/clear-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: ch.id, statuses: ['FAILED'] }),
      });
      assert.equal(resFailed.status, 200);
      const bodyFailed = (await resFailed.json()) as {
        ok: boolean;
        deletedJobs: number;
        deletedContents: number;
      };
      assert.equal(bodyFailed.deletedJobs, 1);
      assert.equal(bodyFailed.deletedContents, 0);
      assert.equal(env.db.getJob(failedJob.id), null);
      assert.ok(env.db.getJob(mixedPubJob.id));

      // 2. Clear remaining history (PUBLISHED + FAILED + CANCELLED)
      const resAll = await env.app.request('/api/jobs/clear-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: ch.id }),
      });
      assert.equal(resAll.status, 200);
      const bodyAll = (await resAll.json()) as {
        ok: boolean;
        deletedJobs: number;
        deletedContents: number;
      };
      assert.equal(bodyAll.deletedJobs, 2); // mixedPubJob + cancelledJob
      assert.equal(bodyAll.deletedContents, 1); // terminal content item removed
      assert.equal(env.db.getJob(mixedPubJob.id), null);
      assert.equal(env.db.getJob(cancelledJob.id), null);
      assert.equal(env.db.getContent(terminal.id), null);

      // Active queue & mixed content & both media assets must remain intact
      assert.ok(env.db.getJob(mixedQueueJob.id));
      assert.ok(env.db.getContent(mixed.id));
      assert.ok(env.db.getMediaAsset(a1.id));
      assert.ok(env.db.getMediaAsset(a2.id));
    } finally {
      env.storage.close();
      env.db.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });
});
