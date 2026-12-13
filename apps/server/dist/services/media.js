import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
const FFMPEG_CACHE_TTL_MS = 10 * 60_000;
let ffmpegCache = null;
let ffmpegInFlight = null;
export async function checkFfmpegAvailability(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && ffmpegCache && ffmpegCache.expiresAt > now) {
        return ffmpegCache.value;
    }
    if (!forceRefresh && ffmpegInFlight) {
        return ffmpegInFlight;
    }
    ffmpegInFlight = (async () => {
        const [ffmpegVer, ffprobeVer] = await Promise.all([
            execFileAsync('ffmpeg', ['-version'], { timeout: 5000 })
                .then(({ stdout }) => stdout.split(/\r?\n/)[0]?.trim() || 'available')
                .catch(() => null),
            execFileAsync('ffprobe', ['-version'], { timeout: 5000 })
                .then(({ stdout }) => stdout.split(/\r?\n/)[0]?.trim() || 'available')
                .catch(() => null),
        ]);
        const value = { ffmpeg: ffmpegVer, ffprobe: ffprobeVer };
        ffmpegCache = {
            expiresAt: Date.now() + FFMPEG_CACHE_TTL_MS,
            value,
        };
        return value;
    })().finally(() => {
        ffmpegInFlight = null;
    });
    return ffmpegInFlight;
}
/**
 * Reads top-level ISO BMFF (MP4/MOV) boxes to verify whether `moov` appears before `mdat`
 * (required for reliable faststart streaming on Instagram/Facebook).
 */
export async function detectFaststartMoov(filePath) {
    let handle = null;
    try {
        const stat = await fs.promises.stat(filePath);
        handle = await fs.promises.open(filePath, 'r');
        const header = Buffer.alloc(16);
        let offset = 0;
        let firstBoxChecked = false;
        let seenMoov = false;
        let seenMdat = false;
        for (let iter = 0; iter < 64 && offset + 8 <= stat.size; iter++) {
            const { bytesRead } = await handle.read(header, 0, 16, offset);
            if (bytesRead < 8)
                break;
            const size32 = header.readUInt32BE(0);
            const boxType = header.toString('ascii', 4, 8);
            if (!firstBoxChecked) {
                firstBoxChecked = true;
                // Not an ISO BMFF container (e.g. WebM/MKV)
                if (boxType !== 'ftyp' && boxType !== 'free' && boxType !== 'wide') {
                    return null;
                }
            }
            if (boxType === 'moov') {
                seenMoov = true;
                if (!seenMdat)
                    return true;
            }
            else if (boxType === 'mdat') {
                seenMdat = true;
                if (!seenMoov)
                    return false;
            }
            let boxSize = BigInt(size32);
            if (size32 === 1 && bytesRead >= 16) {
                boxSize = header.readBigUInt64BE(8);
            }
            else if (size32 === 0) {
                break;
            }
            if (boxSize < 8n)
                break;
            const nextOffset = Number(BigInt(offset) + boxSize);
            if (!Number.isFinite(nextOffset) || nextOffset <= offset)
                break;
            offset = nextOffset;
        }
        if (seenMoov && !seenMdat)
            return true;
        return null;
    }
    catch {
        return null;
    }
    finally {
        await handle?.close().catch(() => { });
    }
}
function parseFrameRate(raw) {
    if (typeof raw !== 'string' || !raw.includes('/')) {
        const num = Number(raw);
        return Number.isFinite(num) && num > 0 ? num : 30;
    }
    const [nStr, dStr] = raw.split('/');
    const n = Number(nStr);
    const d = Number(dStr);
    if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0)
        return 30;
    return Math.round((n / d) * 100) / 100;
}
export async function probeVideo(filePath) {
    const stat = await fs.promises.stat(filePath);
    const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
    ], { timeout: 20_000, maxBuffer: 5 * 1024 * 1024 });
    const parsed = JSON.parse(stdout);
    const streams = parsed.streams ?? [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    if (!videoStream) {
        throw new Error('ไม่พบ Video Stream ในไฟล์ที่อัปโหลด');
    }
    let rotation = 0;
    if (videoStream.tags?.rotate) {
        rotation = Number(videoStream.tags.rotate) || 0;
    }
    else if (Array.isArray(videoStream.side_data_list)) {
        const rotEntry = videoStream.side_data_list.find((d) => typeof d.rotation === 'number');
        if (rotEntry && typeof rotEntry.rotation === 'number') {
            rotation = rotEntry.rotation;
        }
    }
    const durationSec = Math.max(0, Math.round((Number(parsed.format?.duration ?? 0) || 0) * 100) / 100);
    const bitrateKbps = Math.round((Number(parsed.format?.bit_rate ?? 0) || 0) / 1000);
    const hasFaststartMoov = await detectFaststartMoov(filePath);
    return {
        durationSec,
        width: Number(videoStream.width ?? 0),
        height: Number(videoStream.height ?? 0),
        rotation,
        fps: parseFrameRate(videoStream.avg_frame_rate !== '0/0'
            ? videoStream.avg_frame_rate
            : videoStream.r_frame_rate),
        videoCodec: String(videoStream.codec_name ?? 'unknown'),
        audioCodec: audioStream ? String(audioStream.codec_name ?? 'unknown') : null,
        audioSampleRate: audioStream?.sample_rate
            ? Number(audioStream.sample_rate)
            : null,
        bitrateKbps,
        fileSizeBytes: stat.size,
        hasFaststartMoov,
    };
}
export async function extractThumbnails(filePath, thumbDir, durationSec) {
    fs.mkdirSync(thumbDir, { recursive: true });
    const fractions = [0.05, 0.25, 0.5, 0.75];
    const slots = new Array(fractions.length).fill(null);
    let nextIdx = 0;
    const runWorker = async () => {
        while (nextIdx < fractions.length) {
            const i = nextIdx++;
            const seekSec = Math.max(0, Math.min(Math.max(0, durationSec - 0.2), durationSec * fractions[i]));
            const outName = `thumb_${i}.jpg`;
            const outFile = path.join(thumbDir, outName);
            try {
                await execFileAsync('ffmpeg', [
                    '-y',
                    '-nostdin',
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-threads',
                    '1',
                    '-ss',
                    seekSec.toFixed(2),
                    '-i',
                    filePath,
                    '-frames:v',
                    '1',
                    '-vf',
                    "scale='min(640,iw)':-2",
                    '-q:v',
                    '3',
                    outFile,
                ], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
                if (fs.existsSync(outFile)) {
                    slots[i] = outName;
                }
            }
            catch {
                // Continue trying remaining timestamps if one keyframe fails
            }
        }
    };
    await Promise.all([runWorker(), runWorker()]);
    return slots.filter((name) => name !== null);
}
export function resolveFfmpegThreadBudget() {
    const raw = Number.parseInt(process.env.FFMPEG_THREADS || '', 10);
    if (Number.isFinite(raw) && raw > 0) {
        return Math.min(8, Math.max(1, raw));
    }
    return 2;
}
export function formatFfmpegError(err, label) {
    const e = (err && typeof err === 'object' ? err : {});
    const stderrText = typeof e.stderr === 'string'
        ? e.stderr
        : Buffer.isBuffer(e.stderr)
            ? e.stderr.toString('utf8')
            : '';
    const meaningfulLines = stderrText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 &&
        !/^(?:ffmpeg version |built with |configuration:|lib(?:av|sw|postproc)\w+\s)/i.test(line));
    const tail = meaningfulLines.slice(-6).join(' | ').slice(-600);
    if (e.killed || e.signal === 'SIGKILL') {
        const reason = `${label} ถูกหยุดกลางคัน (${e.signal || 'SIGKILL'} / หน่วยความจำไม่พอหรือเกินเวลาที่กำหนด)`;
        return new Error(tail ? `${reason}: ${tail}` : reason);
    }
    const base = tail || (typeof e.message === 'string' ? e.message : String(err));
    return new Error(`${label} failed: ${base}`);
}
export function buildOptimizeFfmpegArgs(inputPath, outputPath, probe, threads = resolveFfmpegThreadBudget()) {
    const codecOk = probe.videoCodec.toLowerCase() === 'h264';
    const audioOk = !probe.audioCodec || probe.audioCodec.toLowerCase() === 'aac';
    const widthOk = probe.width <= 1920;
    const fpsOk = probe.fps <= 60;
    const bitrateOk = probe.bitrateKbps <= 24_000;
    const sizeOk = probe.fileSizeBytes <= 290 * 1024 * 1024;
    const hasAudio = Boolean(probe.audioCodec);
    if (codecOk && audioOk && widthOk && fpsOk && bitrateOk && sizeOk) {
        return {
            action: 'REMUX_FASTSTART',
            args: [
                '-y',
                '-nostdin',
                '-hide_banner',
                '-loglevel',
                'error',
                '-nostats',
                '-i',
                inputPath,
                '-c',
                'copy',
                '-map_metadata',
                '-1',
                '-metadata:s:v:0',
                'handler_name=VideoHandler',
                ...(hasAudio ? ['-metadata:s:a:0', 'handler_name=SoundHandler'] : []),
                '-movflags',
                '+faststart',
                outputPath,
            ],
        };
    }
    return {
        action: 'TRANSCODE_H264_AAC',
        args: [
            '-y',
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostats',
            '-threads',
            String(threads),
            '-i',
            inputPath,
            '-map_metadata',
            '-1',
            '-metadata:s:v:0',
            'handler_name=VideoHandler',
            ...(hasAudio ? ['-metadata:s:a:0', 'handler_name=SoundHandler'] : []),
            '-filter_threads',
            '1',
            '-c:v',
            'libx264',
            '-threads',
            String(threads),
            '-x264-params',
            `threads=${threads}:lookahead-threads=1:rc-lookahead=10:ref=1:bframes=2`,
            '-pix_fmt',
            'yuv420p',
            '-preset',
            'veryfast',
            '-crf',
            '21',
            '-vf',
            "scale='min(1920,iw)':-2",
            '-r',
            '30',
            ...(hasAudio ? ['-c:a', 'aac', '-ar', '48000', '-b:a', '128k'] : []),
            '-max_muxing_queue_size',
            '1024',
            '-movflags',
            '+faststart',
            outputPath,
        ],
    };
}
export async function optimizeVideoForPlatforms(inputPath, outputPath, probe) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const tmpPath = `${outputPath}.${process.pid}.${Date.now()}.tmp.mp4`;
    const { action, args } = buildOptimizeFfmpegArgs(inputPath, tmpPath, probe);
    try {
        await execFileAsync('ffmpeg', args, {
            timeout: 600_000,
            maxBuffer: 10 * 1024 * 1024,
        });
        fs.renameSync(tmpPath, outputPath);
        const newProbe = await probeVideo(outputPath);
        return {
            action,
            outputPath,
            probe: newProbe,
        };
    }
    catch (err) {
        fs.rmSync(tmpPath, { force: true });
        throw formatFfmpegError(err, 'Video optimization');
    }
}
/**
 * Losslessly moves the moov atom to the start of already-compliant H.264/AAC MP4 uploads
 * when `hasFaststartMoov === false`, eliminating manual optimization clicks.
 */
export async function autoFaststartRemuxIfNeeded(filePath, probe) {
    if (probe.hasFaststartMoov !== false) {
        return { remuxed: false, probe };
    }
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.faststart.tmp.mp4`;
    const plan = buildOptimizeFfmpegArgs(filePath, tmpPath, probe);
    if (plan.action !== 'REMUX_FASTSTART') {
        return { remuxed: false, probe };
    }
    try {
        await execFileAsync('ffmpeg', plan.args, {
            timeout: 120_000,
            maxBuffer: 10 * 1024 * 1024,
        });
        fs.renameSync(tmpPath, filePath);
        const newProbe = await probeVideo(filePath);
        return { remuxed: true, probe: newProbe };
    }
    catch {
        fs.rmSync(tmpPath, { force: true });
        return { remuxed: false, probe };
    }
}
export async function normalizeCoverImage(inputPath, outputJpegPath) {
    fs.mkdirSync(path.dirname(outputJpegPath), { recursive: true });
    await execFileAsync('ffmpeg', [
        '-y',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-threads',
        '1',
        '-i',
        inputPath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(1920,iw)':-2",
        '-q:v',
        '3',
        outputJpegPath,
    ], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
    let stat = await fs.promises.stat(outputJpegPath);
    if (stat.size > 1_800_000) {
        await execFileAsync('ffmpeg', [
            '-y',
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-threads',
            '1',
            '-i',
            inputPath,
            '-frames:v',
            '1',
            '-vf',
            "scale='min(1280,iw)':-2",
            '-q:v',
            '7',
            outputJpegPath,
        ], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
        stat = await fs.promises.stat(outputJpegPath);
    }
    return { outputPath: outputJpegPath, sizeBytes: stat.size };
}
export async function prependCoverFrameToVideo(params) {
    const { videoPath, coverImagePath, outputPath, probe, coverDurationSec = 0.15, } = params;
    const rot = ((probe.rotation % 360) + 360) % 360;
    const rawW = rot === 90 || rot === 270 ? probe.height : probe.width;
    const rawH = rot === 90 || rot === 270 ? probe.width : probe.height;
    const w = rawW > 0 ? Math.max(2, Math.floor(rawW / 2) * 2) : 720;
    const h = rawH > 0 ? Math.max(2, Math.floor(rawH / 2) * 2) : 1280;
    const fps = probe.fps > 0 && probe.fps <= 60 ? probe.fps : 30;
    const sampleRate = probe.audioSampleRate && probe.audioSampleRate > 0
        ? probe.audioSampleRate
        : 48000;
    const hasAudio = Boolean(probe.audioCodec);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const tmpPath = `${outputPath}.${process.pid}.${Date.now()}.tmp.mp4`;
    const filterComplex = hasAudio
        ? `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=${fps},format=yuv420p[covv];` +
            `[1:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[mainv];` +
            `[2:a]aformat=sample_rates=${sampleRate}:channel_layouts=stereo[cova];` +
            `[1:a]aformat=sample_rates=${sampleRate}:channel_layouts=stereo[maina];` +
            `[covv][cova][mainv][maina]concat=n=2:v=1:a=1[v][a]`
        : `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=${fps},format=yuv420p[covv];` +
            `[1:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[mainv];` +
            `[covv][mainv]concat=n=2:v=1:a=0[v]`;
    const threads = resolveFfmpegThreadBudget();
    const args = [
        '-y',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostats',
        '-threads',
        String(threads),
        '-loop',
        '1',
        '-t',
        String(coverDurationSec),
        '-i',
        coverImagePath,
        '-i',
        videoPath,
        ...(hasAudio
            ? [
                '-f',
                'lavfi',
                '-t',
                String(coverDurationSec),
                '-i',
                `anullsrc=r=${sampleRate}:cl=stereo`,
            ]
            : []),
        '-filter_complex_threads',
        '1',
        '-filter_complex',
        filterComplex,
        '-map',
        '[v]',
        ...(hasAudio ? ['-map', '[a]'] : []),
        '-c:v',
        'libx264',
        '-threads',
        String(threads),
        '-x264-params',
        `threads=${threads}:lookahead-threads=1:rc-lookahead=10:ref=1:bframes=2`,
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-g',
        String(Math.max(12, Math.round(fps * 2))),
        ...(hasAudio ? ['-c:a', 'aac', '-ar', String(sampleRate), '-b:a', '128k'] : []),
        '-max_muxing_queue_size',
        '1024',
        '-map_metadata',
        '-1',
        '-metadata:s:v:0',
        'handler_name=VideoHandler',
        ...(hasAudio ? ['-metadata:s:a:0', 'handler_name=SoundHandler'] : []),
        '-movflags',
        '+faststart',
        tmpPath,
    ];
    try {
        await execFileAsync('ffmpeg', args, {
            timeout: 600_000,
            maxBuffer: 10 * 1024 * 1024,
        });
        fs.renameSync(tmpPath, outputPath);
        const stat = await fs.promises.stat(outputPath);
        return { outputPath, sizeBytes: stat.size };
    }
    catch (err) {
        fs.rmSync(tmpPath, { force: true });
        throw formatFfmpegError(err, 'Cover attachment');
    }
}
export async function extractVideoAnalysisPayload(params) {
    const { filePath, probe, coverPath, maxAudioSec = 180 } = params;
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'syncflow-va-'));
    const durationSec = Math.max(0.5, probe.durationSec || 1);
    const fractions = durationSec > 45
        ? [0.04, 0.18, 0.34, 0.5, 0.66, 0.82, 0.94]
        : [0.05, 0.22, 0.4, 0.58, 0.76, 0.92];
    try {
        const frameSlots = new Array(fractions.length).fill(null);
        let nextIdx = 0;
        const frameWorker = async () => {
            while (nextIdx < fractions.length) {
                const idx = nextIdx++;
                const seekSec = Math.max(0, Math.min(Math.max(0, durationSec - 0.15), durationSec * fractions[idx]));
                const outPath = path.join(tmpDir, `frame_${idx}.jpg`);
                try {
                    await execFileAsync('ffmpeg', [
                        '-y',
                        '-nostdin',
                        '-hide_banner',
                        '-loglevel',
                        'error',
                        '-threads',
                        '1',
                        '-ss',
                        seekSec.toFixed(2),
                        '-i',
                        filePath,
                        '-frames:v',
                        '1',
                        '-vf',
                        "scale='min(512,iw)':-2",
                        '-q:v',
                        '4',
                        outPath,
                    ], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
                    const buf = await fs.promises.readFile(outPath);
                    if (buf.length > 0) {
                        frameSlots[idx] = {
                            timestampSec: Math.round(seekSec * 10) / 10,
                            mimeType: 'image/jpeg',
                            base64: buf.toString('base64'),
                        };
                    }
                }
                catch {
                    // Skip unavailable seek point cleanly
                }
            }
        };
        const extractCoverPromise = (async () => {
            if (!coverPath || !fs.existsSync(coverPath))
                return null;
            const outCover = path.join(tmpDir, 'cover_512.jpg');
            try {
                await execFileAsync('ffmpeg', [
                    '-y',
                    '-nostdin',
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-threads',
                    '1',
                    '-i',
                    coverPath,
                    '-frames:v',
                    '1',
                    '-vf',
                    "scale='min(512,iw)':-2",
                    '-q:v',
                    '4',
                    outCover,
                ], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
                const buf = await fs.promises.readFile(outCover);
                if (buf.length > 0) {
                    return {
                        timestampSec: 0,
                        mimeType: 'image/jpeg',
                        base64: buf.toString('base64'),
                        isCover: true,
                    };
                }
            }
            catch {
                // Ignore broken cover image
            }
            return null;
        })();
        const extractAudioPromise = (async () => {
            if (!probe.audioCodec)
                return null;
            const clippedSec = Math.min(durationSec, Math.max(1, maxAudioSec));
            const mp3Path = path.join(tmpDir, 'audio.mp3');
            const m4aPath = path.join(tmpDir, 'audio.m4a');
            const tryExtract = async (outPath, args, mimeType) => {
                try {
                    await execFileAsync('ffmpeg', args, {
                        timeout: 30_000,
                        maxBuffer: 4 * 1024 * 1024,
                    });
                    const stat = await fs.promises.stat(outPath);
                    if (stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
                        const buf = await fs.promises.readFile(outPath);
                        return {
                            mimeType,
                            base64: buf.toString('base64'),
                            durationSec: Math.round(clippedSec * 10) / 10,
                        };
                    }
                }
                catch {
                    // Try fallback codec if needed
                }
                return null;
            };
            const mp3 = await tryExtract(mp3Path, [
                '-y',
                '-nostdin',
                '-hide_banner',
                '-loglevel',
                'error',
                '-threads',
                '1',
                '-t',
                String(clippedSec),
                '-i',
                filePath,
                '-vn',
                '-ac',
                '1',
                '-ar',
                '16000',
                '-b:a',
                '32k',
                '-f',
                'mp3',
                mp3Path,
            ], 'audio/mpeg');
            if (mp3)
                return mp3;
            return tryExtract(m4aPath, [
                '-y',
                '-nostdin',
                '-hide_banner',
                '-loglevel',
                'error',
                '-threads',
                '1',
                '-t',
                String(clippedSec),
                '-i',
                filePath,
                '-vn',
                '-ac',
                '1',
                '-ar',
                '16000',
                '-c:a',
                'aac',
                '-b:a',
                '32k',
                '-movflags',
                '+faststart',
                m4aPath,
            ], 'audio/mp4');
        })();
        const [, , coverFrame, audio] = await Promise.all([
            frameWorker(),
            frameWorker(),
            extractCoverPromise,
            extractAudioPromise,
        ]);
        const extractedFrames = frameSlots.filter((f) => f !== null);
        const frames = coverFrame
            ? [coverFrame, ...extractedFrames]
            : extractedFrames;
        return { frames, audio };
    }
    finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => { });
    }
}
//# sourceMappingURL=media.js.map