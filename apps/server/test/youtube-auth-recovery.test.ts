import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClipFlowDb } from '../src/db/database.js';
import { seedDefaultChannelData } from '../src/db/seed.js';
import { StorageService } from '../src/services/storage.js';
import { SchedulerEngine } from '../src/scheduler/engine.js';
import { createApp } from '../src/app.js';

function setupFixture(tmpDir: string) {
  const db = new ClipFlowDb(':memory:', 'e'.repeat(64));
  const storage = new StorageService(tmpDir);
  const scheduler = new SchedulerEngine(db, storage);

  db.updateSettings({
    googleClientId: 'test-google-client-id',
    googleClientSecret: 'test-google-client-secret',
  });

  const ch = db.createChannel({ name: 'YT Auth Test Channel' });
  seedDefaultChannelData(db, ch.id);
  const ytAcc = db
    .listAccounts(ch.id)
    .find((a) => a.platform === 'YOUTUBE')!;

  const dummyKey = 'med_yt_auth.mp4';
  fs.writeFileSync(storage.resolveLocalPath(dummyKey), Buffer.alloc(1024 * 16, 1));

  const asset = db.createMediaAsset({
    id: 'med_yt_auth',
    channelId: ch.id,
    originalFilename: 'short.mp4',
    storageProvider: 'LOCAL',
    storageKey: dummyKey,
    thumbnailPaths: [],
    mimeType: 'video/mp4',
    fileSizeBytes: 1024 * 16,
    probe: {
      durationSec: 25,
      width: 1080,
      height: 1920,
      rotation: 0,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioSampleRate: 48000,
      bitrateKbps: 2000,
      fileSizeBytes: 1024 * 16,
      hasFaststartMoov: true,
    },
    orientation: 'VERTICAL',
    clipCategory: 'SHORT',
  });

  return { db, storage, scheduler, ch, ytAcc, asset };
}

describe('YouTube OAuth recovery & fail-fast handling', () => {
  it('refreshes access token once and succeeds when YouTube Resumable Init returns HTTP 401', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipflow-yt401-'));
    const origFetch = globalThis.fetch;
    try {
      const { db, scheduler, ch, ytAcc, asset } = setupFixture(tmpDir);
      db.updateAccount(ytAcc.id, {
        connectionMode: 'LIVE_OFFICIAL',
        externalAccountId: 'UCtest123',
        accessToken: 'ya29.stale_but_not_marked_expired',
        refreshToken: '1//valid_refresh',
        // Far enough in future (> 60 min) so buildContext does not pre-refresh; triggers 401 reactive path
        tokenExpiresAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
        status: 'CONNECTED',
      });

      const content = db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: asset.id,
        targetDate: '2026-12-10',
        masterBrief: {
          topic: 'YT 401 Recovery',
          hook: 'Hook',
          summary: 'Summary',
          keyPoints: [],
          cta: 'CTA',
          coreHashtags: ['#Shorts'],
          language: 'th',
          tone: 'FRIENDLY',
        },
        platformMetadata: {
          YOUTUBE_SHORTS: {
            title: 'Test YT 401 #Shorts',
            description: 'Desc',
            tags: ['test'],
            categoryId: '22',
            privacyStatus: 'public',
            madeForKids: false,
            notifySubscribers: true,
          },
        },
        jobs: [
          {
            socialAccountId: ytAcc.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-10T12:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'Test YT 401 #Shorts', description: 'Desc' },
          },
        ],
      });

      let initAttempts = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({
              access_token: 'ya29.fresh_recovered',
              expires_in: 3600,
              token_type: 'Bearer',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
          initAttempts++;
          const authHeader = (init?.headers as Record<string, string>)?.Authorization;
          if (authHeader === 'Bearer ya29.stale_but_not_marked_expired') {
            return new Response(
              JSON.stringify({
                error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' },
              }),
              { status: 401, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (authHeader === 'Bearer ya29.fresh_recovered') {
            return new Response(null, {
              status: 200,
              headers: { Location: 'https://upload.example.test/yt-session-1' },
            });
          }
        }
        if (url === 'https://upload.example.test/yt-session-1') {
          return new Response(JSON.stringify({ id: 'yt_recovered_vid' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      await scheduler.tick(new Date('2026-12-01T10:00:00.000Z'));

      const jobs = db.listJobs({ contentItemId: content.id });
      const ytJob = jobs[0]!;
      assert.equal(initAttempts, 2);
      assert.equal(ytJob.status, 'NATIVE_SCHEDULED');
      assert.equal(ytJob.externalPostId, 'yt_recovered_vid');

      const latestAcc = db.getAccountWithSecrets(ytAcc.id)!;
      assert.equal(latestAcc.accessToken, 'ya29.fresh_recovered');
      assert.equal(latestAcc.account.status, 'CONNECTED');

      const logs = db.listJobLogs(ytJob.id);
      assert.ok(logs.some((l) => (l.details as { code?: string } | null)?.code === 'YT_TOKEN_REFRESHED_ON_401'));
      db.close();
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('marks account NEEDS_REAUTH and fails fast (no retry loops) when refresh token is revoked (invalid_grant)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipflow-ytrevoked-'));
    const origFetch = globalThis.fetch;
    try {
      const { db, scheduler, ch, ytAcc, asset } = setupFixture(tmpDir);
      db.updateAccount(ytAcc.id, {
        connectionMode: 'LIVE_OFFICIAL',
        externalAccountId: 'UCtest123',
        accessToken: 'ya29.dead_token',
        refreshToken: '1//revoked_refresh',
        tokenExpiresAt: new Date(Date.now() - 24 * 3600_000).toISOString(),
        status: 'CONNECTED',
      });

      const content = db.createContentWithJobs({
        channelId: ch.id,
        mediaAssetId: asset.id,
        targetDate: '2026-12-10',
        masterBrief: {
          topic: 'YT Revoked Test',
          hook: 'Hook',
          summary: 'Summary',
          keyPoints: [],
          cta: 'CTA',
          coreHashtags: ['#Shorts'],
          language: 'th',
          tone: 'FRIENDLY',
        },
        platformMetadata: {
          YOUTUBE_SHORTS: {
            title: 'Test Revoked #Shorts',
            description: 'Desc',
            tags: ['test'],
            categoryId: '22',
            privacyStatus: 'public',
            madeForKids: false,
            notifySubscribers: true,
          },
        },
        jobs: [
          {
            socialAccountId: ytAcc.id,
            platform: 'YOUTUBE',
            format: 'YOUTUBE_SHORTS',
            strategy: 'NATIVE_PREUPLOAD',
            scheduledAt: '2026-12-10T12:00:00.000Z',
            prewarmAt: null,
            metadataSnapshot: { title: 'Test Revoked #Shorts', description: 'Desc' },
          },
        ],
      });

      let refreshCalls = 0;
      let youtubeUploadCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://oauth2.googleapis.com/token') {
          refreshCalls++;
          return new Response(
            JSON.stringify({
              error: 'invalid_grant',
              error_description: 'Token has been expired or revoked.',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('googleapis.com/upload/youtube')) {
          youtubeUploadCalls++;
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      await scheduler.tick(new Date('2026-12-01T10:00:00.000Z'));

      const jobs = db.listJobs({ contentItemId: content.id });
      const ytJob = jobs[0]!;
      assert.equal(refreshCalls, 1);
      assert.equal(youtubeUploadCalls, 0);
      assert.equal(ytJob.status, 'FAILED');
      assert.equal(ytJob.retryCount, 1);
      assert.ok((ytJob.lastError ?? '').includes('invalid_grant'));
      assert.equal(db.getAccount(ytAcc.id)?.status, 'NEEDS_REAUTH');
      db.close();
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refreshes legacy LIVE_OFFICIAL YouTube accounts that have null tokenExpiresAt', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipflow-ytlegacy-'));
    const origFetch = globalThis.fetch;
    try {
      const { db, scheduler, ytAcc } = setupFixture(tmpDir);
      db.updateAccount(ytAcc.id, {
        connectionMode: 'LIVE_OFFICIAL',
        accessToken: 'ya29.old_legacy',
        refreshToken: '1//legacy_refresh',
        tokenExpiresAt: null,
        status: 'CONNECTED',
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({ access_token: 'ya29.refreshed_legacy', expires_in: 3600 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      // 60 minutes later -> >= 45m threshold triggers proactive refresh even with null tokenExpiresAt
      const futureNow = new Date(Date.now() + 60 * 60_000);
      const count = await scheduler.refreshExpiringTokens(futureNow);
      assert.equal(count, 1);

      const latest = db.getAccountWithSecrets(ytAcc.id)!;
      assert.equal(latest.accessToken, 'ya29.refreshed_legacy');
      assert.ok(latest.account.tokenExpiresAt, 'tokenExpiresAt should now be populated');
      db.close();
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sets default 3600s tokenExpiresAt on YouTube manual connect-token and marks NEEDS_REAUTH on refresh failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipflow-ytapi-'));
    const origFetch = globalThis.fetch;
    try {
      const { db, storage, scheduler, ytAcc } = setupFixture(tmpDir);
      const app = createApp({ db, storage, scheduler });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true') {
          return new Response(
            JSON.stringify({ items: [{ id: 'UC_MANUAL', snippet: { title: 'Manual YT' } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      const connectRes = await app.request(`/api/accounts/${ytAcc.id}/connect-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accessToken: 'ya29.manual_connect',
          refreshToken: '1//manual_rt',
        }),
      });
      assert.equal(connectRes.status, 200);
      const accAfterConnect = db.getAccount(ytAcc.id)!;
      assert.ok(accAfterConnect.tokenExpiresAt, 'Expected default 3600s tokenExpiresAt for YouTube');
      const expDeltaMs = new Date(accAfterConnect.tokenExpiresAt!).getTime() - Date.now();
      assert.ok(expDeltaMs > 3000_000 && expDeltaMs <= 3700_000);

      const refreshRes = await app.request(`/api/accounts/${ytAcc.id}/refresh-token`, {
        method: 'POST',
      });
      assert.equal(refreshRes.status, 400);
      assert.equal(db.getAccount(ytAcc.id)?.status, 'NEEDS_REAUTH');
      db.close();
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
