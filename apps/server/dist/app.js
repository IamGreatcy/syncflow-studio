import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import Busboy from 'busboy';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getCookie, setCookie } from 'hono/cookie';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { CONTENT_FORMATS, METADATA_LANGUAGES, PLATFORMS, computePrewarmIso, detectRecommendedFormats, determinePublishStrategy, formatToPlatform, requiresRealisticAiDisclosure, resolveScheduledTimesForDate, validateFormatMetadata, validateVideoCompatibility, zonedDateTimeToUtcIso, } from '@clipflow/shared';
import { diagnoseFacebookReel } from './services/facebook-diagnostics.js';
import { FACEBOOK_REELS_GRAPH_VERSION } from './adapters/facebook-reel.js';
import { FacebookReelDuplicateError } from './db/database.js';
import { seedDefaultChannelData } from './db/seed.js';
import { checkFfmpegAvailability, extractThumbnails, optimizeVideoForPlatforms, probeVideo, } from './services/media.js';
import { generateMetadataWithAI } from './services/metadata-engine.js';
import { analyzeVideoContentWithAI, isFilenamePlaceholderTopic, mergeBriefWithVideoAnalysis, } from './services/video-analyzer.js';
import { getSyncCutCoverPath, importSyncCutEpisode, listSyncCutEpisodes, } from './services/synccut-bridge.js';
import { hasFacebookReelIntent, isOfficialFacebookReel } from './scheduler/engine.js';
import { isTransientNetworkError } from './services/net-resilience.js';
import { getAdapter, tiktokAdapter } from './adapters/registry.js';
import { formatTikTokAccountDisplayName } from './adapters/tiktok.js';
import { discoverMetaPages, } from './adapters/facebook.js';
const MIME_BY_EXT = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.json': 'application/json',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
};
const LOGIN_PAGE_HTML = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>SyncFlow Studio — เข้าสู่ระบบ</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans Thai",sans-serif;
    background:linear-gradient(160deg,#eef1ff,#f7f7fb 55%,#e9f6ff);color:#1c1c1e}
  .card{width:min(92vw,390px);background:#fff;border-radius:22px;padding:32px 28px;
    box-shadow:0 18px 50px rgba(30,40,90,.14)}
  h1{font-size:20px;margin:0 0 4px}
  p{margin:0 0 20px;color:#6b6b73;font-size:13.5px}
  .field{position:relative;display:flex;align-items:center}
  input{width:100%;padding:13px 64px 13px 14px;font-size:16px;border:1px solid #d9d9e0;border-radius:12px;outline:none}
  input:focus{border-color:#007aff;box-shadow:0 0 0 3px rgba(0,122,255,.15)}
  .toggle{position:absolute;right:8px;padding:6px 10px;font-size:12px;font-weight:600;color:#007aff;
    background:#eef5ff;border:0;border-radius:8px;cursor:pointer;width:auto;margin:0}
  button.primary{width:100%;margin-top:14px;padding:13px;font-size:16px;font-weight:600;color:#fff;
    background:#007aff;border:0;border-radius:12px;cursor:pointer}
  button.primary:disabled{opacity:.6}
  .err{min-height:20px;margin-top:12px;color:#ff3b30;font-size:13px}
</style>
</head>
<body>
<form class="card" id="f">
  <h1>SyncFlow Studio</h1>
  <p>กรอกรหัสผ่านครั้งเดียว ระบบจะจำไว้ในอุปกรณ์นี้ 30 วัน</p>
  <div class="field">
    <input id="p" name="passcode" type="password" placeholder="รหัสผ่าน" autocomplete="current-password" autofocus />
    <button class="toggle" id="t" type="button">แสดง</button>
  </div>
  <button class="primary" id="b" type="submit">เข้าสู่ระบบ</button>
  <div class="err" id="e"></div>
</form>
<script>
  const f=document.getElementById('f'),p=document.getElementById('p'),b=document.getElementById('b'),e=document.getElementById('e'),t=document.getElementById('t');
  t.addEventListener('click',()=>{
    const show=p.type==='password';
    p.type=show?'text':'password';
    t.textContent=show?'ซ่อน':'แสดง';
  });
  async function doLogin(val){
    e.textContent='';b.disabled=true;
    try{
      const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({passcode:val})});
      const d=await r.json().catch(()=>({}));
      if(r.ok){
        const u=new URL(location.href);u.searchParams.delete('passcode');u.searchParams.delete('key');
        location.replace(u.pathname+u.search);
        return;
      }
      e.textContent=d.error||'เข้าสู่ระบบไม่สำเร็จ';
    }catch{e.textContent='เชื่อมต่อเซิร์ฟเวอร์ไม่ได้';}
    b.disabled=false;
  }
  f.addEventListener('submit',(ev)=>{ev.preventDefault();doLogin(p.value);});
  const qs=new URLSearchParams(location.search);
  const autoKey=qs.get('passcode')||qs.get('key');
  if(autoKey){p.value=autoKey;doLogin(autoKey);}
</script>
</body>
</html>`;
export function createApp(params) {
    const { db, storage, scheduler } = params;
    const app = new Hono();
    const oauthStates = new Map();
    const pendingMetaSessions = new Map();
    const inFlightVideoAnalyses = new Map();
    async function ensureMediaVideoAnalysis(assetInput, settings, options) {
        const asset = db.getMediaAsset(assetInput.id) ?? assetInput;
        if (!options?.force && asset.sourceMeta?.videoAnalysis) {
            return { asset, analysis: asset.sourceMeta.videoAnalysis };
        }
        if (!options?.force &&
            asset.sourceMeta?.sourceApp === 'SyncCut Studio' &&
            Boolean(asset.sourceMeta?.brief?.transcriptText &&
                asset.sourceMeta?.brief?.summary)) {
            return { asset, analysis: null };
        }
        if (settings.aiProvider === 'NONE' || !settings.aiApiKey) {
            return { asset, analysis: null };
        }
        const storageKey = asset.optimizedStorageKey || asset.storageKey;
        const localPath = storage.resolveLocalPath(storageKey);
        if (!fs.existsSync(localPath)) {
            try {
                await storage.ensureLocalFile(storageKey, settings);
            }
            catch {
                return { asset, analysis: null };
            }
        }
        if (!options?.force) {
            const existing = inFlightVideoAnalyses.get(asset.id);
            if (existing)
                return existing;
        }
        const work = (async () => {
            const coverPath = asset.customCoverKey
                ? await storage.ensureCustomCover(asset.id, settings).catch(() => null)
                : null;
            const analysis = await analyzeVideoContentWithAI({
                filePath: localPath,
                probe: asset.probe,
                coverPath,
                originalFilename: asset.originalFilename,
                hintLanguage: options?.hintLanguage,
                outputLanguage: options?.outputLanguage,
                settings,
            });
            if (!analysis) {
                return { asset, analysis: null };
            }
            const updated = db.updateMediaAssetSourceMeta(asset.id, { videoAnalysis: analysis }) ??
                asset;
            return { asset: updated, analysis };
        })().finally(() => {
            inFlightVideoAnalyses.delete(asset.id);
        });
        inFlightVideoAnalyses.set(asset.id, work);
        return work;
    }
    function applyMetaPageToAccounts(params) {
        const account = db.getAccount(params.targetAccountId);
        if (!account)
            throw new Error('Account not found');
        const linked = [];
        if (account.platform === 'FACEBOOK') {
            db.updateAccount(account.id, {
                connectionMode: 'LIVE_OFFICIAL',
                accessToken: params.page.pageAccessToken,
                externalAccountId: params.page.pageId,
                accountName: params.page.pageName,
                status: 'CONNECTED',
            });
            linked.push(`Facebook (${params.page.pageName})`);
            if (params.alsoLinkPairedMeta && params.page.igUserId) {
                const igSibling = db
                    .listAccounts(account.channelId)
                    .find((a) => a.platform === 'INSTAGRAM');
                if (igSibling) {
                    db.updateAccount(igSibling.id, {
                        connectionMode: 'LIVE_OFFICIAL',
                        accessToken: params.page.pageAccessToken,
                        externalAccountId: params.page.igUserId,
                        accountName: params.page.igUsername
                            ? `@${params.page.igUsername}`
                            : params.page.igName || params.page.pageName,
                        status: 'CONNECTED',
                    });
                    linked.push(`Instagram (${params.page.igUsername || params.page.igUserId})`);
                }
            }
        }
        else if (account.platform === 'INSTAGRAM') {
            if (!params.page.igUserId) {
                throw new Error(`เพจ "${params.page.pageName}" ยังไม่ได้เชื่อมกับ Instagram Business Account`);
            }
            db.updateAccount(account.id, {
                connectionMode: 'LIVE_OFFICIAL',
                accessToken: params.page.pageAccessToken,
                externalAccountId: params.page.igUserId,
                accountName: params.page.igUsername
                    ? `@${params.page.igUsername}`
                    : params.page.igName || params.page.pageName,
                status: 'CONNECTED',
            });
            linked.push(`Instagram (${params.page.igUsername || params.page.igUserId})`);
            if (params.alsoLinkPairedMeta) {
                const fbSibling = db
                    .listAccounts(account.channelId)
                    .find((a) => a.platform === 'FACEBOOK');
                if (fbSibling) {
                    db.updateAccount(fbSibling.id, {
                        connectionMode: 'LIVE_OFFICIAL',
                        accessToken: params.page.pageAccessToken,
                        externalAccountId: params.page.pageId,
                        accountName: params.page.pageName,
                        status: 'CONNECTED',
                    });
                    linked.push(`Facebook (${params.page.pageName})`);
                }
            }
        }
        return {
            linked,
            accounts: db.listAccounts(account.channelId),
        };
    }
    function getPublicBaseUrl(c) {
        const envUrl = process.env.APP_BASE_URL?.trim();
        if (envUrl)
            return envUrl.replace(/\/+$/, '');
        const fwdProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
        const fwdHost = (c.req.header('x-forwarded-host')?.split(',')[0] ||
            c.req.header('host'))?.trim();
        if (fwdHost) {
            const proto = fwdProto || new URL(c.req.url).protocol.replace(/:$/, '') || 'http';
            return `${proto}://${fwdHost}`;
        }
        return new URL(c.req.url).origin;
    }
    function safePasscodeEquals(a, b) {
        const bufA = Buffer.from(a, 'utf8');
        const bufB = Buffer.from(b, 'utf8');
        if (bufA.length !== bufB.length)
            return false;
        return timingSafeEqual(bufA, bufB);
    }
    const SESSION_COOKIE = 'sf_session';
    const loginAttempts = new Map();
    function pruneTransientMaps() {
        const now = Date.now();
        const maxAgeMs = 15 * 60_000;
        for (const [k, v] of oauthStates) {
            if (now - v.createdAt > maxAgeMs)
                oauthStates.delete(k);
        }
        for (const [k, v] of pendingMetaSessions) {
            if (now - v.createdAt > maxAgeMs)
                pendingMetaSessions.delete(k);
        }
        for (const [k, v] of loginAttempts) {
            if (v.resetAt <= now)
                loginAttempts.delete(k);
        }
    }
    function jsonWithEtag(c, payload) {
        const json = JSON.stringify(payload);
        const hash = createHash('sha1').update(json).digest('hex').slice(0, 16);
        const etag = `W/"${hash}"`;
        const ifNoneMatch = c.req.header('if-none-match');
        if (ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
            return new Response(null, {
                status: 304,
                headers: {
                    ETag: etag,
                    'Cache-Control': 'no-cache',
                },
            });
        }
        return new Response(json, {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                ETag: etag,
                'Cache-Control': 'no-cache',
            },
        });
    }
    function sessionTokenFor(passcode) {
        return createHmac('sha256', passcode).update('syncflow-session-v1').digest('hex');
    }
    const compressMiddleware = compress();
    app.use('*', async (c, next) => {
        const p = c.req.path;
        if (/^\/api\/media\/[^/]+\/(?:stream|thumbnail\/\d+|custom-cover)$/.test(p) ||
            /^\/api\/integrations\/synccut\/episodes\/[^/]+\/cover$/.test(p) ||
            p === '/api/admin/export-db') {
            await next();
            return;
        }
        return compressMiddleware(c, next);
    });
    app.use('/api/*', cors({
        origin: '*',
        allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization', 'x-studio-passcode'],
    }));
    // Optional Public Cloud Access Lock (active whenever STUDIO_PASSCODE env var is set)
    app.use('*', async (c, next) => {
        const passcode = process.env.STUDIO_PASSCODE?.trim();
        if (!passcode || c.req.method === 'OPTIONS') {
            await next();
            return;
        }
        const reqPath = c.req.path;
        if (reqPath === '/api/health' ||
            reqPath === '/api/auth/login' ||
            /^\/api\/oauth\/[^/]+\/callback$/i.test(reqPath)) {
            await next();
            return;
        }
        const sessionCookie = getCookie(c, SESSION_COOKIE);
        if (sessionCookie && safePasscodeEquals(sessionCookie, sessionTokenFor(passcode))) {
            await next();
            return;
        }
        const headerPass = c.req.header('x-studio-passcode')?.trim();
        if (headerPass && safePasscodeEquals(headerPass, passcode)) {
            await next();
            return;
        }
        const auth = c.req.header('authorization')?.trim() || '';
        if (auth.toLowerCase().startsWith('bearer ')) {
            const token = auth.slice(7).trim();
            if (safePasscodeEquals(token, passcode)) {
                await next();
                return;
            }
        }
        else if (auth.toLowerCase().startsWith('basic ')) {
            try {
                const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
                const colonIdx = decoded.indexOf(':');
                const supplied = colonIdx >= 0 ? decoded.slice(colonIdx + 1) : decoded;
                if (safePasscodeEquals(supplied, passcode)) {
                    await next();
                    return;
                }
            }
            catch {
                // Invalid base64
            }
        }
        if (reqPath.startsWith('/api/')) {
            return c.json({ error: 'Unauthorized: STUDIO_PASSCODE required' }, 401);
        }
        return c.html(LOGIN_PAGE_HTML, 401);
    });
    app.post('/api/auth/login', async (c) => {
        const passcode = process.env.STUDIO_PASSCODE?.trim();
        if (!passcode) {
            return c.json({ ok: true, authRequired: false });
        }
        const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
            c.req.header('x-real-ip') ||
            'local';
        const now = Date.now();
        const entry = loginAttempts.get(ip);
        if (entry && entry.resetAt > now && entry.count >= 8) {
            return c.json({ error: 'ลองรหัสผิดหลายครั้งเกินไป กรุณารอ 1 นาทีแล้วลองใหม่' }, 429);
        }
        let supplied = '';
        try {
            const body = (await c.req.json());
            supplied = typeof body.passcode === 'string' ? body.passcode.trim() : '';
        }
        catch {
            supplied = '';
        }
        if (!supplied || !safePasscodeEquals(supplied, passcode)) {
            loginAttempts.set(ip, {
                count: entry && entry.resetAt > now ? entry.count + 1 : 1,
                resetAt: entry && entry.resetAt > now ? entry.resetAt : now + 60_000,
            });
            return c.json({ error: 'รหัสผ่านไม่ถูกต้อง' }, 401);
        }
        loginAttempts.delete(ip);
        const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || '';
        setCookie(c, SESSION_COOKIE, sessionTokenFor(passcode), {
            httpOnly: true,
            sameSite: 'Lax',
            secure: proto === 'https',
            path: '/',
            maxAge: 60 * 60 * 24 * 30,
        });
        return c.json({ ok: true });
    });
    app.post('/api/auth/logout', (c) => {
        setCookie(c, SESSION_COOKIE, '', {
            httpOnly: true,
            sameSite: 'Lax',
            path: '/',
            maxAge: 0,
        });
        return c.json({ ok: true });
    });
    // ---------- Health ----------
    app.get('/api/health', async (c) => {
        const tools = await checkFfmpegAvailability();
        const stats = db.getHealthStats();
        return c.json({
            ok: true,
            timestamp: new Date().toISOString(),
            tools,
            stats,
            schedulerLastTickAt: scheduler.lastTickAt,
        });
    });
    // ---------- Channels (max 3 default) ----------
    app.get('/api/runtime/facebook', (c) => c.json({
        verifier: 'durable-reel-status',
        requestedGraphVersion: FACEBOOK_REELS_GRAPH_VERSION,
        runtime: params.runtime ?? null,
        schedulerLastTickAt: scheduler.lastTickAt,
    }));
    app.get('/api/channels', (c) => {
        const channels = db.listChannels().map((ch) => ({
            ...ch,
            accounts: db.listAccounts(ch.id),
        }));
        return c.json({ channels });
    });
    app.post('/api/channels', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            name: z.string().min(1).max(80),
            color: z.string().optional(),
            timezone: z.string().optional(),
            description: z.string().optional(),
            defaultTone: z
                .enum([
                'FRIENDLY',
                'EDUCATIONAL',
                'ENTERTAINING',
                'PROFESSIONAL',
                'URGENT_HOOK',
                'STORY',
            ])
                .optional(),
            defaultLanguage: z.enum(METADATA_LANGUAGES).optional(),
            seedDefaults: z.boolean().optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        try {
            const channel = db.createChannel(parsed.data);
            if (parsed.data.seedDefaults !== false) {
                seedDefaultChannelData(db, channel.id);
            }
            return c.json({ channel: { ...channel, accounts: db.listAccounts(channel.id) } }, 201);
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.patch('/api/channels/:id', async (c) => {
        const id = c.req.param('id');
        const body = await c.req.json();
        if (body.defaultLanguage !== undefined &&
            !METADATA_LANGUAGES.includes(body.defaultLanguage)) {
            return c.json({ error: 'Invalid defaultLanguage' }, 400);
        }
        const updated = db.updateChannel(id, body);
        if (!updated)
            return c.json({ error: 'Channel not found' }, 404);
        return c.json({ channel: updated });
    });
    app.delete('/api/channels/:id', (c) => {
        const id = c.req.param('id');
        const ok = db.deleteChannel(id);
        if (!ok)
            return c.json({ error: 'Channel not found' }, 404);
        return c.json({ ok: true });
    });
    // ---------- Social Accounts & OAuth ----------
    app.get('/api/accounts', (c) => {
        const channelId = c.req.query('channelId');
        return c.json({ accounts: db.listAccounts(channelId || undefined) });
    });
    app.post('/api/accounts', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            channelId: z.string().min(1),
            platform: z.enum(PLATFORMS),
            accountName: z.string().min(1),
            externalAccountId: z.string().optional(),
            connectionMode: z
                .enum(['SIMULATION', 'LIVE_OFFICIAL', 'UNIFIED_API'])
                .optional(),
            config: z.record(z.unknown()).optional(),
            accessToken: z.string().optional(),
            refreshToken: z.string().optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const account = db.createAccount(parsed.data);
        return c.json({ account }, 201);
    });
    app.patch('/api/accounts/:id', async (c) => {
        const id = c.req.param('id');
        const body = await c.req.json();
        const updated = db.updateAccount(id, body);
        if (!updated)
            return c.json({ error: 'Account not found' }, 404);
        return c.json({ account: updated });
    });
    app.delete('/api/accounts/:id', (c) => {
        const id = c.req.param('id');
        const ok = db.deleteAccount(id);
        if (!ok)
            return c.json({ error: 'Account not found' }, 404);
        return c.json({ ok: true });
    });
    app.get('/api/accounts/:id/oauth-url', (c) => {
        const id = c.req.param('id');
        const account = db.getAccount(id);
        if (!account)
            return c.json({ error: 'Account not found' }, 404);
        const adapter = getAdapter(account.platform);
        if (!adapter.getAuthUrl) {
            return c.json({ error: 'Platform does not support OAuth' }, 400);
        }
        const customRedirect = c.req.query('redirectUri')?.trim();
        if (customRedirect && !/^https?:\/\//i.test(customRedirect)) {
            return c.json({ error: 'Redirect URI ต้องขึ้นต้นด้วย http:// หรือ https://' }, 400);
        }
        const baseUrl = getPublicBaseUrl(c);
        const redirectUri = customRedirect || `${baseUrl}/api/oauth/${account.platform.toLowerCase()}/callback`;
        const state = randomBytes(16).toString('hex');
        pruneTransientMaps();
        oauthStates.set(state, {
            accountId: account.id,
            platform: account.platform,
            redirectUri,
            createdAt: Date.now(),
        });
        try {
            const credentials = db.getSettingsFull();
            const url = adapter.getAuthUrl({
                accountId: account.id,
                redirectUri,
                state,
                credentials,
            });
            return c.json({ url, callbackUrl: redirectUri });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    async function completeOAuthExchange(entry, code) {
        const adapter = getAdapter(entry.platform);
        if (!adapter.exchangeCode) {
            throw new Error('Exchange unsupported');
        }
        const credentials = db.getSettingsFull();
        const tokens = await adapter.exchangeCode({
            code,
            redirectUri: entry.redirectUri,
            credentials,
        });
        const updated = db.updateAccount(entry.accountId, {
            connectionMode: 'LIVE_OFFICIAL',
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken ?? undefined,
            tokenExpiresAt: tokens.expiresAt ?? null,
            externalAccountId: tokens.externalAccountId,
            accountName: tokens.accountName,
            creatorInfo: tokens.creatorInfo ?? undefined,
            status: 'CONNECTED',
        });
        if (entry.platform === 'FACEBOOK' && tokens.pairedIgAccount && updated) {
            const igSibling = db
                .listAccounts(updated.channelId)
                .find((a) => a.platform === 'INSTAGRAM' && !a.hasAccessToken);
            if (igSibling) {
                db.updateAccount(igSibling.id, {
                    connectionMode: 'LIVE_OFFICIAL',
                    accessToken: tokens.accessToken,
                    externalAccountId: tokens.pairedIgAccount.igUserId,
                    accountName: tokens.pairedIgAccount.igUsername
                        ? `@${tokens.pairedIgAccount.igUsername}`
                        : tokens.pairedIgAccount.igName || updated.accountName,
                    status: 'CONNECTED',
                });
            }
        }
        return updated;
    }
    app.get('/api/oauth/:platform/callback', async (c) => {
        const code = c.req.query('code');
        const state = c.req.query('state');
        const errorParam = c.req.query('error');
        const webBase = process.env.WEB_BASE_URL || '';
        if (errorParam) {
            return c.html(`<h2>OAuth Rejected: ${errorParam}</h2><p><a href="${webBase || '/'}">กลับหน้าหลัก</a></p>`, 400);
        }
        if (!code || !state) {
            return c.json({ error: 'Missing code or state' }, 400);
        }
        const entry = oauthStates.get(state);
        if (!entry || Date.now() - entry.createdAt > 15 * 60_000) {
            return c.json({ error: 'Invalid or expired OAuth state' }, 400);
        }
        oauthStates.delete(state);
        try {
            await completeOAuthExchange(entry, code);
            const fallbackUrl = `${webBase || ''}/?oauth=success&platform=${entry.platform}`;
            return c.html(`<!doctype html>
<html lang="th"><head><meta charset="utf-8"><title>SyncFlow Studio OAuth</title></head>
<body style="font-family:-apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f5f5f7;color:#1d1d1f;">
  <div style="background:#fff;padding:28px 32px;border-radius:18px;box-shadow:0 8px 30px rgba(0,0,0,.08);text-align:center;max-width:380px;">
    <div style="font-size:32px;margin-bottom:8px;">✓</div>
    <h2 style="margin:0 0 8px;font-size:18px;">เชื่อมต่อ ${entry.platform} สำเร็จ!</h2>
    <p style="margin:0 0 18px;font-size:13px;color:#6e6e73;">หน้าต่างนี้จะปิดอัตโนมัติในสักครู่</p>
    <a href="${fallbackUrl}" style="display:inline-block;background:#007aff;color:#fff;padding:8px 18px;border-radius:999px;text-decoration:none;font-size:13px;font-weight:600;">กลับไปหน้าหลัก</a>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage({ type: 'syncflow_oauth_done', platform: ${JSON.stringify(entry.platform)}, accountId: ${JSON.stringify(entry.accountId)} }, '*');
        setTimeout(() => window.close(), 600);
      } else {
        setTimeout(() => { window.location.href = ${JSON.stringify(fallbackUrl)}; }, 800);
      }
    } catch (e) {}
  </script>
</body></html>`);
        }
        catch (err) {
            return c.html(`<h2>OAuth Exchange Failed</h2><pre>${err instanceof Error ? err.message : String(err)}</pre><a href="${webBase || '/'}">กลับหน้าหลัก</a>`, 500);
        }
    });
    app.post('/api/accounts/:id/oauth-complete-url', async (c) => {
        const id = c.req.param('id');
        const account = db.getAccount(id);
        if (!account)
            return c.json({ error: 'Account not found' }, 404);
        const body = await c.req.json();
        const schema = z.object({
            redirectedUrl: z.string().min(5),
            redirectUri: z.string().optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'กรุณาวาง URL ที่ได้หลัง Login' }, 400);
        }
        let parsedUrl;
        try {
            parsedUrl = new URL(parsed.data.redirectedUrl.trim());
        }
        catch {
            return c.json({ error: 'รูปแบบ URL ไม่ถูกต้อง' }, 400);
        }
        const errParam = parsedUrl.searchParams.get('error');
        if (errParam) {
            return c.json({ error: `OAuth error: ${errParam}` }, 400);
        }
        const code = parsedUrl.searchParams.get('code');
        const state = parsedUrl.searchParams.get('state');
        if (!code) {
            return c.json({ error: 'ไม่พบพารามิเตอร์ code= ใน URL นี้' }, 400);
        }
        const entry = state ? oauthStates.get(state) : undefined;
        const resolvedEntry = entry && Date.now() - entry.createdAt <= 15 * 60_000
            ? entry
            : {
                accountId: account.id,
                platform: account.platform,
                redirectUri: parsed.data.redirectUri?.trim() ||
                    `${parsedUrl.origin}${parsedUrl.pathname}`,
                createdAt: Date.now(),
            };
        if (state)
            oauthStates.delete(state);
        try {
            const updated = await completeOAuthExchange(resolvedEntry, code);
            return c.json({
                connected: true,
                account: updated,
                accounts: db.listAccounts(account.channelId),
            });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/accounts/:id/connect-token', async (c) => {
        const id = c.req.param('id');
        const account = db.getAccount(id);
        if (!account)
            return c.json({ error: 'Account not found' }, 404);
        const body = await c.req.json();
        const schema = z.object({
            accessToken: z.string().min(5),
            refreshToken: z.string().optional(),
            expiresInSec: z.number().optional(),
            selectedPageId: z.string().optional(),
            alsoLinkPairedMeta: z.boolean().default(true),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'กรุณาใส่ Access Token ให้ถูกต้อง' }, 400);
        }
        const token = parsed.data.accessToken.trim();
        const effectiveExpiresInSec = parsed.data.expiresInSec ?? (account.platform === 'YOUTUBE' ? 3600 : undefined);
        const expiresAt = effectiveExpiresInSec
            ? new Date(Date.now() + effectiveExpiresInSec * 1000).toISOString()
            : null;
        try {
            if (account.platform === 'YOUTUBE') {
                const chRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${token}` } });
                if (!chRes.ok) {
                    throw new Error(`Google Token ไม่ถูกต้องหรือไม่มีสิทธิ์ YouTube (${chRes.status}): ${await chRes.text()}`);
                }
                const chData = (await chRes.json());
                const first = chData.items?.[0];
                if (!first?.id) {
                    throw new Error('ไม่พบช่อง YouTube ใน Google Token นี้');
                }
                const updated = db.updateAccount(account.id, {
                    connectionMode: 'LIVE_OFFICIAL',
                    accessToken: token,
                    refreshToken: parsed.data.refreshToken?.trim() || undefined,
                    tokenExpiresAt: expiresAt,
                    externalAccountId: first.id,
                    accountName: first.snippet?.title || account.accountName,
                    status: 'CONNECTED',
                });
                return c.json({
                    connected: true,
                    linked: [`YouTube (${updated?.accountName})`],
                    accounts: db.listAccounts(account.channelId),
                });
            }
            if (account.platform === 'FACEBOOK' || account.platform === 'INSTAGRAM') {
                const pages = await discoverMetaPages(token);
                if (pages.length === 0) {
                    throw new Error('ไม่พบ Facebook Page ที่จัดการได้ใน Token นี้ (ตรวจสอบสิทธิ์ pages_show_list และ pages_manage_posts)');
                }
                if (pages.length > 1 && !parsed.data.selectedPageId) {
                    pruneTransientMaps();
                    const sessionId = randomBytes(12).toString('hex');
                    pendingMetaSessions.set(sessionId, {
                        accountId: account.id,
                        pages,
                        createdAt: Date.now(),
                    });
                    return c.json({
                        needsPageSelection: true,
                        sessionId,
                        pages: pages.map((p) => ({
                            pageId: p.pageId,
                            pageName: p.pageName,
                            igUserId: p.igUserId,
                            igUsername: p.igUsername,
                            igName: p.igName,
                        })),
                    });
                }
                const chosen = parsed.data.selectedPageId
                    ? pages.find((p) => p.pageId === parsed.data.selectedPageId)
                    : pages[0];
                if (!chosen) {
                    throw new Error('ไม่พบ Page ID ที่เลือก');
                }
                const res = applyMetaPageToAccounts({
                    targetAccountId: account.id,
                    page: chosen,
                    alsoLinkPairedMeta: parsed.data.alsoLinkPairedMeta,
                });
                return c.json({ connected: true, ...res });
            }
            // TIKTOK
            let creatorInfo = account.creatorInfo;
            let accountName = account.accountName;
            try {
                creatorInfo = await tiktokAdapter.fetchCreatorInfo(token, false);
                accountName = formatTikTokAccountDisplayName(creatorInfo, account.accountName);
            }
            catch {
                // Allow saving sandbox token even if creator_info rate/scope varies
            }
            db.updateAccount(account.id, {
                connectionMode: 'LIVE_OFFICIAL',
                accessToken: token,
                refreshToken: parsed.data.refreshToken?.trim() || undefined,
                tokenExpiresAt: expiresAt,
                creatorInfo,
                accountName,
                status: 'CONNECTED',
            });
            return c.json({
                connected: true,
                linked: [`TikTok (${accountName})`],
                accounts: db.listAccounts(account.channelId),
            });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/accounts/:id/select-meta-page', async (c) => {
        const id = c.req.param('id');
        const body = await c.req.json();
        const schema = z.object({
            sessionId: z.string().min(1),
            pageId: z.string().min(1),
            alsoLinkPairedMeta: z.boolean().default(true),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const sess = pendingMetaSessions.get(parsed.data.sessionId);
        if (!sess ||
            sess.accountId !== id ||
            Date.now() - sess.createdAt > 15 * 60_000) {
            return c.json({ error: 'Session หมดอายุ กรุณาวาง Token ใหม่อีกครั้ง' }, 400);
        }
        const page = sess.pages.find((p) => p.pageId === parsed.data.pageId);
        if (!page) {
            return c.json({ error: 'ไม่พบเพจที่เลือก' }, 404);
        }
        pendingMetaSessions.delete(parsed.data.sessionId);
        try {
            const res = applyMetaPageToAccounts({
                targetAccountId: id,
                page,
                alsoLinkPairedMeta: parsed.data.alsoLinkPairedMeta,
            });
            return c.json({ connected: true, ...res });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/accounts/:id/creator-info', async (c) => {
        const id = c.req.param('id');
        const secrets = db.getAccountWithSecrets(id);
        if (!secrets)
            return c.json({ error: 'Account not found' }, 404);
        if (secrets.account.platform !== 'TIKTOK') {
            return c.json({ error: 'Creator info is only for TikTok accounts' }, 400);
        }
        try {
            const info = await tiktokAdapter.fetchCreatorInfo(secrets.accessToken, secrets.account.connectionMode === 'SIMULATION');
            const nextName = secrets.account.connectionMode === 'LIVE_OFFICIAL'
                ? formatTikTokAccountDisplayName(info, secrets.account.accountName)
                : secrets.account.accountName;
            const updated = db.updateAccount(id, {
                creatorInfo: info,
                accountName: nextName,
            });
            return c.json({ creatorInfo: info, account: updated });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/accounts/:id/refresh-token', async (c) => {
        const id = c.req.param('id');
        const secrets = db.getAccountWithSecrets(id);
        if (!secrets)
            return c.json({ error: 'Account not found' }, 404);
        if (secrets.account.connectionMode === 'SIMULATION') {
            return c.json({ ok: true, message: 'Simulation account does not require token refresh' });
        }
        const adapter = getAdapter(secrets.account.platform);
        if (!adapter.refreshAccessToken || !secrets.refreshToken) {
            return c.json({ error: 'No refresh token available for this account' }, 400);
        }
        try {
            const credentials = db.getSettingsFull();
            const next = await adapter.refreshAccessToken(secrets.refreshToken, credentials);
            const updated = db.updateAccount(id, {
                accessToken: next.accessToken,
                refreshToken: next.refreshToken ?? secrets.refreshToken,
                tokenExpiresAt: next.expiresAt ?? null,
                status: 'CONNECTED',
            });
            return c.json({ ok: true, account: updated });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!isTransientNetworkError(err) &&
                /invalid_grant|unauthorized_client|invalid_client|400|401|revoked|expired/i.test(msg)) {
                db.updateAccount(id, { status: 'NEEDS_REAUTH' });
            }
            return c.json({ error: msg }, 400);
        }
    });
    // ---------- Schedule Rules Matrix ----------
    app.get('/api/channels/:channelId/schedule-rules', (c) => {
        const channelId = c.req.param('channelId');
        return c.json({ rules: db.listScheduleRules(channelId) });
    });
    app.put('/api/channels/:channelId/schedule-rules', async (c) => {
        const channelId = c.req.param('channelId');
        const body = await c.req.json();
        const schema = z.object({
            rules: z.array(z.object({
                id: z.string().optional(),
                socialAccountId: z.string().min(1),
                dayOfWeek: z.number().int().min(0).max(6),
                clipType: z.enum(['ANY', 'SHORT', 'LONG']).optional(),
                slotOrder: z.number().int().min(1).max(10).optional(),
                localTime: z.string().regex(/^\d{2}:\d{2}$/),
                isActive: z.boolean().optional(),
            })),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const rules = db.replaceScheduleRules(channelId, parsed.data.rules);
        return c.json({ rules });
    });
    app.post('/api/channels/:channelId/resolve-slots', async (c) => {
        const channelId = c.req.param('channelId');
        const channel = db.getChannel(channelId);
        if (!channel)
            return c.json({ error: 'Channel not found' }, 404);
        const body = await c.req.json();
        const schema = z.object({
            targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            clipCategory: z.enum(['SHORT', 'LONG']).default('SHORT'),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const rules = db.listScheduleRules(channelId);
        const accounts = db.listAccounts(channelId);
        const slots = resolveScheduledTimesForDate({
            dateStr: parsed.data.targetDate,
            timezone: channel.timezone,
            rules,
            accounts,
            clipCategory: parsed.data.clipCategory,
            minLeadMinutes: 2,
        });
        return c.json({ slots });
    });
    // ---------- Metadata Templates ----------
    app.get('/api/templates', (c) => {
        const channelId = c.req.query('channelId');
        return c.json({ templates: db.listTemplates(channelId || undefined) });
    });
    app.put('/api/templates', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            channelId: z.string().min(1),
            format: z.enum(CONTENT_FORMATS),
            name: z.string().min(1),
            titlePrefix: z.string().optional(),
            titleSuffix: z.string().optional(),
            descriptionHeader: z.string().optional(),
            descriptionFooter: z.string().optional(),
            defaultHashtags: z.array(z.string()).optional(),
            defaultTags: z.array(z.string()).optional(),
            defaultCta: z.string().optional(),
            platformDefaults: z.record(z.unknown()).optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const template = db.upsertTemplate(parsed.data);
        return c.json({ template });
    });
    // ---------- Media Upload, Streaming, Thumbnails & Optimization ----------
    app.get('/api/media', (c) => {
        const channelId = c.req.query('channelId');
        return c.json({ assets: db.listMediaAssets(channelId || undefined) });
    });
    app.post('/api/media/upload', async (c) => {
        const headersObj = Object.fromEntries(c.req.raw.headers.entries());
        const contentType = headersObj['content-type'] || '';
        if (!contentType.includes('multipart/form-data')) {
            return c.json({ error: 'Content-Type must be multipart/form-data' }, 400);
        }
        const incomingStream = c.env?.incoming ??
            (c.req.raw.body
                ? Readable.fromWeb(c.req.raw.body)
                : null);
        if (!incomingStream) {
            return c.json({ error: 'Missing request body stream' }, 400);
        }
        const assetId = `med_${randomUUID().slice(0, 8)}`;
        const settings = db.getSettingsFull();
        try {
            const uploadResult = await new Promise((resolve, reject) => {
                const bb = Busboy({
                    headers: headersObj,
                    defParamCharset: 'utf8',
                    limits: { fileSize: 4 * 1024 * 1024 * 1024 }, // 4 GB ceiling
                });
                let channelId = '';
                let filePromise = null;
                let origName = 'video.mp4';
                let mimeType = 'video/mp4';
                bb.on('field', (name, val) => {
                    if (name === 'channelId')
                        channelId = val;
                });
                bb.on('file', (_fieldname, fileStream, info) => {
                    origName = info.filename || 'video.mp4';
                    mimeType = info.mimeType || 'video/mp4';
                    filePromise = storage.saveUploadStream({
                        assetId,
                        originalFilename: origName,
                        mimeType,
                        stream: fileStream,
                        settings,
                        skipR2: true,
                    });
                });
                bb.on('error', (err) => reject(err));
                bb.on('finish', async () => {
                    try {
                        if (!filePromise) {
                            reject(new Error('ไม่พบไฟล์วิดีโอในคำขออัปโหลด'));
                            return;
                        }
                        const saved = await filePromise;
                        if (!channelId) {
                            const firstChannel = db.listChannels()[0];
                            channelId = firstChannel?.id || '';
                        }
                        resolve({
                            channelId,
                            saved,
                            originalFilename: origName,
                            mimeType,
                        });
                    }
                    catch (err) {
                        reject(err);
                    }
                });
                incomingStream.pipe(bb);
            });
            const thumbDir = storage.resolveThumbnailDir(assetId);
            const [syncRes, mediaMeta] = await Promise.all([
                storage.syncLocalFileToStorage({
                    localPath: uploadResult.saved.localPath,
                    storageKey: uploadResult.saved.storageKey,
                    mimeType: uploadResult.mimeType,
                    settings,
                }),
                (async () => {
                    const probe = await probeVideo(uploadResult.saved.localPath);
                    const detection = detectRecommendedFormats(probe);
                    const thumbFiles = await extractThumbnails(uploadResult.saved.localPath, thumbDir, probe.durationSec);
                    return { probe, detection, thumbFiles };
                })(),
            ]);
            const { probe, detection, thumbFiles } = mediaMeta;
            const asset = db.createMediaAsset({
                id: assetId,
                channelId: uploadResult.channelId,
                originalFilename: uploadResult.originalFilename,
                storageProvider: syncRes.storageProvider,
                storageKey: uploadResult.saved.storageKey,
                publicUrl: syncRes.publicUrl,
                thumbnailPaths: thumbFiles,
                mimeType: uploadResult.mimeType,
                fileSizeBytes: syncRes.sizeBytes,
                probe,
                orientation: detection.orientation,
                clipCategory: detection.clipCategory,
                status: 'READY',
            });
            const warningsByFormat = {};
            for (const fmt of CONTENT_FORMATS) {
                warningsByFormat[fmt] = validateVideoCompatibility(fmt, probe);
            }
            return c.json({
                asset,
                detection,
                warningsByFormat,
            }, 201);
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/media/:id/optimize', async (c) => {
        const id = c.req.param('id');
        const asset = db.getMediaAsset(id);
        if (!asset)
            return c.json({ error: 'Media asset not found' }, 404);
        const settings = db.getSettingsFull();
        const inputPath = await storage.ensureLocalFile(asset.storageKey, settings);
        const optimizedKey = `${asset.id}_optimized.mp4`;
        const outputPath = storage.resolveLocalPath(optimizedKey);
        try {
            const opt = await optimizeVideoForPlatforms(inputPath, outputPath, asset.probe);
            const sync = await storage.syncLocalFileToStorage({
                localPath: outputPath,
                storageKey: optimizedKey,
                mimeType: 'video/mp4',
                settings,
            });
            const updated = db.updateMediaAssetOptimized(asset.id, optimizedKey, opt.probe, sync.sizeBytes, sync.publicUrl);
            const detection = detectRecommendedFormats(opt.probe);
            const warningsByFormat = {};
            for (const fmt of CONTENT_FORMATS) {
                warningsByFormat[fmt] = validateVideoCompatibility(fmt, opt.probe);
            }
            return c.json({
                action: opt.action,
                asset: updated,
                detection,
                warningsByFormat,
            });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
    });
    app.get('/api/media/:id/thumbnail/:idx', async (c) => {
        const id = c.req.param('id');
        const idx = Number(c.req.param('idx'));
        const asset = db.getMediaAsset(id);
        if (!asset || !asset.thumbnailPaths[idx]) {
            return c.json({ error: 'Thumbnail not found' }, 404);
        }
        const thumbPath = path.join(storage.resolveThumbnailDir(asset.id), asset.thumbnailPaths[idx]);
        if (!fs.existsSync(thumbPath)) {
            return c.json({ error: 'Thumbnail file missing' }, 404);
        }
        const buf = await fs.promises.readFile(thumbPath);
        return new Response(buf, {
            status: 200,
            headers: {
                'Content-Type': 'image/jpeg',
                'Cache-Control': 'public, max-age=3600',
            },
        });
    });
    app.get('/api/media/:id/custom-cover', async (c) => {
        const id = c.req.param('id');
        const asset = db.getMediaAsset(id);
        if (!asset?.customCoverKey) {
            return c.json({ error: 'Custom cover not found' }, 404);
        }
        const coverPath = storage.resolveCustomCoverPath(asset.id);
        if (!fs.existsSync(coverPath)) {
            return c.json({ error: 'Custom cover file missing' }, 404);
        }
        const buf = await fs.promises.readFile(coverPath);
        return new Response(buf, {
            status: 200,
            headers: {
                'Content-Type': 'image/jpeg',
                'Cache-Control': 'no-cache',
            },
        });
    });
    app.post('/api/media/:id/cover', async (c) => {
        const id = c.req.param('id');
        const asset = db.getMediaAsset(id);
        if (!asset)
            return c.json({ error: 'Media asset not found' }, 404);
        const headersObj = Object.fromEntries(c.req.raw.headers.entries());
        const contentType = headersObj['content-type'] || '';
        if (!contentType.includes('multipart/form-data')) {
            return c.json({ error: 'Content-Type must be multipart/form-data' }, 400);
        }
        const incomingStream = c.env?.incoming ??
            (c.req.raw.body
                ? Readable.fromWeb(c.req.raw.body)
                : null);
        if (!incomingStream) {
            return c.json({ error: 'Missing request body stream' }, 400);
        }
        const tmpCoverPath = path.join(os.tmpdir(), `syncflow_cover_${asset.id}_${Date.now()}`);
        try {
            await new Promise((resolve, reject) => {
                const bb = Busboy({
                    headers: headersObj,
                    limits: { fileSize: 25 * 1024 * 1024 },
                });
                let filePromise = null;
                bb.on('file', (_name, stream) => {
                    filePromise = pipeline(stream, fs.createWriteStream(tmpCoverPath));
                });
                bb.on('error', reject);
                bb.on('finish', async () => {
                    try {
                        if (!filePromise) {
                            reject(new Error('ไม่พบไฟล์ภาพปกในการอัปโหลด'));
                            return;
                        }
                        await filePromise;
                        resolve();
                    }
                    catch (err) {
                        reject(err);
                    }
                });
                incomingStream.pipe(bb);
            });
            const settings = db.getSettingsFull();
            const saved = await storage.saveCustomCoverFromPath({
                assetId: asset.id,
                sourceFilePath: tmpCoverPath,
                settings,
            });
            const updated = db.updateMediaAssetCover(asset.id, saved.customCoverKey, saved.customCoverPublicUrl);
            return c.json({ asset: updated });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
        finally {
            await fs.promises.unlink(tmpCoverPath).catch(() => { });
        }
    });
    app.get('/api/media/:id/stream', async (c) => {
        const id = c.req.param('id');
        const asset = db.getMediaAsset(id);
        if (!asset)
            return c.json({ error: 'Media asset not found' }, 404);
        const settings = db.getSettingsFull();
        const storageKey = asset.optimizedStorageKey || asset.storageKey;
        const localPath = await storage.ensureLocalFile(storageKey, settings);
        const stat = await fs.promises.stat(localPath);
        const total = stat.size;
        const rangeHeader = c.req.header('range');
        if (rangeHeader) {
            const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
            if (match) {
                const start = Number(match[1]);
                const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
                const chunkSize = end - start + 1;
                const stream = fs.createReadStream(localPath, { start, end });
                return new Response(Readable.toWeb(stream), {
                    status: 206,
                    headers: {
                        'Content-Range': `bytes ${start}-${end}/${total}`,
                        'Accept-Ranges': 'bytes',
                        'Content-Length': String(chunkSize),
                        'Content-Type': asset.mimeType || 'video/mp4',
                    },
                });
            }
        }
        const stream = fs.createReadStream(localPath);
        return new Response(Readable.toWeb(stream), {
            status: 200,
            headers: {
                'Accept-Ranges': 'bytes',
                'Content-Length': String(total),
                'Content-Type': asset.mimeType || 'video/mp4',
            },
        });
    });
    // ---------- Metadata Studio Engine ----------
    app.post('/api/media/:id/analyze', async (c) => {
        const id = c.req.param('id');
        const asset = db.getMediaAsset(id);
        if (!asset)
            return c.json({ error: 'Media asset not found' }, 404);
        let rawBody = {};
        try {
            const text = await c.req.text();
            if (text.trim())
                rawBody = JSON.parse(text);
        }
        catch {
            return c.json({ error: 'Invalid JSON body' }, 400);
        }
        const schema = z.object({
            force: z.boolean().optional(),
            hintLanguage: z.enum(METADATA_LANGUAGES).optional(),
            outputLanguage: z.enum(METADATA_LANGUAGES).optional(),
        });
        const parsed = schema.safeParse(rawBody);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const settings = db.getSettingsFull();
        const res = await ensureMediaVideoAnalysis(asset, settings, {
            force: Boolean(parsed.data.force),
            hintLanguage: parsed.data.hintLanguage,
            outputLanguage: parsed.data.outputLanguage,
        });
        return c.json(res);
    });
    app.post('/api/metadata/generate', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            channelId: z.string().min(1),
            mediaAssetId: z.string().optional(),
            lockLanguage: z.boolean().optional(),
            formats: z.array(z.enum(CONTENT_FORMATS)).min(1),
            brief: z.object({
                topic: z.string().default(''),
                hook: z.string().default(''),
                summary: z.string().default(''),
                visualSummary: z.string().optional(),
                keyPoints: z.array(z.string()).default([]),
                cta: z.string().default(''),
                coreHashtags: z.array(z.string()).default([]),
                language: z.enum(['th', 'en', 'bilingual']).default('th'),
                tone: z
                    .enum([
                    'FRIENDLY',
                    'EDUCATIONAL',
                    'ENTERTAINING',
                    'PROFESSIONAL',
                    'URGENT_HOOK',
                    'STORY',
                ])
                    .default('FRIENDLY'),
                series: z.string().optional(),
                episodeNumber: z.number().int().min(1).max(999).optional(),
                isFinale: z.boolean().optional(),
                storyPromise: z.string().optional(),
                timestampsText: z.string().optional(),
                transcriptText: z.string().optional(),
                coverKicker: z.string().optional(),
                coverHeadline: z.string().optional(),
                coverSubline: z.string().optional(),
                sources: z
                    .array(z.object({ title: z.string(), url: z.string() }))
                    .optional(),
                visualStyle: z.string().optional(),
                isSyntheticMedia: z.boolean().optional(),
                coverTimestampMs: z.number().optional(),
            }),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const asset = parsed.data.mediaAssetId
            ? db.getMediaAsset(parsed.data.mediaAssetId)
            : null;
        const templates = db.listTemplates(parsed.data.channelId);
        const settings = db.getSettingsFull();
        let effectiveBrief = parsed.data.brief;
        let videoAnalysis = asset?.sourceMeta?.videoAnalysis ?? null;
        if (asset &&
            (!effectiveBrief.summary?.trim() ||
                !effectiveBrief.transcriptText?.trim() ||
                isFilenamePlaceholderTopic(effectiveBrief.topic, asset.originalFilename))) {
            const analyzed = await ensureMediaVideoAnalysis(asset, settings, {
                hintLanguage: effectiveBrief.language,
                outputLanguage: parsed.data.lockLanguage
                    ? effectiveBrief.language
                    : undefined,
            });
            if (analyzed.analysis) {
                videoAnalysis = analyzed.analysis;
                effectiveBrief = mergeBriefWithVideoAnalysis(effectiveBrief, analyzed.analysis, asset.originalFilename, { preserveLanguage: Boolean(parsed.data.lockLanguage) });
            }
        }
        else if (asset && videoAnalysis && !effectiveBrief.visualSummary) {
            effectiveBrief = mergeBriefWithVideoAnalysis(effectiveBrief, videoAnalysis, asset.originalFilename, { preserveLanguage: Boolean(parsed.data.lockLanguage) });
        }
        const gen = await generateMetadataWithAI({
            brief: effectiveBrief,
            formats: parsed.data.formats,
            templates,
            probe: asset?.probe,
            settings,
        });
        const issues = [];
        for (const fmt of parsed.data.formats) {
            const meta = gen.metadata[fmt];
            issues.push(...validateFormatMetadata(fmt, meta, asset?.probe));
        }
        return c.json({
            metadata: gen.metadata,
            engineUsed: gen.engineUsed,
            warning: gen.warning,
            issues,
            resolvedBrief: effectiveBrief,
            videoAnalysis,
        });
    });
    app.post('/api/metadata/validate', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            mediaAssetId: z.string().optional(),
            formats: z.array(z.enum(CONTENT_FORMATS)),
            platformMetadata: z.record(z.unknown()),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const asset = parsed.data.mediaAssetId
            ? db.getMediaAsset(parsed.data.mediaAssetId)
            : null;
        const issues = [];
        for (const fmt of parsed.data.formats) {
            issues.push(...validateFormatMetadata(fmt, parsed.data.platformMetadata[fmt], asset?.probe));
        }
        return c.json({ issues });
    });
    // ---------- Content Items & Publishing Jobs ----------
    app.get('/api/contents', (c) => {
        const channelId = c.req.query('channelId');
        const fromDate = c.req.query('fromDate');
        const toDate = c.req.query('toDate');
        return jsonWithEtag(c, {
            contents: db.listContents({
                channelId: channelId || undefined,
                fromDate: fromDate || undefined,
                toDate: toDate || undefined,
            }),
        });
    });
    app.get('/api/contents/:id', (c) => {
        const item = db.getContent(c.req.param('id'));
        if (!item)
            return c.json({ error: 'Content item not found' }, 404);
        return c.json({ content: item });
    });
    app.post('/api/contents', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            channelId: z.string().min(1),
            mediaAssetId: z.string().min(1),
            targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            masterBrief: z.record(z.unknown()),
            platformMetadata: z.record(z.unknown()),
            targets: z
                .array(z.object({
                socialAccountId: z.string().min(1),
                format: z.enum(CONTENT_FORMATS),
                localTime: z.string().regex(/^\d{2}:\d{2}$/),
                targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
                scheduledAtIso: z.string().optional(),
                allowImmediate: z.boolean().optional(),
            }))
                .min(1),
            allowImmediate: z.boolean().optional(),
            dispatchImmediately: z.boolean().optional(),
            draftContentId: z.string().min(1).optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const channel = db.getChannel(parsed.data.channelId);
        if (!channel)
            return c.json({ error: 'Channel not found' }, 404);
        const asset = db.getMediaAsset(parsed.data.mediaAssetId);
        if (!asset)
            return c.json({ error: 'Media asset not found' }, 404);
        if (!scheduler.liveFacebookReelsEnabled && parsed.data.targets.some((target) => target.format === 'FACEBOOK_REELS' && db.getAccount(target.socialAccountId)?.connectionMode === 'LIVE_OFFICIAL'))
            return c.json({ error: 'Use the designated SyncFlow publisher to schedule live Facebook Reels.' }, 409);
        // Block hard errors (e.g. Facebook Reels > 90s or missing YouTube title)
        const hardErrors = [];
        for (const target of parsed.data.targets) {
            const fmtMeta = parsed.data.platformMetadata[target.format];
            const issues = validateFormatMetadata(target.format, fmtMeta, asset.probe);
            hardErrors.push(...issues.filter((i) => i.severity === 'error'));
        }
        if (hardErrors.length > 0) {
            return c.json({
                error: hardErrors.map((e) => e.message).join(' | '),
                issues: hardErrors,
            }, 400);
        }
        const now = new Date();
        const pastTargets = [];
        const jobsToCreate = parsed.data.targets.map((target) => {
            const account = db.getAccount(target.socialAccountId);
            if (!account) {
                throw new Error(`ไม่พบบัญชีโซเชียล ${target.socialAccountId}`);
            }
            const effectiveDate = target.targetDate ?? parsed.data.targetDate;
            const scheduledAt = target.scheduledAtIso ||
                zonedDateTimeToUtcIso(effectiveDate, target.localTime, channel.timezone);
            const allowNow = Boolean(parsed.data.allowImmediate || target.allowImmediate);
            if (new Date(scheduledAt).getTime() <= now.getTime() && !allowNow) {
                pastTargets.push({
                    platform: account.platform,
                    targetDate: effectiveDate,
                    localTime: target.localTime,
                    scheduledAt,
                });
            }
            const strategy = account.connectionMode === 'UNIFIED_API'
                ? 'JIT_PUBLISH'
                : determinePublishStrategy(target.format, scheduledAt, account, now);
            const prewarmAt = strategy === 'JIT_PUBLISH'
                ? computePrewarmIso(scheduledAt, 12)
                : null;
            return {
                socialAccountId: account.id,
                platform: formatToPlatform(target.format),
                format: target.format,
                strategy,
                scheduledAt,
                prewarmAt,
                metadataSnapshot: parsed.data.platformMetadata[target.format] ?? {},
            };
        });
        if (pastTargets.length > 0) {
            const first = pastTargets[0];
            return c.json({
                error: `เวลาตั้งลงคลิปของ ${pastTargets.map((p) => `${p.platform} (${p.targetDate} ${p.localTime})`).join(', ')} ผ่านมาแล้ว กรุณาเลือกเวลาล่วงหน้าหรือยืนยันโพสต์ทันที เพื่อป้องกันการโพสต์ทันทีโดยไม่ตั้งใจ`,
                code: 'PAST_SCHEDULE_TIME',
                pastTargets,
                scheduledAt: first.scheduledAt,
            }, 400);
        }
        let content;
        try {
            content = db.createContentWithJobs({
                draftContentId: parsed.data.draftContentId,
                channelId: channel.id,
                mediaAssetId: asset.id,
                targetDate: parsed.data.targetDate,
                masterBrief: parsed.data.masterBrief,
                platformMetadata: parsed.data.platformMetadata,
                jobs: jobsToCreate,
            });
        }
        catch (error) {
            if (error instanceof FacebookReelDuplicateError) {
                return c.json({ error: error.message, code: 'FACEBOOK_REEL_JOB_EXISTS' }, 409);
            }
            throw error;
        }
        for (const j of content.jobs ?? []) {
            db.addJobLog(j.id, 'INFO', 'JOB_CREATED', `สร้างคิวงาน ${j.format} (${j.strategy}) เวลา ${j.scheduledAt}`);
        }
        if (parsed.data.dispatchImmediately !== false) {
            scheduler.nudge();
        }
        return c.json({ content: db.getContent(content.id) }, 201);
    });
    app.patch('/api/contents/:id/reschedule', async (c) => {
        const id = c.req.param('id');
        const content = db.getContent(id);
        if (!content)
            return c.json({ error: 'Content not found' }, 404);
        const channel = db.getChannel(content.channelId);
        if (!channel)
            return c.json({ error: 'Channel not found' }, 404);
        const body = await c.req.json();
        const schema = z.object({
            targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const rules = db.listScheduleRules(channel.id);
        const accounts = db.listAccounts(channel.id);
        const clipCategory = content.mediaAsset?.clipCategory ?? 'SHORT';
        const resolved = resolveScheduledTimesForDate({
            dateStr: parsed.data.targetDate,
            timezone: channel.timezone,
            rules,
            accounts,
            clipCategory,
        });
        const slotByAccount = new Map(resolved.map((s) => [s.socialAccountId, s]));
        const jobs = db.listJobs({ contentItemId: content.id });
        if (jobs.some((job) => isOfficialFacebookReel(job) &&
            !['PUBLISHED', 'CANCELLED'].includes(job.status) &&
            (!scheduler.liveFacebookReelsEnabled || hasFacebookReelIntent(job) ||
                (job.lockedUntil && Date.parse(job.lockedUntil) >= Date.now())))) {
            return c.json({ error: 'Manage the existing Facebook Reel in the designated publisher before rescheduling this content.' }, 409);
        }
        for (const job of jobs) {
            if (job.status === 'PUBLISHED' || job.status === 'CANCELLED')
                continue;
            const slot = slotByAccount.get(job.socialAccountId);
            const account = db.getAccount(job.socialAccountId);
            if (!slot || !account)
                continue;
            const newScheduledAt = slot.scheduledAtIso;
            const newStrategy = account.connectionMode === 'UNIFIED_API'
                ? 'JIT_PUBLISH'
                : determinePublishStrategy(job.format, newScheduledAt, account);
            const newPrewarm = newStrategy === 'JIT_PUBLISH'
                ? computePrewarmIso(newScheduledAt, 12)
                : null;
            await scheduler.rescheduleJobExternal(job.id, newScheduledAt, newPrewarm, newStrategy);
        }
        db.updateContentFields(content.id, { targetDate: parsed.data.targetDate });
        return c.json({ content: db.getContent(content.id) });
    });
    app.delete('/api/contents/:id', async (c) => {
        const id = c.req.param('id');
        const content = db.getContent(id);
        if (!content)
            return c.json({ error: 'Content not found' }, 404);
        const force = c.req.query('force') === 'true' || c.req.query('force') === '1';
        const jobs = content.jobs ?? [];
        for (const job of jobs) {
            if (!isOfficialFacebookReel(job))
                continue;
            let latest = db.getJob(job.id) ?? job;
            if (!force && latest.lockedUntil && Date.parse(latest.lockedUntil) >= Date.now()) {
                const deadline = Date.now() + 6000;
                while (Date.now() < deadline &&
                    latest.lockedUntil &&
                    Date.parse(latest.lockedUntil) >= Date.now()) {
                    await new Promise((resolve) => setTimeout(resolve, 350));
                    latest = db.getJob(job.id) ?? latest;
                }
            }
            if (!force && latest.lockedUntil && Date.parse(latest.lockedUntil) >= Date.now()) {
                return c.json({
                    error: 'ระบบกำลังอัปโหลดหรือสื่อสารกับ Facebook อยู่ กรุณารอสักครู่แล้วกดลบอีกครั้ง',
                    code: 'FACEBOOK_REEL_LOCKED',
                    canForceDelete: true,
                }, 409);
            }
            if (!force &&
                hasFacebookReelIntent(latest) &&
                !['PUBLISHED', 'FAILED', 'NATIVE_SCHEDULED', 'CANCELLED'].includes(latest.status)) {
                const outcome = await scheduler.deleteUnpublishedFacebookReelOnMeta(latest.id);
                if (outcome === 'DELETED') {
                    db.updateJob(latest.id, {
                        status: 'CANCELLED',
                        lockedUntil: null,
                        nextRetryAt: null,
                    });
                    continue;
                }
                if (outcome === 'PUBLISHED') {
                    return c.json({
                        error: 'คลิปนี้ถูกเผยแพร่บน Facebook แล้ว หากต้องการลบเฉพาะประวัติใน SyncFlow กรุณากดยืนยันลบเฉพาะในระบบ',
                        code: 'FACEBOOK_REEL_PUBLISHED',
                        canForceDelete: true,
                    }, 409);
                }
                return c.json({
                    error: 'ไม่สามารถยืนยันหรือลบคลิปบน Facebook ได้ในขณะนี้ กรุณาตรวจสอบบน Facebook หรือกดลบเฉพาะรายการใน SyncFlow',
                    code: 'FACEBOOK_REEL_DELETE_UNCONFIRMED',
                    canForceDelete: true,
                }, 409);
            }
        }
        for (const job of jobs) {
            const latest = db.getJob(job.id) ?? job;
            if (latest.status !== 'NATIVE_SCHEDULED')
                continue;
            try {
                await scheduler.cancelJob(latest.id);
            }
            catch (err) {
                if (!force && isOfficialFacebookReel(latest)) {
                    return c.json({
                        error: err instanceof Error ? err.message : 'Meta could not confirm cancellation',
                        code: 'FACEBOOK_REEL_DELETE_UNCONFIRMED',
                        canForceDelete: true,
                    }, 409);
                }
            }
        }
        db.deleteContent(id);
        return c.json({ ok: true });
    });
    // ---------- Jobs & Scheduler Controls ----------
    app.get('/api/jobs', (c) => {
        const channelId = c.req.query('channelId');
        const status = c.req.query('status');
        return jsonWithEtag(c, {
            jobs: db.listJobs({
                channelId: channelId || undefined,
                status: status || undefined,
            }),
        });
    });
    app.post('/api/jobs/clear-history', async (c) => {
        let rawBody = {};
        try {
            const text = await c.req.text();
            if (text.trim())
                rawBody = JSON.parse(text);
        }
        catch {
            return c.json({ error: 'Invalid JSON body' }, 400);
        }
        const schema = z.object({
            channelId: z.string().min(1).optional(),
            statuses: z
                .array(z.enum(['PUBLISHED', 'FAILED', 'CANCELLED']))
                .min(1)
                .optional(),
        });
        const parsed = schema.safeParse(rawBody);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const result = db.clearJobHistory({
            channelId: parsed.data.channelId,
            statuses: parsed.data.statuses,
        });
        return c.json({ ok: true, ...result });
    });
    app.get('/api/jobs/:id/logs', (c) => {
        const id = c.req.param('id');
        return c.json({ logs: db.listJobLogs(id) });
    });
    app.post('/api/jobs/:id/run-now', async (c) => {
        const id = c.req.param('id');
        try {
            const job = await scheduler.runJobNow(id);
            return c.json({ job, logs: db.listJobLogs(id) });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.get('/api/jobs/:id/facebook-diagnostics', async (c) => {
        const job = db.getJob(c.req.param('id'));
        if (!job || !isOfficialFacebookReel(job))
            return c.json({ error: 'Facebook Reel job not found' }, 404);
        const receipt = job.facebookReel;
        const account = db.getAccountWithSecrets(job.socialAccountId);
        const token = account?.account.connectionMode === 'LIVE_OFFICIAL' &&
            account.account.externalAccountId === receipt?.pageId ? account.accessToken : null;
        const report = await diagnoseFacebookReel({
            pageId: receipt?.pageId ?? '', videoId: receipt?.videoId ?? '', token,
        });
        c.header('Cache-Control', 'no-store');
        return c.json(report);
    });
    app.post('/api/jobs/:id/verify-facebook', async (c) => {
        try {
            const job = await scheduler.verifyFacebookReel(c.req.param('id'));
            return c.json({ job, logs: db.listJobLogs(job.id) });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : 'Unable to verify Facebook Reel' }, 409);
        }
    });
    app.post('/api/jobs/:id/retry', (c) => {
        const id = c.req.param('id');
        const job = db.getJob(id);
        if (!job)
            return c.json({ error: 'Job not found' }, 404);
        if (isOfficialFacebookReel(job) &&
            (!scheduler.liveFacebookReelsEnabled || hasFacebookReelIntent(job) || (job.lockedUntil && Date.parse(job.lockedUntil) >= Date.now()))) {
            return c.json({ error: 'This Facebook job may already have a Reel. Check its status instead of requeueing.' }, 409);
        }
        const updated = db.updateJob(id, {
            status: 'QUEUED',
            retryCount: 0,
            nextRetryAt: null,
            lastError: null,
            lockedUntil: null,
        });
        db.addJobLog(id, 'INFO', 'MANUAL_RETRY', 'สั่ง Retry งานจากหน้าจอผู้ใช้งาน');
        scheduler.nudge();
        return c.json({ job: updated });
    });
    app.post('/api/jobs/:id/cancel', async (c) => {
        const id = c.req.param('id');
        try {
            const job = await scheduler.cancelJob(id);
            return c.json({ job });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/scheduler/tick', async (c) => {
        const result = await scheduler.tick(new Date());
        return c.json(result);
    });
    // ---------- SyncCut Studio Integration (Local + Cloud Library) ----------
    function buildCloudSyncCutEpisodes() {
        const assets = db.listMediaAssets();
        const seen = new Set();
        const out = [];
        for (const a of assets) {
            const epId = a.sourceMeta?.episodeId || a.id;
            if (seen.has(epId))
                continue;
            seen.add(epId);
            const brief = a.sourceMeta?.brief;
            const cleanName = a.originalFilename
                .replace(/\.[^.]+$/, '')
                .replace(/[_-]+/g, ' ')
                .trim();
            out.push({
                episodeId: epId,
                exportId: a.sourceMeta?.exportId || a.id,
                version: a.sourceMeta?.version ?? null,
                rawTitle: brief?.topic || cleanName,
                cleanTitle: brief?.topic || brief?.coverHeadline || cleanName,
                coverKicker: brief?.coverKicker || '',
                coverHeadline: brief?.coverHeadline || brief?.topic || cleanName,
                coverSubline: brief?.coverSubline || '',
                narrationPreview: brief?.summary ||
                    brief?.transcriptText?.slice(0, 220) ||
                    brief?.hook ||
                    '',
                aspectRatio: a.orientation === 'VERTICAL'
                    ? '9:16'
                    : a.orientation === 'HORIZONTAL'
                        ? '16:9'
                        : '1:1',
                durationSec: a.probe.durationSec,
                width: a.probe.width,
                height: a.probe.height,
                shotCount: a.sourceMeta?.shotCount ?? (brief?.keyPoints?.length || 1),
                hasVideo: true,
                hasCover: Boolean(a.customCoverKey ||
                    a.customCoverPublicUrl ||
                    a.thumbnailPaths.length > 0),
                coverTimeSec: a.sourceMeta?.coverTimeSec ?? 0,
                updatedAt: a.createdAt,
            });
        }
        return out;
    }
    function findMediaAssetForSyncCutEpisode(episodeId, exportId) {
        const assets = db.listMediaAssets();
        return (assets.find((a) => (exportId && (a.sourceMeta?.exportId === exportId || a.id === exportId)) ||
            a.sourceMeta?.episodeId === episodeId ||
            a.id === episodeId) ?? null);
    }
    const archiveFile = path.join(storage.dataDir, 'archived-synccut-episodes.json');
    async function readArchivedSyncCutEpisodeIds() {
        const archiveJson = await fs.promises
            .readFile(archiveFile, 'utf8')
            .catch((error) => {
            if (error.code === 'ENOENT')
                return '[]';
            throw error;
        });
        const archive = JSON.parse(archiveJson);
        return new Set(Array.isArray(archive)
            ? archive.filter((id) => typeof id === 'string')
            : []);
    }
    async function archiveSyncCutEpisodeId(episodeId) {
        const archivedIds = await readArchivedSyncCutEpisodeIds();
        if (archivedIds.has(episodeId))
            return;
        archivedIds.add(episodeId);
        await fs.promises.mkdir(storage.dataDir, { recursive: true });
        await fs.promises.writeFile(archiveFile, JSON.stringify(Array.from(archivedIds), null, 2), 'utf8');
    }
    app.get('/api/integrations/synccut/episodes', async (c) => {
        const settings = db.getSettingsFull();
        try {
            const localData = listSyncCutEpisodes(settings.synccutDataDir);
            const cloudEpisodes = buildCloudSyncCutEpisodes();
            const mergedMap = new Map();
            for (const ep of localData.episodes) {
                mergedMap.set(ep.episodeId, ep);
            }
            for (const ep of cloudEpisodes) {
                if (!mergedMap.has(ep.episodeId)) {
                    mergedMap.set(ep.episodeId, ep);
                }
            }
            // Exclude archived cards from the import library while keeping the media
            // available to existing drafts, completed posts and publish history.
            const archivedEpisodeIds = await readArchivedSyncCutEpisodeIds();
            const episodes = Array.from(mergedMap.values())
                .filter((episode) => !archivedEpisodeIds.has(episode.episodeId));
            const connected = localData.connected || mergedMap.size > 0;
            return c.json({
                connected,
                dataDir: localData.connected
                    ? localData.dataDir
                    : 'Cloudflare R2 + SyncCut Cloud Library',
                episodes,
            });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
    });
    app.delete('/api/integrations/synccut/episodes/:episodeId', async (c) => {
        const episodeId = c.req.param('episodeId');
        const exportId = c.req.query('exportId');
        const settings = db.getSettingsFull();
        try {
            const allAssets = db.listMediaAssets();
            let matchingAssets = allAssets.filter((a) => a.id === episodeId || a.sourceMeta?.episodeId === episodeId);
            if (matchingAssets.length === 0 && exportId) {
                matchingAssets = allAssets.filter((a) => a.id === exportId || a.sourceMeta?.exportId === exportId);
            }
            const localData = listSyncCutEpisodes(settings.synccutDataDir);
            const existsInLocalSyncCut = localData.episodes.some((ep) => ep.episodeId === episodeId);
            const archivedSet = await readArchivedSyncCutEpisodeIds();
            if (matchingAssets.length === 0 && !existsInLocalSyncCut) {
                if (archivedSet.has(episodeId)) {
                    return c.json({
                        ok: true,
                        mode: 'archived',
                        deletedAssets: 0,
                        archived: true,
                    });
                }
                return c.json({ error: 'ไม่พบคลิปนี้ในคลัง' }, 404);
            }
            let deletedAssets = 0;
            let keptReferenced = 0;
            for (const asset of matchingAssets) {
                if (db.countContentsByMediaAsset(asset.id) === 0) {
                    await storage.deleteMediaAssetFiles(asset, settings);
                    db.deleteMediaAsset(asset.id);
                    deletedAssets++;
                }
                else {
                    keptReferenced++;
                }
            }
            let archived = false;
            if (keptReferenced > 0 || existsInLocalSyncCut) {
                await archiveSyncCutEpisodeId(episodeId);
                archived = true;
            }
            return c.json({
                ok: true,
                mode: archived ? 'archived' : 'deleted',
                deletedAssets,
                archived,
            });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
    });
    app.get('/api/integrations/synccut/episodes/:episodeId/cover', async (c) => {
        const episodeId = c.req.param('episodeId');
        const exportId = c.req.query('exportId');
        const settings = db.getSettingsFull();
        const coverPath = getSyncCutCoverPath(settings.synccutDataDir, episodeId, exportId || undefined);
        if (coverPath && fs.existsSync(coverPath)) {
            const buf = await fs.promises.readFile(coverPath);
            const ext = path.extname(coverPath).toLowerCase();
            return new Response(buf, {
                status: 200,
                headers: {
                    'Content-Type': ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png',
                    'Cache-Control': 'public, max-age=300',
                },
            });
        }
        const asset = findMediaAssetForSyncCutEpisode(episodeId, exportId || undefined);
        if (asset) {
            const ensuredCover = await storage.ensureCustomCover(asset.id, settings);
            if (ensuredCover && fs.existsSync(ensuredCover)) {
                const buf = await fs.promises.readFile(ensuredCover);
                return new Response(buf, {
                    status: 200,
                    headers: {
                        'Content-Type': 'image/jpeg',
                        'Cache-Control': 'public, max-age=300',
                    },
                });
            }
            if (asset.thumbnailPaths.length > 0) {
                const thumbPath = path.join(storage.resolveThumbnailDir(asset.id), asset.thumbnailPaths[0]);
                if (fs.existsSync(thumbPath)) {
                    const buf = await fs.promises.readFile(thumbPath);
                    return new Response(buf, {
                        status: 200,
                        headers: {
                            'Content-Type': 'image/jpeg',
                            'Cache-Control': 'public, max-age=300',
                        },
                    });
                }
            }
            if (asset.customCoverPublicUrl) {
                return c.redirect(asset.customCoverPublicUrl, 302);
            }
        }
        return c.json({ error: 'SyncCut cover not found' }, 404);
    });
    app.post('/api/integrations/synccut/import-episode', async (c) => {
        const body = await c.req.json();
        const schema = z.object({
            channelId: z.string().min(1),
            episodeId: z.string().min(1),
            exportId: z.string().optional(),
            language: z.enum(METADATA_LANGUAGES).optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const settings = db.getSettingsFull();
        try {
            const hasLocalStudioDb = Boolean(settings.synccutDataDir &&
                fs.existsSync(path.join(settings.synccutDataDir, 'studio.sqlite')));
            if (hasLocalStudioDb) {
                const result = await importSyncCutEpisode({
                    db,
                    storage,
                    dataDir: settings.synccutDataDir,
                    channelId: parsed.data.channelId,
                    episodeId: parsed.data.episodeId,
                    exportId: parsed.data.exportId,
                    language: parsed.data.language,
                });
                return c.json(result, 201);
            }
            const asset = findMediaAssetForSyncCutEpisode(parsed.data.episodeId, parsed.data.exportId);
            if (!asset) {
                throw new Error('ไม่พบคลิปนี้ในคลัง SyncCut Cloud');
            }
            await storage.ensureCustomCover(asset.id, settings).catch(() => null);
            const detection = detectRecommendedFormats(asset.probe);
            const cleanTitle = asset.originalFilename
                .replace(/\.[^.]+$/, '')
                .replace(/[_-]+/g, ' ')
                .trim();
            const channelDefaultLang = db.getChannel(parsed.data.channelId)?.defaultLanguage ?? 'th';
            const baseBrief = asset.sourceMeta?.brief ?? {
                topic: cleanTitle || 'คลิปจาก SyncCut Studio',
                hook: cleanTitle || 'คลิปจาก SyncCut Studio',
                summary: cleanTitle || 'คลิปจาก SyncCut Studio',
                keyPoints: [],
                cta: '',
                coreHashtags: [],
                language: channelDefaultLang,
                tone: 'FRIENDLY',
                visualStyle: asset.sourceMeta?.visualStyle,
                isSyntheticMedia: requiresRealisticAiDisclosure(asset.sourceMeta?.visualStyle, Boolean(asset.sourceMeta?.syntheticMedia ?? true)),
                coverTimestampMs: Math.round((asset.sourceMeta?.coverTimeSec ?? 0) * 1000),
            };
            const brief = parsed.data.language
                ? { ...baseBrief, language: parsed.data.language }
                : baseBrief;
            const templates = db.listTemplates(parsed.data.channelId);
            const gen = await generateMetadataWithAI({
                brief,
                formats: detection.recommendedFormats,
                templates,
                probe: asset.probe,
                settings,
            });
            const warningsByFormat = {};
            for (const fmt of CONTENT_FORMATS) {
                warningsByFormat[fmt] = validateVideoCompatibility(fmt, asset.probe);
            }
            const issues = [];
            for (const fmt of detection.recommendedFormats) {
                issues.push(...validateFormatMetadata(fmt, gen.metadata[fmt], asset.probe));
            }
            return c.json({
                asset,
                brief,
                metadata: gen.metadata,
                engineUsed: gen.engineUsed,
                warning: gen.warning,
                detection,
                warningsByFormat,
                issues,
            }, 201);
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
    });
    app.post('/api/integrations/synccut/import', async (c) => {
        const headersObj = Object.fromEntries(c.req.raw.headers.entries());
        const contentType = headersObj['content-type'] || '';
        if (!contentType.includes('multipart/form-data')) {
            return c.json({ error: 'Content-Type must be multipart/form-data' }, 400);
        }
        const incomingStream = c.env?.incoming ??
            (c.req.raw.body
                ? Readable.fromWeb(c.req.raw.body)
                : null);
        if (!incomingStream) {
            return c.json({ error: 'Missing request body stream' }, 400);
        }
        const assetId = `med_${randomUUID().slice(0, 8)}`;
        const tmpCoverPath = path.join(os.tmpdir(), `syncflow_push_cover_${assetId}`);
        const settings = db.getSettingsFull();
        try {
            const parsedUpload = await new Promise((resolve, reject) => {
                const bb = Busboy({
                    headers: headersObj,
                    defParamCharset: 'utf8',
                    limits: { fileSize: 4 * 1024 * 1024 * 1024 },
                });
                let channelId = '';
                let createDraft = true;
                let targetDate = new Date().toISOString().slice(0, 10);
                let language;
                let manifestRaw = '';
                let subtitlesSrt = '';
                let subtitlesVtt = '';
                let videoPromise = null;
                let coverPromise = null;
                const textFilePromises = [];
                let origName = 'synccut_video.mp4';
                let mimeType = 'video/mp4';
                bb.on('field', (name, val) => {
                    if (name === 'channelId')
                        channelId = val;
                    else if (name === 'createDraft')
                        createDraft = val !== 'false';
                    else if (name === 'targetDate' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                        targetDate = val;
                    }
                    else if (name === 'language' &&
                        METADATA_LANGUAGES.includes(val)) {
                        language = val;
                    }
                    else if (name === 'manifest') {
                        manifestRaw = val;
                    }
                    else if (name === 'subtitlesSrt') {
                        subtitlesSrt = val;
                    }
                    else if (name === 'subtitlesVtt') {
                        subtitlesVtt = val;
                    }
                });
                bb.on('file', (fieldname, fileStream, info) => {
                    if (fieldname === 'cover') {
                        coverPromise = pipeline(fileStream, fs.createWriteStream(tmpCoverPath));
                    }
                    else if (fieldname === 'subtitlesSrt' || fieldname === 'subtitlesVtt') {
                        textFilePromises.push(new Promise((resTxt, rejTxt) => {
                            const chunks = [];
                            let total = 0;
                            fileStream.on('data', (c) => {
                                total += c.length;
                                if (total <= 1024 * 1024)
                                    chunks.push(c);
                            });
                            fileStream.on('end', () => {
                                const text = Buffer.concat(chunks).toString('utf8');
                                if (fieldname === 'subtitlesSrt')
                                    subtitlesSrt = text;
                                else
                                    subtitlesVtt = text;
                                resTxt();
                            });
                            fileStream.on('error', rejTxt);
                        }));
                    }
                    else {
                        origName = info.filename || 'synccut_video.mp4';
                        mimeType = info.mimeType || 'video/mp4';
                        videoPromise = storage.saveUploadStream({
                            assetId,
                            originalFilename: origName,
                            mimeType,
                            stream: fileStream,
                            settings,
                            skipR2: true,
                        });
                    }
                });
                bb.on('error', reject);
                bb.on('finish', async () => {
                    try {
                        if (!videoPromise) {
                            reject(new Error('ไม่พบไฟล์ video ในคำขอ'));
                            return;
                        }
                        const [videoSaved] = await Promise.all([
                            videoPromise,
                            coverPromise ?? Promise.resolve(),
                            ...textFilePromises,
                        ]);
                        if (!channelId) {
                            channelId = db.listChannels()[0]?.id || '';
                        }
                        resolve({
                            channelId,
                            createDraft,
                            targetDate,
                            language,
                            manifestRaw,
                            subtitlesSrt,
                            subtitlesVtt,
                            hasCover: Boolean(coverPromise),
                            videoSaved,
                            originalFilename: origName,
                            mimeType,
                        });
                    }
                    catch (err) {
                        reject(err);
                    }
                });
                incomingStream.pipe(bb);
            });
            const thumbDir = storage.resolveThumbnailDir(assetId);
            const [syncRes, mediaMeta, coverRes] = await Promise.all([
                storage.syncLocalFileToStorage({
                    localPath: parsedUpload.videoSaved.localPath,
                    storageKey: parsedUpload.videoSaved.storageKey,
                    mimeType: parsedUpload.mimeType,
                    settings,
                }),
                (async () => {
                    const probe = await probeVideo(parsedUpload.videoSaved.localPath);
                    const detection = detectRecommendedFormats(probe);
                    const thumbFiles = await extractThumbnails(parsedUpload.videoSaved.localPath, thumbDir, probe.durationSec);
                    return { probe, detection, thumbFiles };
                })(),
                parsedUpload.hasCover && fs.existsSync(tmpCoverPath)
                    ? storage.saveCustomCoverFromPath({
                        assetId,
                        sourceFilePath: tmpCoverPath,
                        settings,
                    })
                    : Promise.resolve(null),
            ]);
            const { probe, detection, thumbFiles } = mediaMeta;
            const customCoverKey = coverRes?.customCoverKey ?? null;
            const customCoverPublicUrl = coverRes?.customCoverPublicUrl ?? null;
            const manifest = parsedUpload.manifestRaw
                ? JSON.parse(parsedUpload.manifestRaw)
                : {};
            const chaptersText = (manifest.content?.chapters ?? [])
                .map((ch) => {
                const m = Math.floor(Math.max(0, ch.timeSec) / 60);
                const s = Math.floor(Math.max(0, ch.timeSec) % 60);
                return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} ${ch.title}`;
            })
                .join('\n');
            const realisticSynthetic = typeof manifest.requiresRealisticAiDisclosure === 'boolean'
                ? manifest.requiresRealisticAiDisclosure
                : requiresRealisticAiDisclosure(manifest.visualStyle, true);
            const explicitLanguage = parsedUpload.language || manifest.language;
            const channelDefaultLanguage = db.getChannel(parsedUpload.channelId)?.defaultLanguage ?? 'th';
            let brief = {
                topic: manifest.content?.topic ||
                    manifest.projectTitle ||
                    parsedUpload.originalFilename.replace(/\.[^.]+$/, ''),
                hook: manifest.content?.hook ||
                    manifest.content?.topic ||
                    manifest.projectTitle ||
                    '',
                summary: manifest.content?.summary || manifest.projectTitle || '',
                keyPoints: manifest.content?.keyPoints ?? [],
                cta: manifest.content?.cta ?? '',
                coreHashtags: (manifest.content?.keywords ?? []).map((k) => k.startsWith('#') ? k : `#${k}`),
                language: explicitLanguage ?? channelDefaultLanguage,
                tone: manifest.tone ?? 'FRIENDLY',
                series: manifest.series?.trim() || undefined,
                episodeNumber: Number.isInteger(manifest.episodeNumber) && (manifest.episodeNumber ?? 0) >= 1
                    ? manifest.episodeNumber
                    : manifest.series?.trim()
                        ? 1
                        : undefined,
                isFinale: manifest.isFinale === true ? true : undefined,
                storyPromise: manifest.storyPromise?.trim() || undefined,
                timestampsText: chaptersText || undefined,
                transcriptText: manifest.content?.transcriptText || undefined,
                coverKicker: manifest.cover?.kicker,
                coverHeadline: manifest.cover?.headline,
                coverSubline: manifest.cover?.subline,
                sources: manifest.content?.sources,
                visualStyle: manifest.visualStyle || undefined,
                isSyntheticMedia: realisticSynthetic,
                coverTimestampMs: manifest.cover?.timestampMs ?? 0,
            };
            let videoAnalysis = null;
            if (!manifest.content?.summary &&
                !manifest.content?.transcriptText &&
                settings.aiProvider !== 'NONE' &&
                settings.aiApiKey) {
                const localCoverPath = customCoverKey
                    ? storage.resolveCustomCoverPath(assetId)
                    : null;
                videoAnalysis = await analyzeVideoContentWithAI({
                    filePath: parsedUpload.videoSaved.localPath,
                    probe,
                    coverPath: localCoverPath,
                    originalFilename: parsedUpload.originalFilename,
                    hintLanguage: brief.language,
                    outputLanguage: explicitLanguage,
                    settings,
                });
                if (videoAnalysis) {
                    brief = mergeBriefWithVideoAnalysis(brief, videoAnalysis, parsedUpload.originalFilename, { preserveLanguage: Boolean(explicitLanguage) });
                }
            }
            const asset = db.createMediaAsset({
                id: assetId,
                channelId: parsedUpload.channelId,
                originalFilename: parsedUpload.originalFilename,
                storageProvider: syncRes.storageProvider,
                storageKey: parsedUpload.videoSaved.storageKey,
                publicUrl: syncRes.publicUrl,
                thumbnailPaths: thumbFiles,
                customCoverKey,
                customCoverPublicUrl,
                sourceMeta: {
                    sourceApp: 'SyncCut Studio',
                    episodeId: manifest.episodeId || assetId,
                    exportId: manifest.exportId || assetId,
                    version: manifest.version,
                    shotCount: manifest.shotCount,
                    visualStyle: manifest.visualStyle || undefined,
                    syntheticMedia: realisticSynthetic,
                    coverTimeSec: (manifest.cover?.timestampMs ?? 0) / 1000,
                    brief,
                    ...(videoAnalysis ? { videoAnalysis } : {}),
                    ...(parsedUpload.subtitlesSrt ? { subtitlesSrt: parsedUpload.subtitlesSrt } : {}),
                    ...(parsedUpload.subtitlesVtt ? { subtitlesVtt: parsedUpload.subtitlesVtt } : {}),
                },
                mimeType: parsedUpload.mimeType,
                fileSizeBytes: syncRes.sizeBytes,
                probe,
                orientation: detection.orientation,
                clipCategory: detection.clipCategory,
                status: 'READY',
            });
            const templates = db.listTemplates(parsedUpload.channelId);
            const gen = await generateMetadataWithAI({
                brief,
                formats: detection.recommendedFormats,
                templates,
                probe,
                settings,
            });
            const warningsByFormat = {};
            for (const fmt of CONTENT_FORMATS) {
                warningsByFormat[fmt] = validateVideoCompatibility(fmt, probe);
            }
            const issues = [];
            for (const fmt of detection.recommendedFormats) {
                issues.push(...validateFormatMetadata(fmt, gen.metadata[fmt], probe));
            }
            let draftContentId;
            let openUrl;
            if (parsedUpload.createDraft) {
                const draft = db.createContentWithJobs({
                    channelId: parsedUpload.channelId,
                    mediaAssetId: asset.id,
                    targetDate: manifest.schedulingHint?.targetDate || parsedUpload.targetDate,
                    masterBrief: brief,
                    platformMetadata: gen.metadata,
                    jobs: [],
                });
                draftContentId = draft.id;
                const webBase = (process.env.WEB_BASE_URL?.trim() ||
                    getPublicBaseUrl(c)).replace(/\/+$/, '');
                openUrl = `${webBase}/?draftId=${encodeURIComponent(draft.id)}`;
            }
            return c.json({
                asset,
                brief,
                metadata: gen.metadata,
                engineUsed: gen.engineUsed,
                warning: gen.warning,
                detection,
                warningsByFormat,
                issues,
                draftContentId,
                openUrl,
            }, 201);
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
        finally {
            await fs.promises.unlink(tmpCoverPath).catch(() => { });
        }
    });
    // ---------- App Settings ----------
    app.get('/api/settings', (c) => {
        return c.json({ settings: db.getSettingsPublic() });
    });
    app.put('/api/settings', async (c) => {
        const body = await c.req.json();
        const allowed = {};
        const keys = [
            'aiProvider',
            'aiModel',
            'aiBaseUrl',
            'aiApiKey',
            'r2AccountId',
            'r2AccessKeyId',
            'r2SecretAccessKey',
            'r2BucketName',
            'r2PublicBaseUrl',
            'unifiedApiBaseUrl',
            'unifiedApiKey',
            'notificationWebhookUrl',
            'maxChannels',
            'synccutDataDir',
            'googleClientId',
            'googleClientSecret',
            'metaAppId',
            'metaAppSecret',
            'tiktokClientKey',
            'tiktokClientSecret',
        ];
        for (const k of keys) {
            if (body[k] !== undefined && body[k] !== '********') {
                allowed[k] = body[k];
            }
        }
        const updated = db.updateSettings(allowed);
        return c.json({ settings: updated });
    });
    // ---------- Cloud DB Import & Export Endpoints ----------
    app.get('/api/admin/export-db', async (c) => {
        const tmpSnapPath = path.join(os.tmpdir(), `syncflow_export_${randomUUID()}.sqlite`);
        try {
            const escaped = tmpSnapPath.replace(/'/g, "''");
            db.sqlite.exec(`VACUUM INTO '${escaped}';`);
            const stat = await fs.promises.stat(tmpSnapPath);
            const dateStr = new Date().toISOString().slice(0, 10);
            const fileStream = fs.createReadStream(tmpSnapPath);
            const cleanup = () => {
                fs.promises.unlink(tmpSnapPath).catch(() => { });
            };
            fileStream.once('close', cleanup);
            fileStream.once('error', cleanup);
            return new Response(Readable.toWeb(fileStream), {
                status: 200,
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'Content-Length': String(stat.size),
                    'Content-Disposition': `attachment; filename="syncflow-backup-${dateStr}.sqlite"`,
                },
            });
        }
        catch (err) {
            await fs.promises.unlink(tmpSnapPath).catch(() => { });
            throw err;
        }
    });
    app.post('/api/admin/import-db', async (c) => {
        const passcode = process.env.STUDIO_PASSCODE?.trim();
        const encKey = process.env.ENCRYPTION_KEY?.trim();
        const adminHeader = c.req.header('x-admin-key')?.trim();
        const hasAdminKey = Boolean(encKey && adminHeader && safePasscodeEquals(adminHeader, encKey));
        if (!passcode && !hasAdminKey) {
            return c.json({ error: 'Admin endpoint requires STUDIO_PASSCODE or x-admin-key' }, 403);
        }
        const body = await c.req.json();
        const schema = z.object({
            sqliteBase64: z.string().min(16),
            thumbnails: z.record(z.string()).optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: parsed.error.flatten() }, 400);
        }
        const tmpDbPath = path.join(os.tmpdir(), `syncflow_import_${randomUUID()}.sqlite`);
        try {
            await fs.promises.writeFile(tmpDbPath, Buffer.from(parsed.data.sqliteBase64, 'base64'));
            const imported = db.importDatabaseFile(tmpDbPath);
            if (parsed.data.thumbnails) {
                for (const [relKey, b64] of Object.entries(parsed.data.thumbnails)) {
                    const cleanRel = relKey.replace(/\\/g, '/').replace(/^\/+/, '');
                    if (!cleanRel || cleanRel.includes('..'))
                        continue;
                    const destPath = path.resolve(storage.thumbnailsDir, cleanRel);
                    if (!destPath.startsWith(path.resolve(storage.thumbnailsDir) + path.sep)) {
                        continue;
                    }
                    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
                    await fs.promises.writeFile(destPath, Buffer.from(b64, 'base64'));
                }
            }
            return c.json({ ok: true, imported });
        }
        catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
        finally {
            await fs.promises.unlink(tmpDbPath).catch(() => { });
        }
    });
    // ---------- One-click Cloud Update (restart → re-pull latest release) ----------
    app.post('/api/admin/restart', (c) => {
        const passcode = process.env.STUDIO_PASSCODE?.trim();
        const encKey = process.env.ENCRYPTION_KEY?.trim();
        const adminHeader = c.req.header('x-admin-key')?.trim();
        const hasAdminKey = Boolean(encKey && adminHeader && safePasscodeEquals(adminHeader, encKey));
        if (!passcode && !hasAdminKey) {
            return c.json({ error: 'Admin endpoint requires STUDIO_PASSCODE or x-admin-key' }, 403);
        }
        if (!params.onRestartRequested) {
            return c.json({ error: 'Restart is not supported in this runtime' }, 501);
        }
        const trigger = params.onRestartRequested;
        setTimeout(trigger, 400);
        return c.json({ ok: true, message: 'Restarting to apply the latest release…' });
    });
    // ---------- Production Web SPA Static Fallback ----------
    if (params.webDistDir && fs.existsSync(params.webDistDir)) {
        const distDir = path.resolve(params.webDistDir);
        const indexTarget = path.join(distDir, 'index.html');
        const staticCache = new Map();
        app.get('*', async (c) => {
            if (c.req.path.startsWith('/api/')) {
                return c.json({ error: 'Not found' }, 404);
            }
            const rel = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
            const candidate = path.resolve(distDir, rel);
            const isSafe = candidate === distDir || candidate.startsWith(distDir + path.sep);
            const isExactFile = isSafe && fs.existsSync(candidate) && fs.statSync(candidate).isFile();
            const target = isExactFile ? candidate : indexTarget;
            let cached = staticCache.get(target);
            if (!cached) {
                if (!fs.existsSync(target)) {
                    return c.text('Not found', 404);
                }
                const ext = path.extname(target).toLowerCase();
                const buf = await fs.promises.readFile(target);
                const relFromDist = path.relative(distDir, target).replace(/\\/g, '/');
                const immutable = isExactFile && relFromDist.startsWith('assets/');
                cached = {
                    buf,
                    mime: MIME_BY_EXT[ext] || 'application/octet-stream',
                    immutable,
                };
                staticCache.set(target, cached);
            }
            return new Response(new Uint8Array(cached.buf), {
                status: 200,
                headers: {
                    'Content-Type': cached.mime,
                    'Cache-Control': cached.immutable
                        ? 'public, max-age=31536000, immutable'
                        : 'no-cache, must-revalidate',
                },
            });
        });
    }
    return app;
}
//# sourceMappingURL=app.js.map