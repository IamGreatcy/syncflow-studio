import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { createApp } from '../src/app.js';
import { ClipFlowDb } from '../src/db/database.js';
import { SchedulerEngine } from '../src/scheduler/engine.js';
import { StorageService } from '../src/services/storage.js';

const PAGE_ID = '12345';
const VIDEO_ID = '98765';
const CREDENTIAL = 'never-log-page-token';

function createFixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-delete-'));
  const db = new ClipFlowDb(path.join(dir, 'test.sqlite'), 'd'.repeat(64));
  db.updateSettings({ synccutDataDir: path.join(dir, 'empty-synccut') });
  const storage = new StorageService(dir);
  const scheduler = new SchedulerEngine(db, storage, true);
  const app = createApp({ db, storage, scheduler });

  const channel = db.createChannel({ name: 'Delete Test Channel', timezone: 'Asia/Bangkok' });
  const fbAcc = db.createAccount({
    channelId: channel.id,
    platform: 'FACEBOOK',
    accountName: 'Test Page',
    connectionMode: 'LIVE_OFFICIAL',
    externalAccountId: PAGE_ID,
    accessToken: CREDENTIAL,
  });

  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, db, storage, scheduler, app, channel, fbAcc };
}

function createSampleAsset(
  f: ReturnType<typeof createFixture>,
  opts: { id: string; episodeId: string; exportId?: string }
) {
  const storageKey = `${opts.id}.mp4`;
  const optimizedKey = `${opts.id}_optimized.mp4`;
  const customCoverKey = `covers/${opts.id}_custom.jpg`;
  const customCoverPath = f.storage.resolveLocalPath(customCoverKey);
  fs.mkdirSync(path.dirname(customCoverPath), { recursive: true });
  fs.writeFileSync(f.storage.resolveLocalPath(storageKey), Buffer.alloc(128, 1));
  fs.writeFileSync(f.storage.resolveLocalPath(optimizedKey), Buffer.alloc(64, 2));
  fs.writeFileSync(customCoverPath, Buffer.alloc(64, 3));
  const thumbDir = f.storage.resolveThumbnailDir(opts.id);
  fs.writeFileSync(path.join(thumbDir, 'thumb_0.jpg'), Buffer.alloc(32, 4));

  const asset = f.db.createMediaAsset({
    id: opts.id,
    channelId: f.channel.id,
    originalFilename: '1208.mp4',
    storageProvider: 'LOCAL',
    storageKey,
    thumbnailPaths: ['thumb_0.jpg'],
    mimeType: 'video/mp4',
    fileSizeBytes: 128,
    orientation: 'VERTICAL',
    clipCategory: 'SHORT',
    sourceMeta: {
      sourceApp: 'SyncCut Studio',
      episodeId: opts.episodeId,
      exportId: opts.exportId ?? opts.id,
    },
    probe: {
      durationSec: 22,
      width: 1080,
      height: 1920,
      rotation: 0,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioSampleRate: 48000,
      bitrateKbps: 2000,
      fileSizeBytes: 128,
      hasFaststartMoov: true,
    },
  });
  f.db.updateMediaAssetOptimized(asset.id, optimizedKey, asset.probe, 64, null);
  f.db.updateMediaAssetCover(asset.id, customCoverKey, null);
  return {
    asset: f.db.getMediaAsset(asset.id)!,
    storageKey,
    optimizedKey,
    customCoverKey,
    thumbDir,
  };
}

function createFacebookReelContent(
  f: ReturnType<typeof createFixture>,
  mediaAssetId: string,
  status: 'NATIVE_SCHEDULED' | 'UNKNOWN' | 'PUBLISH_REQUESTED'
) {
  const scheduledAt = new Date(Date.now() + 2 * 3600_000).toISOString();
  const content = f.db.createContentWithJobs({
    channelId: f.channel.id,
    mediaAssetId,
    targetDate: scheduledAt.slice(0, 10),
    masterBrief: {
      topic: 'FB Delete Test',
      hook: 'Hook',
      summary: 'Summary',
      keyPoints: [],
      cta: '',
      coreHashtags: [],
      language: 'th',
      tone: 'FRIENDLY',
    },
    platformMetadata: {},
    jobs: [
      {
        socialAccountId: f.fbAcc.id,
        platform: 'FACEBOOK',
        format: 'FACEBOOK_REELS',
        strategy: 'NATIVE_PREUPLOAD',
        scheduledAt,
        prewarmAt: null,
        metadataSnapshot: { title: 'Reel test' },
      },
    ],
  });
  const jobId = content.jobs![0].id;
  f.db.updateJob(jobId, {
    status,
    facebookReel: {
      graphVersion: 'v27.0',
      pageId: PAGE_ID,
      videoId: VIDEO_ID,
      startRequestedAt: new Date().toISOString(),
      finishRequestedAt: new Date().toISOString(),
    },
  });
  return { contentId: content.id, jobId };
}

describe('SyncCut Library deletion & manually-deleted Facebook Reels', () => {
  it('deletes unused cloud library asset and local files and removes it from episodes list', async (t) => {
    const f = createFixture(t);
    const created = createSampleAsset(f, { id: 'med_unused', episodeId: 'ep_unused' });

    const listBefore = await f.app.request('/api/integrations/synccut/episodes');
    assert.equal(listBefore.status, 200);
    const jsonBefore = (await listBefore.json()) as { episodes: Array<{ episodeId: string }> };
    assert.equal(jsonBefore.episodes.length, 1);

    const delRes = await f.app.request('/api/integrations/synccut/episodes/ep_unused', {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as {
      ok: boolean;
      mode: string;
      deletedAssets: number;
      archived: boolean;
    };
    assert.deepEqual(delJson, { ok: true, mode: 'deleted', deletedAssets: 1, archived: false });

    assert.equal(f.db.getMediaAsset('med_unused'), null);
    assert.equal(fs.existsSync(f.storage.resolveLocalPath(created.storageKey)), false);
    assert.equal(fs.existsSync(f.storage.resolveLocalPath(created.optimizedKey)), false);
    assert.equal(fs.existsSync(f.storage.resolveLocalPath(created.customCoverKey)), false);
    assert.equal(fs.existsSync(created.thumbDir), false);

    const listAfter = await f.app.request('/api/integrations/synccut/episodes');
    const jsonAfter = (await listAfter.json()) as { episodes: Array<{ episodeId: string }> };
    assert.equal(jsonAfter.episodes.length, 0);
  });

  it('archives referenced asset without deleting content history and handles repeat DELETE idempotently', async (t) => {
    const f = createFixture(t);
    const created = createSampleAsset(f, { id: 'med_used', episodeId: 'ep_used' });
    const { contentId } = createFacebookReelContent(f, created.asset.id, 'UNKNOWN');

    const delRes = await f.app.request('/api/integrations/synccut/episodes/ep_used', {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as {
      ok: boolean;
      mode: string;
      deletedAssets: number;
      archived: boolean;
    };
    assert.deepEqual(delJson, { ok: true, mode: 'archived', deletedAssets: 0, archived: true });

    // Content & media files must remain intact for history
    assert.ok(f.db.getMediaAsset('med_used'));
    assert.ok(f.db.getContent(contentId));
    assert.equal(fs.existsSync(f.storage.resolveLocalPath(created.storageKey)), true);

    const listAfter = await f.app.request('/api/integrations/synccut/episodes');
    const jsonAfter = (await listAfter.json()) as { episodes: Array<{ episodeId: string }> };
    assert.equal(jsonAfter.episodes.length, 0);

    // Repeat DELETE is idempotent
    const repeatRes = await f.app.request('/api/integrations/synccut/episodes/ep_used', {
      method: 'DELETE',
    });
    assert.equal(repeatRes.status, 200);
    const repeatJson = (await repeatRes.json()) as {
      ok: boolean;
      mode: string;
      deletedAssets: number;
      archived: boolean;
    };
    assert.deepEqual(repeatJson, { ok: true, mode: 'archived', deletedAssets: 0, archived: true });
  });

  it('allows deleting NATIVE_SCHEDULED content and cancelling job when Reel was manually deleted on Facebook', async (t) => {
    for (const action of ['deleteContent', 'cancelJob'] as const) {
      await t.test(action, async (t) => {
        const f = createFixture(t);
        const created = createSampleAsset(f, { id: 'med_fb_sched', episodeId: 'ep_fb_sched' });
        const { contentId, jobId } = createFacebookReelContent(
          f,
          created.asset.id,
          'NATIVE_SCHEDULED'
        );

        const methods: string[] = [];
        t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
          const url = new URL(input);
          assert.equal(url.origin, 'https://graph.facebook.com');
          methods.push(init?.method ?? 'GET');
          if (init?.method === 'DELETE') {
            return Response.json(
              {
                error: {
                  message: 'Unsupported delete request. Object with ID 98765 does not exist',
                  type: 'GraphMethodException',
                  code: 100,
                  error_subcode: 33,
                },
              },
              { status: 400 }
            );
          }
          return Response.json(
            {
              error: {
                message: 'Unsupported get request. Object with ID 98765 does not exist',
                type: 'GraphMethodException',
                code: 100,
                error_subcode: 33,
              },
            },
            { status: 400 }
          );
        });

        if (action === 'deleteContent') {
          const res = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
          assert.equal(res.status, 200);
          assert.deepEqual(await res.json(), { ok: true });
          assert.equal(f.db.getContent(contentId), null);
        } else {
          const res = await f.app.request(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
          assert.equal(res.status, 200);
          const json = (await res.json()) as { job: { status: string } };
          assert.equal(json.job.status, 'CANCELLED');
          const logs = f.db.listJobLogs(jobId);
          assert.ok(logs.some((l) => l.stage === 'FB_CANCEL_ALREADY_DELETED'));
        }
        assert.deepEqual(methods, ['DELETE', 'GET']);
      });
    }
  });

  it('refuses to delete NATIVE_SCHEDULED content when Meta DELETE fails and Reel still exists on Facebook (409)', async (t) => {
    const f = createFixture(t);
    const created = createSampleAsset(f, { id: 'med_fb_live', episodeId: 'ep_fb_live' });
    const { contentId } = createFacebookReelContent(f, created.asset.id, 'NATIVE_SCHEDULED');

    t.mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Response.json(
          { error: { message: 'Temporary failure', code: 100, error_subcode: 33 } },
          { status: 400 }
        );
      }
      return Response.json({
        id: VIDEO_ID,
        status: {
          video_status: 'ready',
          publishing_phase: { status: 'complete', publish_status: 'scheduled' },
        },
      });
    });

    const res = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
    assert.equal(res.status, 409);
    assert.ok(f.db.getContent(contentId));
  });

  it('cancels NATIVE_SCHEDULED Reel normally when Meta DELETE returns 200 success:true', async (t) => {
    const f = createFixture(t);
    const created = createSampleAsset(f, { id: 'med_fb_ok', episodeId: 'ep_fb_ok' });
    const { contentId } = createFacebookReelContent(f, created.asset.id, 'NATIVE_SCHEDULED');

    t.mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
      assert.equal(init?.method, 'DELETE');
      return Response.json({ success: true });
    });

    const res = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(f.db.getContent(contentId), null);
  });

  it('handles UNKNOWN and PUBLISH_REQUESTED Reels: deletes/cancels when missing on Facebook, returns 409 when still present', async (t) => {
    for (const status of ['UNKNOWN', 'PUBLISH_REQUESTED'] as const) {
      await t.test(`${status} deleted on Meta`, async (t) => {
        const f = createFixture(t);
        const created = createSampleAsset(f, { id: `med_${status}_del`, episodeId: `ep_${status}_del` });
        const { contentId, jobId } = createFacebookReelContent(f, created.asset.id, status);

        t.mock.method(globalThis, 'fetch', async () =>
          Response.json(
            {
              error: {
                message: 'Object with ID 98765 does not exist',
                code: 100,
                error_subcode: 33,
              },
            },
            { status: 404 }
          )
        );

        const cancelRes = await f.app.request(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
        assert.equal(cancelRes.status, 200);
        assert.equal(((await cancelRes.json()) as { job: { status: string } }).job.status, 'CANCELLED');

        const delRes = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
        assert.equal(delRes.status, 200);
        assert.equal(f.db.getContent(contentId), null);
      });
    }

    const f = createFixture(t);
    const created = createSampleAsset(f, { id: 'med_unknown_live', episodeId: 'ep_unknown_live' });
    const { contentId } = createFacebookReelContent(f, created.asset.id, 'UNKNOWN');

    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({
        id: VIDEO_ID,
        status: {
          video_status: 'ready',
          publishing_phase: { status: 'complete', publish_status: 'published' },
        },
      })
    );

    const res = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
    assert.equal(res.status, 409);
    const body409 = (await res.json()) as { code?: string; canForceDelete?: boolean };
    assert.equal(body409.code, 'FACEBOOK_REEL_PUBLISHED');
    assert.equal(body409.canForceDelete, true);
    assert.ok(f.db.getContent(contentId));

    // Confirming ?force=true deletes only local SyncFlow history cleanly
    const forceRes = await f.app.request(`/api/contents/${contentId}?force=true`, {
      method: 'DELETE',
    });
    assert.equal(forceRes.status, 200);
    assert.deepEqual(await forceRes.json(), { ok: true });
    assert.equal(f.db.getContent(contentId), null);
  });

  it('deletes unpublished/scheduled Facebook Reels in PUBLISH_REQUESTED, PROCESSING, UPLOADED, and UNKNOWN on Meta and in SyncFlow', async (t) => {
    for (const status of ['PUBLISH_REQUESTED', 'PROCESSING', 'UPLOADED', 'UNKNOWN'] as const) {
      await t.test(`delete content for ${status} unpublished Reel`, async (t) => {
        const f = createFixture(t);
        const created = createSampleAsset(f, { id: `med_${status}_unpub`, episodeId: `ep_${status}_unpub` });
        const { contentId } = createFacebookReelContent(f, created.asset.id, status);
        const methods: string[] = [];

        t.mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
          const method = init?.method ?? 'GET';
          methods.push(method);
          if (method === 'DELETE') {
            return Response.json({ success: true });
          }
          return Response.json({
            id: VIDEO_ID,
            status: {
              video_status: 'ready',
              publishing_phase: { status: 'complete', publish_status: 'scheduled' },
            },
          });
        });

        const delRes = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
        assert.equal(delRes.status, 200);
        assert.deepEqual(await delRes.json(), { ok: true });
        assert.equal(f.db.getContent(contentId), null);
        assert.deepEqual(methods, ['GET', 'DELETE']);
      });
    }

    const fCancel = createFixture(t);
    const createdCancel = createSampleAsset(fCancel, { id: 'med_cancel_unpub', episodeId: 'ep_cancel_unpub' });
    const { jobId } = createFacebookReelContent(fCancel, createdCancel.asset.id, 'PUBLISH_REQUESTED');
    const cancelMethods: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      cancelMethods.push(method);
      if (method === 'DELETE') return Response.json({ success: true });
      return Response.json({
        id: VIDEO_ID,
        status: {
          video_status: 'processing',
          processing_phase: { status: 'in_progress' },
        },
      });
    });

    const cancelRes = await fCancel.app.request(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);
    assert.equal(((await cancelRes.json()) as { job: { status: string } }).job.status, 'CANCELLED');
    assert.deepEqual(cancelMethods, ['GET', 'DELETE']);
  });

  it('waits briefly when Facebook Reel job lock clears during deletion instead of immediately failing', async (t) => {
    const f = createFixture(t);
    const created = createSampleAsset(f, { id: 'med_locked_wait', episodeId: 'ep_locked_wait' });
    const { contentId, jobId } = createFacebookReelContent(f, created.asset.id, 'PUBLISH_REQUESTED');
    f.db.updateJob(jobId, { lockedUntil: new Date(Date.now() + 10_000).toISOString() });

    setTimeout(() => {
      f.db.updateJob(jobId, { lockedUntil: null });
    }, 300);

    t.mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return Response.json({ success: true });
      return Response.json({
        id: VIDEO_ID,
        status: {
          video_status: 'ready',
          publishing_phase: { status: 'complete', publish_status: 'scheduled' },
        },
      });
    });

    const delRes = await f.app.request(`/api/contents/${contentId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.deepEqual(await delRes.json(), { ok: true });
    assert.equal(f.db.getContent(contentId), null);
  });
});
