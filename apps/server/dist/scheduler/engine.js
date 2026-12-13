import fs from 'node:fs';
import path from 'node:path';
import { getAdapter, tiktokAdapter } from '../adapters/registry.js';
import { formatTikTokAccountDisplayName } from '../adapters/tiktok.js';
import { publishViaUnifiedApi } from '../adapters/unified.js';
import { checkFacebookVideoDeletedOnMeta, inspectFacebookVideoStateOnMeta, prepareFacebookReelMedia, runFacebookReel, } from '../adapters/facebook-reel.js';
import { formatErrorWithCause, isTransientNetworkError, } from '../services/net-resilience.js';
const MAX_NETWORK_OUTAGE_RETRIES = 72; // ~6 hours at capped 5-minute interval
export function isOfficialFacebookReel(job) {
    return job.format === 'FACEBOOK_REELS' && Boolean(job.facebookReel || job.connectionMode === 'LIVE_OFFICIAL');
}
export function hasFacebookReelIntent(job) {
    return isOfficialFacebookReel(job) && Boolean(job.facebookReel?.startRequestedAt || job.facebookReel?.videoId || job.facebookReel?.legacy ||
        job.externalPostId || ['PREUPLOADING', 'PUBLISHING', 'UNKNOWN'].includes(job.status));
}
export function facebookReelRuntime(env) {
    const environment = env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_DEPLOYMENT_ID ? 'railway' : 'local';
    const owner = env.SYNCFLOW_FACEBOOK_REEL_OWNER?.trim() || 'disabled';
    return { environment, owner, allowed: owner === 'railway' && environment === 'railway' };
}
export class SchedulerEngine {
    db;
    storage;
    liveFacebookReelsEnabled;
    timer = null;
    tokenTimer = null;
    maintenanceTimer = null;
    localHygieneTimer = null;
    isTickRunning = false;
    currentTickPromise = null;
    tokenRefreshLocks = new Map();
    lastTokenRefreshErrors = new Map();
    lastTickAt = null;
    lastBackupAt = null;
    constructor(db, storage, liveFacebookReelsEnabled = true) {
        this.db = db;
        this.storage = storage;
        this.liveFacebookReelsEnabled = liveFacebookReelsEnabled;
    }
    start(intervalMs = 15_000) {
        if (this.timer)
            return;
        this.timer = setInterval(() => {
            void this.tick().catch((err) => {
                console.error('[Scheduler] tick error:', err);
            });
        }, intervalMs);
        // Proactive token refresh sweep every 30 minutes
        this.tokenTimer = setInterval(() => {
            void this.refreshExpiringTokens().catch((err) => {
                console.error('[Scheduler] token sweep error:', err);
            });
        }, 30 * 60_000);
        // Daily R2 backup + expired media GC (every 24h)
        this.maintenanceTimer = setInterval(() => {
            void this.runDailyMaintenance().catch((err) => {
                console.error('[Scheduler] maintenance error:', err);
            });
        }, 24 * 60 * 60_000);
        this.maintenanceTimer.unref?.();
        // Local disk hygiene & DB optimization (every 6h) to protect small volumes
        this.localHygieneTimer = setInterval(() => {
            void this.runLocalHygiene().catch((err) => {
                console.error('[Scheduler] local hygiene error:', err);
            });
        }, 6 * 60 * 60_000);
        this.localHygieneTimer.unref?.();
        // Kick off an initial tick shortly after boot
        setTimeout(() => {
            void this.tick().catch(() => { });
        }, 1000);
    }
    stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        if (this.tokenTimer) {
            clearInterval(this.tokenTimer);
            this.tokenTimer = null;
        }
        if (this.maintenanceTimer) {
            clearInterval(this.maintenanceTimer);
            this.maintenanceTimer = null;
        }
        if (this.localHygieneTimer) {
            clearInterval(this.localHygieneTimer);
            this.localHygieneTimer = null;
        }
    }
    async stopAndDrain(timeoutMs = 15_000) {
        this.stop();
        if (!this.currentTickPromise)
            return;
        await Promise.race([
            this.currentTickPromise.catch(() => { }),
            new Promise((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
    }
    async runLocalHygiene(evictR2OlderThanHours = 48) {
        const prunedCoverCache = await this.storage.pruneOldCoverCache(1).catch(() => 0);
        let evictedR2LocalFiles = 0;
        try {
            const evictable = this.db.listLocalEvictableR2Assets(evictR2OlderThanHours);
            for (const asset of evictable) {
                if (asset.storageKey &&
                    (await this.storage.evictLocalFileOnly(asset.storageKey))) {
                    evictedR2LocalFiles++;
                }
                if (asset.optimizedStorageKey &&
                    asset.optimizedStorageKey !== asset.storageKey &&
                    (await this.storage.evictLocalFileOnly(asset.optimizedStorageKey))) {
                    evictedR2LocalFiles++;
                }
            }
        }
        catch (err) {
            console.error('[Scheduler] R2 local cache eviction failed:', err);
        }
        let prunedOrphanUploads = 0;
        try {
            const knownKeys = this.db.listAllActiveMediaStorageKeys();
            prunedOrphanUploads = await this.storage.pruneOrphanUploads(knownKeys);
        }
        catch (err) {
            console.error('[Scheduler] Orphan upload sweep failed:', err);
        }
        this.db.optimize();
        return { prunedCoverCache, evictedR2LocalFiles, prunedOrphanUploads };
    }
    async runDailyMaintenance(retentionDays = 30) {
        const settings = this.db.getSettingsFull();
        let backupKey = null;
        try {
            const backupRes = await this.storage.backupDatabaseToR2((dest) => this.db.backupToFile(dest), settings, 14);
            backupKey = backupRes.uploadedKey;
            if (backupKey)
                this.lastBackupAt = new Date().toISOString();
        }
        catch (err) {
            console.error('[Scheduler] R2 SQLite backup failed:', err);
        }
        const hygiene = await this.runLocalHygiene(48);
        let reclaimedMediaAssets = 0;
        try {
            const expiredAssets = this.db.listExpiredMediaAssets(retentionDays);
            for (const asset of expiredAssets) {
                await this.storage.deleteMediaAssetFiles(asset, settings);
                reclaimedMediaAssets++;
            }
        }
        catch (err) {
            console.error('[Scheduler] Expired media GC failed:', err);
        }
        return {
            backupKey,
            prunedCoverCache: hygiene.prunedCoverCache,
            reclaimedMediaAssets,
        };
    }
    nudge() {
        setTimeout(() => {
            void this.tick().catch(() => { });
        }, 50);
    }
    async tick(now = new Date()) {
        if (this.isTickRunning) {
            return { processed: 0, results: [] };
        }
        this.isTickRunning = true;
        this.lastTickAt = now.toISOString();
        const tickStartedAt = performance.now();
        const runPromise = (async () => {
            try {
                const dueJobs = this.db.claimDueJobs(now.toISOString(), 10, this.liveFacebookReelsEnabled);
                const results = [];
                const seenLiveOfficialAccountIds = new Set();
                const bucketsByAccount = new Map();
                for (const job of dueJobs) {
                    const acc = this.db.getAccount(job.socialAccountId);
                    if (acc?.connectionMode === 'LIVE_OFFICIAL') {
                        if (seenLiveOfficialAccountIds.has(job.socialAccountId)) {
                            const staggeredRetry = new Date(now.getTime() + 90_000).toISOString();
                            this.db.updateJob(job.id, {
                                lockedUntil: null,
                                nextRetryAt: staggeredRetry,
                            }, isOfficialFacebookReel(job) ? job.lockedUntil ?? undefined : undefined);
                            results.push({ jobId: job.id, status: job.status });
                            continue;
                        }
                        seenLiveOfficialAccountIds.add(job.socialAccountId);
                    }
                    const bucket = bucketsByAccount.get(job.socialAccountId) ?? [];
                    bucket.push(job);
                    bucketsByAccount.set(job.socialAccountId, bucket);
                }
                const bucketList = Array.from(bucketsByAccount.values());
                let bucketIdx = 0;
                const workerCount = Math.min(3, bucketList.length);
                const runBucketWorker = async () => {
                    while (bucketIdx < bucketList.length) {
                        const bucket = bucketList[bucketIdx++];
                        for (const job of bucket) {
                            const jobTime = isOfficialFacebookReel(job)
                                ? new Date(now.getTime() + Math.floor(performance.now() - tickStartedAt))
                                : now;
                            const updated = await this.executeClaimedJob(job, jobTime, false);
                            results.push({ jobId: job.id, status: updated.status });
                        }
                    }
                };
                if (workerCount > 0) {
                    await Promise.all(Array.from({ length: workerCount }, () => runBucketWorker()));
                }
                return { processed: results.length, results };
            }
            finally {
                this.isTickRunning = false;
                this.currentTickPromise = null;
            }
        })();
        this.currentTickPromise = runPromise;
        return runPromise;
    }
    async runJobNow(jobId, now = new Date()) {
        const current = this.db.getJob(jobId);
        if (current && isOfficialFacebookReel(current))
            this.requireFacebookReelOwner();
        const claimed = this.db.claimSpecificJob(jobId, now.toISOString());
        if (!claimed) {
            const existing = this.db.getJob(jobId);
            if (!existing)
                throw new Error('ไม่พบงานที่ระบุ');
            throw new Error(`ไม่สามารถรันงานสถานะ ${existing.status} หรือมี worker กำลังทำงานอยู่`);
        }
        if (hasFacebookReelIntent(claimed)) {
            return this.executeFacebookReel(claimed, now, false, true);
        }
        return this.executeClaimedJob(claimed, now, true);
    }
    async verifyFacebookReel(jobId, now = new Date()) {
        const existing = this.db.getJob(jobId);
        if (!existing || !isOfficialFacebookReel(existing) || !existing.facebookReel?.videoId ||
            existing.status === 'CANCELLED' || existing.status === 'PUBLISHED') {
            throw new Error('This job has no Facebook Reel awaiting verification.');
        }
        const claimed = this.db.claimSpecificJob(jobId, now.toISOString());
        if (!claimed)
            throw new Error('This check is already running or waiting for Meta’s retry window.');
        return this.executeFacebookReel(claimed, now, false, true);
    }
    requireFacebookReelOwner() {
        if (!this.liveFacebookReelsEnabled) {
            throw new Error('Live Facebook Reel scheduling is disabled on this SyncFlow instance. Use the designated publisher.');
        }
    }
    async rescheduleJobExternal(jobId, newScheduledAtIso, newPrewarmAtIso, newStrategy) {
        const job = this.db.getJob(jobId);
        if (!job)
            throw new Error('Job not found');
        if (job.status === 'PUBLISHED' || job.status === 'CANCELLED') {
            return job;
        }
        if (isOfficialFacebookReel(job)) {
            this.requireFacebookReelOwner();
            if (hasFacebookReelIntent(job) || (job.lockedUntil && Date.parse(job.lockedUntil) >= Date.now())) {
                throw new Error('Verify and manage the existing Reel on Facebook before changing this job.');
            }
        }
        if (job.status === 'NATIVE_SCHEDULED' && (job.externalPostId || job.facebookReel?.videoId)) {
            const ctx = await this.buildContext(job);
            const adapter = getAdapter(job.platform);
            if (adapter.updateSchedule) {
                await adapter.updateSchedule({ ctx, newScheduledAtIso });
                this.db.addJobLog(job.id, 'INFO', 'RESCHEDULED_NATIVE', `อัปเดตเวลาโพสต์ล่วงหน้าบน ${job.platform} เป็น ${newScheduledAtIso}`);
            }
            return this.db.updateJob(job.id, {
                scheduledAt: newScheduledAtIso,
                prewarmAt: newPrewarmAtIso,
            });
        }
        this.db.addJobLog(job.id, 'INFO', 'RESCHEDULED_QUEUE', `ปรับเวลาในคิวเป็น ${newScheduledAtIso} (${newStrategy})`);
        return this.db.updateJob(job.id, {
            scheduledAt: newScheduledAtIso,
            prewarmAt: newPrewarmAtIso,
            strategy: newStrategy,
            status: 'QUEUED',
            externalContainerId: null,
            nextRetryAt: null,
            lastError: null,
        });
    }
    async isFacebookReelDeletedOnMeta(jobId) {
        const job = this.db.getJob(jobId);
        if (!job || !isOfficialFacebookReel(job))
            return false;
        const videoId = job.facebookReel?.videoId ?? job.externalPostId;
        if (!videoId)
            return false;
        const accountData = this.db.getAccountWithSecrets(job.socialAccountId);
        if (!accountData ||
            accountData.account.connectionMode !== 'LIVE_OFFICIAL' ||
            !accountData.accessToken) {
            return false;
        }
        if (job.facebookReel?.pageId &&
            accountData.account.externalAccountId !== job.facebookReel.pageId) {
            return false;
        }
        return ((await checkFacebookVideoDeletedOnMeta(videoId, accountData.accessToken)) === 'DELETED');
    }
    async deleteUnpublishedFacebookReelOnMeta(jobId) {
        const job = this.db.getJob(jobId);
        if (!job || !isOfficialFacebookReel(job))
            return 'DELETED';
        const videoId = job.facebookReel?.videoId ?? job.externalPostId;
        if (!videoId) {
            return job.facebookReel?.startRequestedAt ? 'UNVERIFIED' : 'DELETED';
        }
        const accountData = this.db.getAccountWithSecrets(job.socialAccountId);
        if (!accountData ||
            accountData.account.connectionMode !== 'LIVE_OFFICIAL' ||
            !accountData.accessToken) {
            return 'UNVERIFIED';
        }
        if (job.facebookReel?.pageId &&
            accountData.account.externalAccountId !== job.facebookReel.pageId) {
            return 'UNVERIFIED';
        }
        const state = await inspectFacebookVideoStateOnMeta(videoId, accountData.accessToken);
        if (state === 'DELETED') {
            this.db.addJobLog(job.id, 'INFO', 'FB_CANCEL_ALREADY_DELETED', 'คลิปนี้ถูกลบออกจาก Facebook ไปแล้ว — ยกเลิกคิวในระบบให้เรียบร้อย');
            return 'DELETED';
        }
        if (state === 'PUBLISHED')
            return 'PUBLISHED';
        if (state === 'UNVERIFIED')
            return 'UNVERIFIED';
        try {
            const ctx = await this.buildContext(job);
            const adapter = getAdapter(job.platform);
            if (!adapter.cancelSchedule)
                return 'UNVERIFIED';
            await adapter.cancelSchedule(ctx);
            this.db.addJobLog(job.id, 'INFO', 'FB_CANCEL_UNPUBLISHED_REEL', 'ลบคลิปที่ยังไม่ได้เผยแพร่/รอตั้งเวลาออกจาก Facebook แล้ว', { videoId });
            return 'DELETED';
        }
        catch (err) {
            this.db.addJobLog(job.id, 'WARN', 'FB_CANCEL_UNPUBLISHED_FAILED', `ลบคลิปที่ยังไม่เผยแพร่บน Facebook ไม่สำเร็จ: ${formatErrorWithCause(err)}`, { videoId });
            return 'DELETE_FAILED';
        }
    }
    async cancelJob(jobId) {
        const job = this.db.getJob(jobId);
        if (!job)
            throw new Error('Job not found');
        if (job.status === 'PUBLISHED') {
            throw new Error('งานนี้เผยแพร่สำเร็จแล้ว ไม่สามารถยกเลิกคิวได้');
        }
        if (isOfficialFacebookReel(job)) {
            if (job.lockedUntil && Date.parse(job.lockedUntil) >= Date.now()) {
                throw new Error('An existing Facebook Reel is currently being processed; wait a moment and try again.');
            }
            if (job.status === 'NATIVE_SCHEDULED') {
                if (!this.liveFacebookReelsEnabled) {
                    if (await this.isFacebookReelDeletedOnMeta(job.id)) {
                        this.db.addJobLog(job.id, 'INFO', 'FB_CANCEL_ALREADY_DELETED', 'คลิปนี้ถูกลบออกจาก Facebook ไปแล้ว — ยกเลิกคิวในระบบให้เรียบร้อย');
                        return this.db.updateJob(job.id, {
                            status: 'CANCELLED',
                            lockedUntil: null,
                            nextRetryAt: null,
                        });
                    }
                    this.requireFacebookReelOwner();
                }
            }
            else if (hasFacebookReelIntent(job)) {
                const outcome = await this.deleteUnpublishedFacebookReelOnMeta(job.id);
                if (outcome === 'DELETED') {
                    return this.db.updateJob(job.id, {
                        status: 'CANCELLED',
                        lockedUntil: null,
                        nextRetryAt: null,
                    });
                }
                if (outcome === 'PUBLISHED') {
                    throw new Error('คลิปนี้ถูกเผยแพร่บน Facebook แล้ว ไม่สามารถยกเลิกคิวได้');
                }
                throw new Error('ไม่สามารถยืนยันหรือลบคลิปบน Facebook ได้ กรุณาตรวจสอบบน Facebook แล้วลองอีกครั้ง');
            }
            else {
                this.requireFacebookReelOwner();
            }
        }
        if (job.status === 'NATIVE_SCHEDULED' && (job.externalPostId || job.facebookReel?.videoId)) {
            try {
                const ctx = await this.buildContext(job);
                const adapter = getAdapter(job.platform);
                if (adapter.cancelSchedule) {
                    await adapter.cancelSchedule(ctx);
                }
            }
            catch (err) {
                if (isOfficialFacebookReel(job))
                    throw err;
                this.db.addJobLog(job.id, 'WARN', 'CANCEL_REMOTE_WARN', `ยกเลิกบนแพลตฟอร์มปลายทางไม่สำเร็จ: ${formatErrorWithCause(err)}`);
            }
        }
        this.db.addJobLog(job.id, 'INFO', 'JOB_CANCELLED', 'ยกเลิกงานเรียบร้อย');
        return this.db.updateJob(job.id, {
            status: 'CANCELLED',
            lockedUntil: null,
            nextRetryAt: null,
        });
    }
    async refreshAccountTokenLocked(accountId, maxRemainingMs = 24 * 3600_000, now = new Date(), options) {
        const existing = this.tokenRefreshLocks.get(accountId);
        if (existing)
            return existing;
        const promise = (async () => {
            const full = this.db.getAccountWithSecrets(accountId);
            if (!full || full.account.connectionMode !== 'LIVE_OFFICIAL')
                return false;
            if (!full.refreshToken)
                return false;
            const isLegacyYouTubeNoExpiry = full.account.platform === 'YOUTUBE' && !full.account.tokenExpiresAt;
            if (isLegacyYouTubeNoExpiry && !options?.force) {
                const updatedMs = new Date(full.account.updatedAt).getTime();
                if (Number.isFinite(updatedMs) && now.getTime() - updatedMs < 45 * 60_000) {
                    return false;
                }
            }
            else if (!options?.force) {
                if (!full.account.tokenExpiresAt)
                    return false;
                const expMs = new Date(full.account.tokenExpiresAt).getTime();
                if (expMs - now.getTime() > maxRemainingMs)
                    return false;
            }
            const adapter = getAdapter(full.account.platform);
            if (!adapter.refreshAccessToken)
                return false;
            try {
                const settings = this.db.getSettingsFull();
                const nextTokens = await adapter.refreshAccessToken(full.refreshToken, settings);
                this.db.updateAccount(accountId, {
                    accessToken: nextTokens.accessToken,
                    refreshToken: nextTokens.refreshToken ?? full.refreshToken,
                    tokenExpiresAt: nextTokens.expiresAt ?? null,
                    status: 'CONNECTED',
                });
                this.lastTokenRefreshErrors.delete(accountId);
                return true;
            }
            catch (err) {
                const errMsg = formatErrorWithCause(err);
                this.lastTokenRefreshErrors.set(accountId, errMsg);
                console.warn(`[Scheduler] Token refresh failed for ${accountId}: ${errMsg}`);
                if (!isTransientNetworkError(err)) {
                    this.db.updateAccount(accountId, { status: 'NEEDS_REAUTH' });
                }
                return false;
            }
        })().finally(() => {
            this.tokenRefreshLocks.delete(accountId);
        });
        this.tokenRefreshLocks.set(accountId, promise);
        return promise;
    }
    async refreshExpiringTokens(now = new Date()) {
        const accounts = this.db.listAccounts();
        let refreshed = 0;
        for (const acc of accounts) {
            if (acc.connectionMode !== 'LIVE_OFFICIAL')
                continue;
            if (!acc.hasRefreshToken)
                continue;
            if (!acc.tokenExpiresAt) {
                if (acc.platform !== 'YOUTUBE')
                    continue;
                const updatedMs = new Date(acc.updatedAt).getTime();
                if (Number.isFinite(updatedMs) && now.getTime() - updatedMs < 45 * 60_000) {
                    continue;
                }
            }
            else {
                const expMs = new Date(acc.tokenExpiresAt).getTime();
                if (expMs - now.getTime() > 24 * 3600_000)
                    continue;
            }
            if (await this.refreshAccountTokenLocked(acc.id, 24 * 3600_000, now)) {
                refreshed++;
            }
        }
        return refreshed;
    }
    async buildContext(job, now = new Date()) {
        const accountData = this.db.getAccountWithSecrets(job.socialAccountId);
        if (!accountData) {
            throw new Error(`ไม่พบบัญชีโซเชียล ${job.socialAccountId}`);
        }
        const content = this.db.getContent(job.contentItemId);
        if (!content?.mediaAsset) {
            throw new Error(`ไม่พบไฟล์วิดีโอสำหรับคอนเทนต์ ${job.contentItemId}`);
        }
        const settings = this.db.getSettingsFull();
        const asset = content.mediaAsset;
        const storageKey = asset.optimizedStorageKey || asset.storageKey;
        const localFilePath = await this.storage.ensureLocalFile(storageKey, settings);
        const customCoverPath = asset.customCoverKey
            ? await this.storage.ensureCustomCover(asset.id, settings)
            : null;
        if (customCoverPath &&
            fs.existsSync(customCoverPath) &&
            !asset.customCoverPublicUrl) {
            try {
                const sync = await this.storage.syncLocalFileToStorage({
                    localPath: customCoverPath,
                    storageKey: `covers/${asset.id}_cover.jpg`,
                    mimeType: 'image/jpeg',
                    settings,
                });
                if (sync.publicUrl) {
                    this.db.updateMediaAssetCover(asset.id, asset.customCoverKey, sync.publicUrl);
                    asset.customCoverPublicUrl = sync.publicUrl;
                }
            }
            catch {
                // Best-effort R2 backfill for cover_url
            }
        }
        let thumbnailPath = customCoverPath && fs.existsSync(customCoverPath) ? customCoverPath : null;
        if (!thumbnailPath && asset.thumbnailPaths.length > 0) {
            const ytMeta = job.metadataSnapshot;
            const idx = typeof ytMeta.thumbnailIndex === 'number' &&
                asset.thumbnailPaths[ytMeta.thumbnailIndex]
                ? ytMeta.thumbnailIndex
                : 0;
            const candidate = path.join(this.storage.resolveThumbnailDir(asset.id), asset.thumbnailPaths[idx]);
            thumbnailPath = candidate;
        }
        const hasCustomCover = Boolean(customCoverPath && fs.existsSync(customCoverPath));
        // Refresh token right before execution if expiring within 60 minutes (or legacy YouTube without tokenExpiresAt / recovering NEEDS_REAUTH)
        if (accountData.account.connectionMode === 'LIVE_OFFICIAL' &&
            accountData.refreshToken) {
            const needsRecovery = accountData.account.status === 'NEEDS_REAUTH';
            const isLegacyYouTubeNoExpiry = accountData.account.platform === 'YOUTUBE' && !accountData.account.tokenExpiresAt;
            const updatedMs = new Date(accountData.account.updatedAt).getTime();
            const legacyStale = isLegacyYouTubeNoExpiry &&
                (!Number.isFinite(updatedMs) || Date.now() - updatedMs >= 45 * 60_000);
            const expMs = accountData.account.tokenExpiresAt
                ? new Date(accountData.account.tokenExpiresAt).getTime()
                : null;
            const expiringSoon = expMs !== null && expMs - Date.now() < 60 * 60_000;
            if (needsRecovery || legacyStale || expiringSoon) {
                await this.refreshAccountTokenLocked(accountData.account.id, 60 * 60_000, new Date(), needsRecovery ? { force: true } : undefined);
            }
        }
        const latestAccountData = this.db.getAccountWithSecrets(job.socialAccountId) ?? accountData;
        const accessToken = latestAccountData.accessToken;
        const refreshToken = latestAccountData.refreshToken;
        if (latestAccountData.account.connectionMode === 'LIVE_OFFICIAL' &&
            latestAccountData.account.platform === 'YOUTUBE') {
            const tokenExpired = Boolean(latestAccountData.account.tokenExpiresAt) &&
                new Date(latestAccountData.account.tokenExpiresAt).getTime() <= Date.now();
            if (latestAccountData.account.status === 'NEEDS_REAUTH' ||
                (tokenExpired && !refreshToken)) {
                const refreshErr = this.lastTokenRefreshErrors.get(job.socialAccountId);
                const detail = refreshErr ? ` (${refreshErr})` : '';
                const authErr = new Error(`YouTube OAuth Token หมดอายุหรือถูกเพิกถอนแล้ว${detail} — กรุณาไปที่ "ช่อง & บัญชี" แล้วกดเชื่อมต่อบัญชี "${latestAccountData.account.accountName}" ใหม่ (และตรวจสอบ Google Cloud Consent Screen ให้เป็น In production เพื่อไม่ให้หมดอายุทุก 7 วัน)`);
                authErr.code = 'NEEDS_REAUTH';
                throw authErr;
            }
        }
        return {
            job,
            account: latestAccountData.account,
            accessToken,
            refreshToken,
            refreshAccessToken: async () => {
                const ok = await this.refreshAccountTokenLocked(job.socialAccountId, 0, new Date(), { force: true });
                if (!ok)
                    return null;
                return this.db.getAccountWithSecrets(job.socialAccountId)?.accessToken ?? null;
            },
            asset,
            localFilePath,
            thumbnailPath,
            hasCustomCover,
            getCoverVideoPath: async () => hasCustomCover && customCoverPath
                ? this.storage.ensureCoverPrependedVideo({
                    assetId: asset.id,
                    videoPath: localFilePath,
                    coverPath: customCoverPath,
                    probe: asset.probe,
                })
                : localFilePath,
            onContainerCreated: (containerId, createdAtIso) => {
                const latest = this.db.getJob(job.id);
                const snap = {
                    ...(latest?.metadataSnapshot ?? job.metadataSnapshot),
                    __containerCreatedAt: createdAtIso,
                };
                this.db.updateJob(job.id, {
                    externalContainerId: containerId,
                    metadataSnapshot: snap,
                });
                job.externalContainerId = containerId;
                job.metadataSnapshot = snap;
            },
            settings,
            now,
            log: (level, stage, message, details) => {
                this.db.addJobLog(job.id, level, stage, message, details ?? null);
            },
        };
    }
    async executeClaimedJob(job, now, forcePublishNow) {
        if (isOfficialFacebookReel(job)) {
            return this.executeFacebookReel(job, now, forcePublishNow, false);
        }
        const initialStatus = job.status;
        try {
            const ctx = await this.buildContext(job, now);
            const scheduledMs = new Date(job.scheduledAt).getTime();
            const isDueToPublish = forcePublishNow || now.getTime() >= scheduledMs;
            // Handle Unified API mode
            if (ctx.account.connectionMode === 'UNIFIED_API') {
                if (!isDueToPublish) {
                    return this.db.updateJob(job.id, {
                        strategy: 'JIT_PUBLISH',
                        lockedUntil: null,
                    });
                }
                this.db.updateJob(job.id, { status: 'PUBLISHING' });
                const pub = await publishViaUnifiedApi(ctx);
                this.db.addJobLog(job.id, 'INFO', 'UNIFIED_PUBLISHED', 'เผยแพร่ผ่าน Unified API สำเร็จ', { externalPostId: pub.externalPostId });
                return this.db.updateJob(job.id, {
                    status: 'PUBLISHED',
                    externalPostId: pub.externalPostId,
                    externalUrl: pub.externalUrl,
                    lockedUntil: null,
                    lastError: null,
                    nextRetryAt: null,
                });
            }
            const adapter = getAdapter(job.platform);
            const effectiveStatus = job.status === 'PREUPLOADING' || job.status === 'PREWARMING'
                ? 'QUEUED'
                : job.status === 'PUBLISHING'
                    ? job.externalPostId
                        ? 'NATIVE_SCHEDULED'
                        : 'READY_TO_PUBLISH'
                    : job.status;
            if (effectiveStatus !== job.status) {
                this.db.addJobLog(job.id, 'WARN', 'STALE_JOB_RECOVERED', `กู้คืนงาน ${job.format} ที่ค้างในสถานะ ${job.status} หลังหมดเวลาล็อก → ดำเนินการต่อในสถานะ ${effectiveStatus}`);
            }
            // Step 1: Native Pre-upload (YouTube / Facebook) or Inbox Draft (TikTok)
            if (!forcePublishNow &&
                effectiveStatus === 'QUEUED' &&
                (job.strategy === 'NATIVE_PREUPLOAD' || job.strategy === 'INBOX_DRAFT') &&
                adapter.preUploadSchedule) {
                this.db.updateJob(job.id, { status: 'PREUPLOADING' });
                const preRes = await adapter.preUploadSchedule(ctx);
                return this.db.updateJob(job.id, {
                    status: preRes.status,
                    externalPostId: preRes.externalPostId,
                    externalUrl: preRes.externalUrl,
                    lockedUntil: null,
                    lastError: null,
                    nextRetryAt: null,
                });
            }
            // Step 2: JIT Pre-warm (Instagram container creation + processing wait ahead of scheduled time)
            if (!forcePublishNow &&
                !isDueToPublish &&
                effectiveStatus === 'QUEUED' &&
                job.strategy === 'JIT_PUBLISH') {
                this.db.updateJob(job.id, { status: 'PREWARMING' });
                let containerId = job.externalContainerId;
                let nextSnapshot = { ...job.metadataSnapshot };
                if (adapter.preWarm) {
                    const warmRes = await adapter.preWarm(ctx);
                    containerId = warmRes.externalContainerId;
                    nextSnapshot = {
                        ...nextSnapshot,
                        __containerCreatedAt: warmRes.containerCreatedAt,
                    };
                }
                else {
                    if (ctx.hasCustomCover && ctx.getCoverVideoPath) {
                        await ctx.getCoverVideoPath().catch(() => { });
                    }
                    if (job.platform === 'TIKTOK' &&
                        ctx.account.connectionMode === 'LIVE_OFFICIAL' &&
                        ctx.accessToken) {
                        try {
                            const info = await tiktokAdapter.fetchCreatorInfo(ctx.accessToken, false);
                            const cleanName = formatTikTokAccountDisplayName(info, ctx.account.accountName);
                            this.db.updateAccount(ctx.account.id, {
                                creatorInfo: info,
                                accountName: cleanName,
                            });
                        }
                        catch {
                            // Best-effort creator_info warm-up; publishNow has cached fallback
                        }
                    }
                    this.db.addJobLog(job.id, 'INFO', 'JIT_PREWARM_READY', `เตรียมความพร้อมไฟล์และ Token สำหรับ ${job.format} เรียบร้อย รอเผยแพร่เวลา ${job.scheduledAt}`);
                }
                return this.db.updateJob(job.id, {
                    status: 'READY_TO_PUBLISH',
                    externalContainerId: containerId,
                    metadataSnapshot: nextSnapshot,
                    lockedUntil: null,
                    lastError: null,
                    nextRetryAt: null,
                });
            }
            // Step 3: Publish Now (due scheduled time or manual Run Now)
            if (isDueToPublish) {
                this.db.updateJob(job.id, { status: 'PUBLISHING' });
                const pubRes = await adapter.publishNow(ctx);
                if (pubRes.inboxDraft) {
                    this.db.addJobLog(job.id, 'WARN', 'TIKTOK_INBOX_DRAFT_READY', 'ส่งคลิปเข้า TikTok App Inbox (Draft) สำเร็จ — กรุณาเปิดแอป TikTok บนมือถือเพื่อกดเผยแพร่สาธารณะ', { externalPostId: pubRes.externalPostId, externalUrl: pubRes.externalUrl });
                    return this.db.updateJob(job.id, {
                        status: 'PUBLISHED',
                        externalPostId: pubRes.externalPostId,
                        externalUrl: pubRes.externalUrl,
                        metadataSnapshot: {
                            ...job.metadataSnapshot,
                            __tiktokInboxDraft: true,
                        },
                        lockedUntil: null,
                        lastError: 'ส่งเข้า TikTok App Inbox (Draft) แล้ว — กดเผยแพร่ต่อในแอป TikTok',
                        nextRetryAt: null,
                    });
                }
                this.db.addJobLog(job.id, 'INFO', 'PUBLISHED', `เผยแพร่คลิปบน ${job.format} สำเร็จ`, { externalPostId: pubRes.externalPostId, externalUrl: pubRes.externalUrl });
                return this.db.updateJob(job.id, {
                    status: 'PUBLISHED',
                    externalPostId: pubRes.externalPostId,
                    externalUrl: pubRes.externalUrl,
                    lockedUntil: null,
                    lastError: null,
                    nextRetryAt: null,
                });
            }
            // Not due yet — release lock safely
            return this.db.updateJob(job.id, { lockedUntil: null });
        }
        catch (err) {
            const errorMsg = formatErrorWithCause(err);
            const isNetTransient = isTransientNetworkError(err);
            const errCode = err?.code;
            const isAuthFatal = errCode === 'NEEDS_REAUTH' ||
                /UNAUTHENTICATED|Invalid Credentials|invalid_grant|Token has been expired or revoked/i.test(errorMsg);
            if (isAuthFatal) {
                const acc = this.db.getAccount(job.socialAccountId);
                if (acc && acc.connectionMode === 'LIVE_OFFICIAL') {
                    this.db.updateAccount(job.socialAccountId, { status: 'NEEDS_REAUTH' });
                }
            }
            const nextRetryCount = job.retryCount + 1;
            const effectiveMaxRetries = isNetTransient
                ? Math.max(job.maxRetries, MAX_NETWORK_OUTAGE_RETRIES)
                : job.maxRetries;
            const canRetry = !isAuthFatal && !forcePublishNow && nextRetryCount <= effectiveMaxRetries;
            const safeRecoveryStatus = initialStatus === 'NATIVE_SCHEDULED'
                ? 'NATIVE_SCHEDULED'
                : initialStatus === 'READY_TO_PUBLISH'
                    ? 'READY_TO_PUBLISH'
                    : 'QUEUED';
            // Capped backoff (max 5 minutes) for network outage so job recovers quickly once Wi-Fi reconnects
            const backoffMs = isNetTransient
                ? Math.min(5 * 60_000, Math.pow(2, Math.min(nextRetryCount, 3)) * 30_000)
                : Math.pow(2, nextRetryCount) * 60_000;
            const nextRetryAt = canRetry
                ? new Date(now.getTime() + backoffMs).toISOString()
                : null;
            this.db.addJobLog(job.id, isNetTransient && canRetry ? 'WARN' : 'ERROR', canRetry
                ? isNetTransient
                    ? 'NETWORK_WAIT_RETRY'
                    : 'RETRY_SCHEDULED'
                : 'JOB_FAILED', canRetry
                ? isNetTransient
                    ? `เครือข่าย/อินเทอร์เน็ตขัดข้องชั่วคราว (${errorMsg}) — ระบบจะรอเชื่อมต่อและลองใหม่อัตโนมัติ (ครั้งที่ ${nextRetryCount})`
                    : `เกิดข้อผิดพลาด (${errorMsg}) — จะลองใหม่อัตโนมัติครั้งที่ ${nextRetryCount}/${effectiveMaxRetries}`
                : `งานล้มเหลวถาวร: ${errorMsg}`, {
                retryCount: nextRetryCount,
                maxRetries: effectiveMaxRetries,
                transientNetwork: isNetTransient,
                nextRetryAt,
            });
            const updated = this.db.updateJob(job.id, {
                status: canRetry ? safeRecoveryStatus : 'FAILED',
                retryCount: nextRetryCount,
                nextRetryAt,
                lastError: errorMsg,
                lockedUntil: null,
            });
            if (!canRetry) {
                void this.sendFailureWebhook(updated, errorMsg).catch(() => { });
            }
            return updated;
        }
    }
    async executeFacebookReel(job, now, forcePublishNow, verifyOnly) {
        const lock = job.lockedUntil;
        if (!lock || job.status === 'CANCELLED' || (!verifyOnly && !this.liveFacebookReelsEnabled)) {
            return this.db.updateJob(job.id, { lockedUntil: null }, lock ?? undefined) ?? job;
        }
        const untilScheduled = Date.parse(job.scheduledAt) - now.getTime();
        const nativeSchedule = !forcePublishNow && untilScheduled >= 10 * 60_000 &&
            untilScheduled <= 29 * 24 * 60 * 60_000 && job.strategy === 'NATIVE_PREUPLOAD';
        if (!verifyOnly && !hasFacebookReelIntent(job) && !forcePublishNow && !nativeSchedule && untilScheduled > 0) {
            return this.db.updateJob(job.id, {
                status: 'READY_TO_PUBLISH', lockedUntil: null, nextRetryAt: null,
            }, lock) ?? this.db.getJob(job.id) ?? job;
        }
        try {
            const account = this.db.getAccountWithSecrets(job.socialAccountId);
            const pageId = account?.account.externalAccountId ?? '';
            const cooldown = this.db.facebookReelRateLimitedUntil(pageId, now.toISOString());
            if (cooldown) {
                return this.db.updateJob(job.id, { lockedUntil: null, nextRetryAt: cooldown }, lock) ?? job;
            }
            await runFacebookReel({
                job, now, verifyOnly, nativeSchedule,
                pageId,
                token: account?.account.connectionMode === 'LIVE_OFFICIAL' ? account.accessToken : null,
                loadMedia: async () => prepareFacebookReelMedia(await this.buildContext(job)),
                save: (patch) => {
                    if (!this.db.updateJob(job.id, patch, lock))
                        throw new Error('Facebook Reel worker lease changed');
                },
                log: (level, stage, message, details) => {
                    this.db.addJobLog(job.id, level, stage, message, details);
                },
            });
        }
        catch {
            // A worker may fail after sending a request. Keep the durable intent
            // and allow this Video ID to be checked without posting again.
            const latest = this.db.getJob(job.id);
            if (latest?.lockedUntil === lock) {
                this.db.updateJob(job.id, {
                    status: latest.status === 'PUBLISHED' ? 'PUBLISHED' : 'UNKNOWN',
                    lastError: latest.status === 'PUBLISHED' ? null : 'The Facebook Reel worker stopped before verification completed.',
                    nextRetryAt: null,
                }, lock);
            }
        }
        const finished = this.db.updateJob(job.id, { lockedUntil: null }, lock) ?? this.db.getJob(job.id) ?? job;
        if (finished.status === 'FAILED' && job.status !== 'FAILED' && finished.lastError) {
            void this.sendFailureWebhook(finished, finished.lastError).catch(() => { });
        }
        return finished;
    }
    async sendFailureWebhook(job, errorMsg) {
        const url = this.db.getSettingsFull().notificationWebhookUrl;
        if (!url)
            return;
        await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                event: 'publish_job.failed',
                jobId: job.id,
                platform: job.platform,
                format: job.format,
                scheduledAt: job.scheduledAt,
                error: errorMsg,
                content: `[SyncFlow Studio] Job ${job.id} (${job.format}) failed: ${errorMsg}`,
            }),
        });
    }
}
//# sourceMappingURL=engine.js.map