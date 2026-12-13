import { calculateYouTubeTagsLength, extractHashtags, truncateUtf8Bytes, } from '@clipflow/shared';
function cleanNoAngleBrackets(str) {
    return str.replace(/[<>]/g, '').trim();
}
function normalizeHashtag(tag) {
    const cleaned = tag.trim().replace(/\s+/g, '');
    if (!cleaned)
        return '';
    return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
}
function dedupeStrings(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
        const norm = item.trim();
        if (!norm)
            continue;
        const key = norm.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(norm);
    }
    return out;
}
function packYouTubeTags(candidates, maxChars = 490) {
    const result = [];
    for (const raw of dedupeStrings(candidates)) {
        const clean = cleanNoAngleBrackets(raw.replace(/^#/, ''));
        if (!clean)
            continue;
        const trial = [...result, clean];
        if (calculateYouTubeTagsLength(trial) <= maxChars) {
            result.push(clean);
        }
        else {
            break;
        }
    }
    return result;
}
const thaiWordSegmenter = new Intl.Segmenter('th', { granularity: 'word' });
function clampString(str, maxChars) {
    const s = str.trim();
    if (s.length <= maxChars)
        return s;
    const budget = Math.max(0, maxChars - 1);
    // Use Thai-aware word segmentation so Thai titles/captions never slice mid-word or detach tone marks
    let bestCut = 0;
    for (const seg of thaiWordSegmenter.segment(s)) {
        const end = seg.index + seg.segment.length;
        if (end <= budget) {
            bestCut = end;
        }
        else {
            break;
        }
    }
    const cleanCut = bestCut >= Math.floor(maxChars * 0.5)
        ? s.slice(0, bestCut)
        : s.slice(0, budget);
    return `${cleanCut.trimEnd()}…`;
}
export function inferContentGenre(brief) {
    const sample = `${brief.series ?? ''} ${brief.topic} ${brief.hook} ${brief.storyPromise ?? ''} ${brief.summary}`;
    if (/หอพักหลอน|สยองขวัญ|หลอน|ผี|วิญญาณ|อาถรรพ์|ลี้ลับ|สิ่งลี้ลับ|เรื่องผี|ขนหัวลุก|ห้อง\s*404|ตีสอง.*เคาะ|ห้ามเปิดประตู|\b(?:horror|haunted|ghost|creepy|paranormal|spooky|thriller)\b/iu.test(sample)) {
        return 'HORROR_MYSTERY';
    }
    if (brief.tone === 'STORY' ||
        Boolean(brief.series?.trim()) ||
        /\bEP\.?\s*\d+|ตอนที่\s*\d+|ซีรีส์|เรื่องสั้น|นิยาย|ภาคต่อ/iu.test(sample)) {
        return 'STORY_SERIES';
    }
    if (brief.tone === 'EDUCATIONAL' ||
        /ทำไม|ความลับ|ประวัติ|ตำนาน|รู้หรือไม่|รู้ไหม|ที่มา|วิทยาศาสตร์|จิตวิทยา|ความจริง|อธิบาย|เจาะลึก|สาระ|ความรู้|\b(?:why|history|science|explained|origin|fact|psychology|how\s+it\s+works)\b/iu.test(sample)) {
        return 'EDUCATIONAL';
    }
    return 'GENERAL';
}
const EDUCATION_TEMPLATE_HASHTAGS = new Set([
    '#สาระน่ารู้',
    '#ความรู้รอบตัว',
    '#สาระดีๆ',
    '#แชร์ความรู้',
    '#เล่าเรื่องน่ารู้',
    '#เรื่องน่ารู้',
    '#สาระความรู้',
]);
const SEEDED_THAI_TEMPLATE_FOOTERS = new Set([
    '───────────────\nขอบคุณที่รับชมครับ มีคำถามคอมเมนต์ไว้ได้เลย',
    'กดติดตามเพจไว้เพื่อไม่พลาดเรื่องราวน่ารู้ตอนใหม่ครับ',
]);
function hasThaiScript(str) {
    return /[\u0E00-\u0E7F]/.test(str);
}
function deriveGenreFallbackHashtags(brief, genre) {
    const tags = [];
    if (brief.series?.trim()) {
        const cleanSeries = brief.series.trim().replace(/[^\p{L}\p{M}\p{N}_]+/gu, '');
        if (cleanSeries.length >= 2 && cleanSeries.length <= 28) {
            tags.push(`#${cleanSeries}`);
        }
    }
    if (brief.language === 'en') {
        if (genre === 'HORROR_MYSTERY') {
            tags.push('#HorrorStory', '#GhostStory', '#CreepyStory');
            if (brief.visualStyle === 'stickman3d')
                tags.push('#StickmanAnimation');
        }
        else if (genre === 'STORY_SERIES') {
            tags.push('#ShortStory', '#Storytime');
            if (brief.visualStyle === 'stickman3d')
                tags.push('#StickmanAnimation');
        }
        else if (genre === 'EDUCATIONAL') {
            tags.push('#DidYouKnow', '#FunFacts');
        }
        return tags;
    }
    if (brief.language === 'bilingual') {
        if (genre === 'HORROR_MYSTERY') {
            tags.push('#เรื่องผี', '#HorrorStory');
            if (brief.visualStyle === 'stickman3d')
                tags.push('#StickmanAnimation');
        }
        else if (genre === 'STORY_SERIES') {
            tags.push('#เรื่องสั้น', '#ShortStory');
            if (brief.visualStyle === 'stickman3d')
                tags.push('#StickmanAnimation');
        }
        else if (genre === 'EDUCATIONAL') {
            tags.push('#ความรู้รอบตัว', '#DidYouKnow');
        }
        return tags;
    }
    if (genre === 'HORROR_MYSTERY') {
        tags.push('#เรื่องเล่าสยองขวัญ', '#เรื่องผี', '#หอพักหลอน');
        if (brief.visualStyle === 'stickman3d')
            tags.push('#การ์ตูนสติ๊กแมน');
    }
    else if (genre === 'STORY_SERIES') {
        tags.push('#เรื่องสั้น', '#เล่าเรื่อง');
        if (brief.visualStyle === 'stickman3d')
            tags.push('#การ์ตูนสติ๊กแมน');
    }
    else if (genre === 'EDUCATIONAL') {
        tags.push('#ความรู้รอบตัว', '#สาระน่ารู้');
    }
    return tags;
}
/**
 * Structures short-form captions (TikTok, IG Reels, FB Reels) into an algorithm-native
 * Above-the-Fold layout:
 * - Line 1 (<= maxFirstLineChars): Primary Search Keyword + Hook visible BEFORE "...more"
 * - Line 2 (optional): Engagement CTA / search context (no wall of text)
 * - Final Line: 2-5 targeted niche hashtags strictly at the bottom (never polluting Line 1)
 */
function compactShortOverlayCaption(params) {
    const cleaned = sanitizeCaptionForFormat(params.rawText, params.format, params.maxHashtags);
    const rawTags = extractHashtags(cleaned).slice(0, params.maxHashtags);
    const tagLine = rawTags.join(' ');
    const bodyLines = cleaned
        .replace(/(^|\s)#[^\s#]+/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 2);
    if (bodyLines.length > 0 && params.maxFirstLineChars) {
        bodyLines[0] = clampString(bodyLines[0], params.maxFirstLineChars);
    }
    const bodyWithoutTags = bodyLines.join('\n');
    if (!tagLine) {
        return clampString(bodyWithoutTags, params.maxTotalChars);
    }
    const separator = '\n';
    const maxBodyChars = Math.max(45, params.maxTotalChars - tagLine.length - separator.length);
    const compactBody = bodyWithoutTags.length <= maxBodyChars
        ? bodyWithoutTags
        : bodyLines.length >= 2
            ? `${bodyLines[0]}\n${clampString(bodyLines[1], Math.max(24, maxBodyChars - bodyLines[0].length - 1))}`
            : clampString(bodyWithoutTags, maxBodyChars);
    return compactBody ? `${compactBody}${separator}${tagLine}` : tagLine;
}
const GENERIC_SPAM_HASHTAGS = new Set([
    '#fyp',
    '#foryou',
    '#foryoupage',
    '#viral',
    '#trending',
    '#explore',
    '#explorepage',
    '#reels',
    '#reelsinstagram',
    '#instagramreels',
    '#reelsthailand',
    '#tiktok',
    '#tiktokthailand',
    '#fb',
    '#facebookreels',
    '#video',
    '#คลิปสั้น',
]);
function filterHashtagsForFormat(candidates, format, maxCount) {
    const blocked = new Set(GENERIC_SPAM_HASHTAGS);
    if (format !== 'YOUTUBE_SHORTS') {
        blocked.add('#shorts');
    }
    const normalized = dedupeStrings(candidates.map(normalizeHashtag)).filter((tag) => tag.length > 1 && !blocked.has(tag.toLowerCase()));
    if (format === 'YOUTUBE_SHORTS' && !normalized.some((t) => t.toLowerCase() === '#shorts')) {
        normalized.unshift('#Shorts');
    }
    return normalized.slice(0, maxCount);
}
function buildHashtagLine(format, briefTags, templateTags, extraTags, maxCount) {
    return filterHashtagsForFormat([...briefTags, ...templateTags, ...extraTags], format, maxCount).join(' ');
}
function buildLongTailTags(params) {
    const keyPhrases = params.keyPoints.flatMap((p) => p
        .split(/[,/|—–-]+|\s{2,}/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4 && s.length <= 36));
    const raw = [
        params.topic.length <= 45 ? params.topic : params.topic.split(/[—–|]/)[0]?.trim() || '',
        params.coverTitlePart,
        ...keyPhrases,
        ...params.briefHashtags.map((t) => t.replace(/^#/, '')),
        ...params.templateTags,
        params.isShort ? 'youtube shorts' : '',
    ].filter(Boolean);
    return packYouTubeTags(raw);
}
function sanitizeCaptionForFormat(rawText, format, maxHashtags) {
    // Remove legacy IG dot-spacer blocks ("...\n.\n.\n")
    let text = rawText.replace(/\n\s*\.\s*\n\s*\.\s*/g, '\n\n').trim();
    const blocked = new Set(GENERIC_SPAM_HASHTAGS);
    if (format !== 'YOUTUBE_SHORTS') {
        blocked.add('#shorts');
    }
    const tags = extractHashtags(text);
    const keepSet = new Set();
    const dropSet = new Set();
    for (const t of tags) {
        const lower = t.toLowerCase();
        if (blocked.has(lower)) {
            dropSet.add(lower);
        }
        else if (keepSet.size < maxHashtags) {
            keepSet.add(lower);
        }
        else {
            dropSet.add(lower);
        }
    }
    if (dropSet.size > 0) {
        text = text
            .split(/(\s+)/)
            .filter((tok) => !tok.startsWith('#') || !dropSet.has(tok.toLowerCase()))
            .join('')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }
    return text;
}
export function inferYouTubeCategoryId(brief, tpl) {
    const tplCat = tpl?.platformDefaults?.categoryId;
    if (typeof tplCat === 'string' && /^\d{1,2}$/.test(tplCat.trim())) {
        return tplCat.trim();
    }
    const genre = inferContentGenre(brief);
    const sample = `${brief.series ?? ''} ${brief.topic} ${brief.hook} ${brief.summary}`;
    const isAnimatedStyle = /^(?:stickman3d|illustration|2d|anime|cartoon|motion|handmade)$/i.test(brief.visualStyle || '');
    if (genre === 'HORROR_MYSTERY' || genre === 'STORY_SERIES') {
        return isAnimatedStyle ? '1' : '24';
    }
    if (/วิทยาศาสตร์|เทคโนโลยี|ฟิสิกส์|อวกาศ|คอมพิวเตอร์|\b(?:science|tech|ai|physics|space)\b/iu.test(sample) &&
        !/ประวัติศาสตร์|โบราณ|โรมัน|อียิปต์|เหรียญ/iu.test(sample)) {
        return '28';
    }
    if (genre === 'EDUCATIONAL' ||
        brief.tone === 'EDUCATIONAL' ||
        /ทำไม|ความลับ|ประวัติ|ตำนาน|รู้หรือไม่|รู้ไหม|ที่มา|จิตวิทยา|ความจริง|อธิบาย|เจาะลึก|สาระ|ความรู้|\b(?:why|history|explained|origin|fact|psychology|how\s+it\s+works)\b/iu.test(sample)) {
        return '27';
    }
    if (brief.tone === 'ENTERTAINING' ||
        /ถ้าคุณ|สมมติ|มนุษย์คนสุดท้าย|นิยาย|เรื่องสั้น|ผจญภัย/iu.test(sample)) {
        return '24';
    }
    return '22';
}
const EXISTING_EP_RE = /\bEP\.?\s*\d+\b|ตอนที่\s*\d+/iu;
function formatEpMarker(brief) {
    const n = brief.episodeNumber;
    if (!Number.isInteger(n) || (n ?? 0) < 1)
        return '';
    if (brief.isFinale) {
        return brief.language === 'en' ? `EP.${n} (Finale)` : `EP.${n} (จบ)`;
    }
    return `EP.${n}`;
}
/**
 * Front-load the hook/keyword for maximum mobile CTR, then append a crisp EP marker
 * (`| EP.1` or `| Series EP.1` when space permits) without ever duplicating an existing EP tag.
 */
function applyEpTitleFormat(rawTitle, brief, maxLength, includeSeriesIfFits = false) {
    const clean = cleanNoAngleBrackets(rawTitle).replace(/\s+/g, ' ').trim();
    const badge = formatEpMarker(brief);
    if (!badge)
        return clampString(clean, maxLength);
    if (EXISTING_EP_RE.test(clean))
        return clampString(clean, maxLength);
    const series = (brief.series ?? '').trim();
    const hasSeries = Boolean(series) && clean.toLowerCase().includes(series.toLowerCase());
    const fullSuffix = includeSeriesIfFits && series && !hasSeries ? ` | ${series} ${badge}` : ` | ${badge}`;
    const shortSuffix = ` | ${badge}`;
    if (clean.length + fullSuffix.length <= maxLength) {
        return `${clean}${fullSuffix}`;
    }
    if (clean.length + shortSuffix.length <= maxLength) {
        return `${clean}${shortSuffix}`;
    }
    const budget = Math.max(12, maxLength - shortSuffix.length);
    return `${clean.slice(0, budget).trimEnd()}${shortSuffix}`;
}
/**
 * Prefix TikTok / IG Reels Line 1 with a compact EP marker (`EP.1 — ...`) when not already present,
 * keeping the searchable hook immediately visible above "...เพิ่มเติม".
 */
function applyEpCaptionLead(rawLead, brief, maxFirstLineChars) {
    const clean = cleanNoAngleBrackets(rawLead).replace(/\s+/g, ' ').trim();
    const badge = formatEpMarker(brief);
    if (!badge)
        return clampString(clean, maxFirstLineChars);
    if (EXISTING_EP_RE.test(clean))
        return clampString(clean, maxFirstLineChars);
    const prefix = `${badge} `;
    return clampString(`${prefix}${clean}`, maxFirstLineChars);
}
function pickContextualEngagementCta(topic, format, language, genre = 'GENERAL', episodeNumber, isFinale) {
    const seed = `${topic}:${format}:${genre}:${episodeNumber ?? 0}:${isFinale ? 1 : 0}`;
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
        hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
    }
    const nextEpLabel = Number.isInteger(episodeNumber) && (episodeNumber ?? 0) >= 1
        ? `EP.${episodeNumber + 1}`
        : language === 'en'
            ? 'the next episode'
            : 'ตอนต่อไป';
    if (language === 'en' && (genre === 'HORROR_MYSTERY' || genre === 'STORY_SERIES')) {
        if (isFinale) {
            const enFinalePool = {
                YOUTUBE_SHORTS: [
                    'Series finale! Binge from EP.1 on the channel and tell us if you saw that twist coming!',
                    'Did the ending match your theory? Comment below and subscribe for the next story!',
                ],
                YOUTUBE_LONG: [
                    'That wraps up the full series! Catch up from EP.1 on our channel and share your thoughts on the ending below.',
                    'Did that finale surprise you? Subscribe so you never miss our next series.',
                ],
                TIKTOK: [
                    'Series finale! Binge from EP.1 on our profile 👇',
                    'Did you see that ending coming? Drop your reaction below 👇',
                ],
                INSTAGRAM_REELS: [
                    'Finale is here! Save this Reel, rewatch from EP.1, and send it to a friend.',
                    'What did you think of the ending? Tag a friend and follow for our next series!',
                ],
                FACEBOOK_REELS: [
                    'Series finale! Watch from EP.1 on our page and tell us your take in the comments.',
                    'Did the finale play out like you guessed? Share with a friend who loves stories!',
                ],
                FACEBOOK_VIDEO: [
                    'Thank you for watching the complete series! Start from EP.1 on our page and discuss the ending below.',
                ],
            };
            const pool = enFinalePool[format];
            return pool[hash % pool.length];
        }
        const enStoryPool = {
            YOUTUBE_SHORTS: [
                `What would you do in this situation? Comment below and subscribe for ${nextEpLabel}!`,
                `What do you think happens next? Drop your theory before ${nextEpLabel}!`,
            ],
            YOUTUBE_LONG: [
                `How do you think this story unfolds? Share your theory in the comments and subscribe for ${nextEpLabel}.`,
                `Notice any hidden clues? Let’s discuss before ${nextEpLabel} drops!`,
            ],
            TIKTOK: [
                `What happens next? Drop your theory for ${nextEpLabel} 👇`,
                `Would you have noticed that? Wait for ${nextEpLabel} 👇`,
            ],
            INSTAGRAM_REELS: [
                `Save this for later and follow so you don’t miss ${nextEpLabel}!`,
                `Send this to a friend and guess what happens in ${nextEpLabel}!`,
            ],
            FACEBOOK_REELS: [
                `How do you think ${nextEpLabel} will play out? Comment below!`,
                `Share with a friend and stay tuned for ${nextEpLabel}!`,
            ],
            FACEBOOK_VIDEO: [
                `What are your predictions for ${nextEpLabel}? Join the discussion in the comments!`,
            ],
        };
        const pool = enStoryPool[format];
        return pool[hash % pool.length];
    }
    if (language !== 'en' && (genre === 'HORROR_MYSTERY' || genre === 'STORY_SERIES')) {
        if (isFinale) {
            const finalePool = {
                YOUTUBE_SHORTS: [
                    'จบครบทุกตอนแล้ว! ย้อนดูตั้งแต่ EP.1 ที่หน้าช่อง แล้วเมนต์บอกหน่อยว่าหักมุมไหม!',
                    'ตอนจบเป็นไปตามที่เดาไว้ไหม? คอมเมนต์คุยกันแล้วกดติดตามรอเรื่องใหม่!',
                ],
                YOUTUBE_LONG: [
                    'จบครบทุกตอนแล้วครับ ใครเพิ่งมาดูย้อนชมตั้งแต่ EP.1 ได้ที่หน้าช่อง และคอมเมนต์คุยกันได้เลย',
                    'ตอนจบของเรื่องนี้เป็นไปตามที่คาดไว้ไหม? กด Subscribe รอซีรีส์เรื่องต่อไปครับ',
                ],
                TIKTOK: [
                    'จบครบทุกตอนแล้ว! ใครเพิ่งมาดูย้อนดูตั้งแต่ EP.1 ที่หน้าช่องเลย 👇',
                    'ตอนจบหักมุมตามที่เดาไหม? เมนต์คุยกันแล้วกดติดตามรอเรื่องใหม่ 👇',
                ],
                INSTAGRAM_REELS: [
                    'จบครบทุกตอนแล้ว! กด Save ไว้ดูซ้ำตั้งแต่ EP.1 หรือส่งต่อให้เพื่อนดูเลย',
                    'ตอนจบเป็นไปตามที่เดาไหม? แท็กเพื่อนมาคุยกันแล้วกดติดตามรอซีรีส์ใหม่!',
                ],
                FACEBOOK_REELS: [
                    'จบครบทุกตอนแล้ว! ย้อนดูตั้งแต่ EP.1 ที่หน้าเพจ แล้วมาคุยกันในคอมเมนต์ครับ',
                    'ตอนจบตรงกับที่เดาไว้ไหม? กดแชร์ให้เพื่อนสายเรื่องหลอนมาดูกันครับ!',
                ],
                FACEBOOK_VIDEO: [
                    'จบครบทุกตอนแล้วครับ ใครเพิ่งเข้ามาดูสามารถย้อนรับชมตั้งแต่ EP.1 ได้ที่หน้าเพจเลยครับ',
                ],
            };
            const pool = finalePool[format];
            return pool[hash % pool.length];
        }
        const horrorPool = {
            YOUTUBE_SHORTS: [
                `ถ้าเป็นคุณจะกล้าเปิดประตูไหม? เมนต์ไว้แล้วกดติดตามรอ ${nextEpLabel}!`,
                `คิดว่าความจริงเบื้องหลังคืออะไร? เดาไว้ใต้คลิปแล้วกดติดตามรอ ${nextEpLabel}!`,
                `ขนลุกตรงฉากไหนสุด คอมเมนต์บอกกันแล้วรอชม ${nextEpLabel} ครับ`,
            ],
            YOUTUBE_LONG: [
                `คุณเดาตอนจบของเรื่องนี้ว่ายังไง คอมเมนต์แลกเปลี่ยนและกด Subscribe รอ ${nextEpLabel} ครับ`,
                `มีจุดสังเกตไหนที่ซ่อนอยู่ในตอนนี้บ้าง มาช่วยกันไขปริศนาก่อนดู ${nextEpLabel} ในคอมเมนต์ครับ`,
            ],
            TIKTOK: [
                `ถ้าเป็นคุณจะกล้าเปิดประตูไหม? เมนต์บอกหน่อยแล้วรอ ${nextEpLabel} 👇`,
                `ดูจบแล้วสะดุ้งตรงไหนสุด? เดาต่อ ${nextEpLabel} ในคอมเมนต์ 👇`,
                `คิดว่าใครอยู่เบื้องหลังเรื่องนี้? เมนต์ทฤษฎีของคุณไว้รอ ${nextEpLabel} 👇`,
            ],
            INSTAGRAM_REELS: [
                `ส่งให้เพื่อนขี้กลัวดูตอนกลางคืน! กด Save ไว้รอ ${nextEpLabel}`,
                `ถ้าเจอแบบนี้จะอยู่ต่อหรือย้ายหนี? แท็กเพื่อนมาเดา ${nextEpLabel} เลย`,
                `กด Save เก็บไว้ดูซ้ำ แล้วกดติดตามรอ ${nextEpLabel}!`,
            ],
            FACEBOOK_REELS: [
                `ถ้าเป็นคุณจะกล้าอยู่ต่อไหม? คอมเมนต์เดา ${nextEpLabel} กันครับ!`,
                `เคยเจอเหตุการณ์แปลกๆ แบบนี้ไหม? มาแชร์กันแล้วรอติดตาม ${nextEpLabel}`,
                `เดา ${nextEpLabel} กันถูกไหมครับ? กดแชร์ให้เพื่อนสายเรื่องหลอนมาช่วยกันเดา!`,
            ],
            FACEBOOK_VIDEO: [
                `คุณเดาจุดหักมุมของ ${nextEpLabel} ยังไงบ้าง คอมเมนต์คุยกันหรือแชร์ให้เพื่อนมาดูด้วยกันครับ`,
                `เคยเจอเรื่องชวนขนลุกแบบนี้บ้างไหม มาเล่าสู่กันฟังแล้วรอชม ${nextEpLabel} ครับ`,
            ],
        };
        const pool = horrorPool[format];
        return pool[hash % pool.length];
    }
    const thPool = {
        YOUTUBE_SHORTS: [
            'คิดยังไงกับเรื่องนี้ คอมเมนต์แลกเปลี่ยนกันครับ',
            'เพิ่งรู้เหมือนกันไหม? กดติดตามไว้มีอีกหลายตอน!',
            'เรื่องนี้จริงหรือหลอกในมุมคุณ มาคุยกันในคอมเมนต์',
            'อยากให้เจาะเรื่องไหนต่อ พิมพ์ไว้ใต้คลิปได้เลยครับ',
            'ชอบเล่าเรื่องแบบนี้ กดติดตามช่องไว้เลย!',
        ],
        YOUTUBE_LONG: [
            'คิดเห็นยังไงกับประเด็นนี้ คอมเมนต์คุยกันและฝากกด Subscribe ด้วยนะครับ',
            'มีข้อมูลเสริมหรือเรื่องคล้ายกัน แชร์ไว้ในคอมเมนต์ได้เลยครับ',
            'อยากให้เจาะลึกเรื่องไหนเป็นตอนต่อไป คอมเมนต์บอกได้เลยครับ',
            'หากชอบคลิปแนวไขข้อสงสัยแบบนี้ ฝากกดติดตามไว้ด้วยนะครับ',
            'คุณเคยได้ยินตำนานเรื่องนี้ในเวอร์ชันไหนบ้าง มาคุยกันครับ',
        ],
        TIKTOK: [
            'เพิ่งรู้เหมือนกันไหม? คอมเมนต์คุยกัน 👇',
            'เรื่องนี้คุณว่าจริงหรือมั่ว? เมนต์บอกหน่อย 👇',
            'เซฟไว้กันลืม หรือแท็กเพื่อนมาดูด้วยกัน 👇',
            'เคยสงสัยเรื่องนี้เหมือนกันไหมครับ?',
            'อยากให้ไขความลับเรื่องไหนต่อ พิมพ์ไว้เลย 👇',
        ],
        INSTAGRAM_REELS: [
            'เซฟเก็บไว้หรือส่งต่อให้เพื่อนที่ชอบเรื่องนี้!',
            'เคยรู้มาก่อนไหม? แชร์มุมมองในคอมเมนต์ได้เลย',
            'ส่งให้เพื่อนสายเกร็ดความรู้ดูด้วยกันเลย',
            'เรื่องนี้เกินคาดเหมือนกันไหม คอมเมนต์บอกหน่อย!',
            'กด Save เก็บไว้ดูซ้ำได้เลยครับ',
        ],
        FACEBOOK_REELS: [
            'คิดเห็นยังไง คอมเมนต์คุยกันครับ!',
            'เคยได้ยินเรื่องนี้มาก่อนไหม แชร์ให้เพื่อนรู้ด้วยเลย',
            'จริงหรือไม่ในมุมคุณ มาคุยกันในคอมเมนต์ครับ',
            'รู้แล้วอึ้งเหมือนกันไหมครับ คอมเมนต์บอกกันหน่อย',
            'อยากให้เล่าเรื่องไหนต่อ พิมพ์ไว้ใต้คลิปได้เลยครับ',
        ],
        FACEBOOK_VIDEO: [
            'เห็นด้วยไหมครับ คอมเมนต์คุยกันหรือแชร์ต่อได้เลย!',
            'คุณคิดยังไงกับเรื่องราวนี้ มาร่วมแลกเปลี่ยนกันในคอมเมนต์ครับ',
            'หากมีข้อมูลเพิ่มเติมหรืออยากให้ทำตอนไหนต่อ คอมเมนต์บอกได้เลยครับ',
            'แชร์คลิปนี้เก็บไว้ดูหรือส่งต่อให้เพื่อนที่สนใจได้เลยครับ',
            'เคยเจอเรื่องราวคล้ายกันไหมครับ เล่าสู่กันฟังได้นะครับ',
        ],
    };
    const enPool = {
        YOUTUBE_SHORTS: [
            'Did you know this before? Comment below!',
            'What do you think? Let’s discuss in the comments!',
            'Subscribe for more hidden stories & origins!',
            'Which mystery should we cover next?',
            'Surprising right? Drop your thoughts below!',
        ],
        YOUTUBE_LONG: [
            'What are your thoughts on this story? Comment & subscribe!',
            'Did anything surprise you here? Share in the comments!',
            'Suggest the next topic in the comments below!',
            'Subscribe for deeper breakdowns every week!',
            'Have you heard a different version of this? Let us know!',
        ],
        TIKTOK: [
            'Did you know this? Comment below 👇',
            'Fact or myth in your view? Tell us 👇',
            'Save this for later or send to a friend 👇',
            'Ever wondered why? Drop a comment 👇',
            'What should we explain next? 👇',
        ],
        INSTAGRAM_REELS: [
            'Save & share with someone who loves trivia!',
            'Did you already know this? Tell us below!',
            'Send this to a friend who would be surprised!',
            'Save this Reel so you don’t forget it!',
            'Drop your take in the comments!',
        ],
        FACEBOOK_REELS: [
            'What do you think? Comment below!',
            'Did you know this story? Share with a friend!',
            'Surprising twist or expected? Tell us below!',
            'Comment what topic you want next!',
            'Share this fun fact with friends!',
        ],
        FACEBOOK_VIDEO: [
            'Share your thoughts in the comments or pass this along!',
            'Did this surprise you? Join the discussion below!',
            'Let us know which story we should explore next!',
            'Save or share with friends interested in history & facts!',
            'What’s your perspective? Comment below!',
        ],
    };
    const pool = language === 'en' ? enPool[format] : thPool[format];
    return pool[hash % pool.length];
}
export function generateMetadataDeterministic(params) {
    const { brief, formats, templates } = params;
    const tplMap = new Map();
    for (const t of templates)
        tplMap.set(t.format, t);
    const topic = brief.topic.trim() ||
        (brief.language === 'en' ? 'New Video' : 'คลิปใหม่ล่าสุด');
    const hook = brief.hook.trim() || topic;
    const summary = brief.summary.trim() || topic;
    const keyPoints = (brief.keyPoints ?? []).map((k) => k.trim()).filter(Boolean);
    const briefCta = brief.cta.trim();
    const briefHashtags = (brief.coreHashtags ?? []).filter(Boolean);
    const timestamps = (brief.timestampsText ?? '').trim();
    const sources = (brief.sources ?? []).filter((s) => s.title || s.url);
    const sourcesBlock = sources.length > 0
        ? `${brief.language === 'en' ? '📚 Sources:' : '📚 แหล่งข้อมูลอ้างอิง:'}\n${sources
            .slice(0, 5)
            .map((s) => (s.url ? `• ${s.title}: ${s.url}` : `• ${s.title}`))
            .join('\n')}`
        : '';
    const shortSourcesLine = sources.length > 0
        ? `${brief.language === 'en' ? '📚 Ref:' : '📚 อ้างอิง:'} ${sources
            .slice(0, 2)
            .map((s) => s.title || s.url)
            .filter(Boolean)
            .join(', ')}`
        : '';
    const coverTitlePart = brief.coverHeadline?.trim() || topic;
    const coverHookPart = [
        brief.coverKicker?.trim(),
        brief.coverHeadline?.trim(),
        brief.coverSubline?.trim(),
    ]
        .filter(Boolean)
        .join(' ');
    const coverMs = Math.max(0, Number(brief.coverTimestampMs ?? 0));
    const isSynthetic = Boolean(brief.isSyntheticMedia);
    const result = {};
    const GENERIC_SEEDED_CTAS = new Set([
        'กดติดตามไว้ไม่พลาดคลิปใหม่!',
        'คิดเห็นยังไง คอมเมนต์คุยกันและฝากกด Subscribe ด้วยนะครับ',
        'เคยสงสัยไหม? คอมเมนต์หรือ Save เก็บไว้เลย 👇',
        'กด Save หรือส่งต่อให้เพื่อนได้เลย!',
        'คิดเห็นยังไง คอมเมนต์คุยกันได้เลยครับ!',
        'เห็นด้วยไหมครับ? คอมเมนต์แลกเปลี่ยนมุมมองกันได้เลย หรือแชร์ต่อให้คนใกล้ตัว!',
    ]);
    const genre = inferContentGenre(brief);
    const genreFallbackTags = deriveGenreFallbackHashtags(brief, genre);
    const isStoryLike = genre === 'HORROR_MYSTERY' || genre === 'STORY_SERIES';
    for (const format of formats) {
        const tpl = tplMap.get(format);
        const customTemplateCta = tpl?.defaultCta && !GENERIC_SEEDED_CTAS.has(tpl.defaultCta.trim())
            ? tpl.defaultCta.trim()
            : '';
        const cta = briefCta ||
            customTemplateCta ||
            pickContextualEngagementCta(topic, format, brief.language, genre, brief.episodeNumber, brief.isFinale);
        const ytCategoryId = inferYouTubeCategoryId(brief, tpl);
        const tplHashtagsBase = brief.language === 'en'
            ? (tpl?.defaultHashtags ?? []).filter((t) => !hasThaiScript(t))
            : (tpl?.defaultHashtags ?? []);
        const tplTagsBase = brief.language === 'en'
            ? (tpl?.defaultTags ?? []).filter((t) => !hasThaiScript(t))
            : (tpl?.defaultTags ?? []);
        const safeTemplateHashtags = isStoryLike
            ? tplHashtagsBase.filter((t) => !EDUCATION_TEMPLATE_HASHTAGS.has(normalizeHashtag(t).toLowerCase()))
            : tplHashtagsBase;
        const safeTemplateTags = isStoryLike
            ? tplTagsBase.filter((t) => !EDUCATION_TEMPLATE_HASHTAGS.has(normalizeHashtag(t).toLowerCase()))
            : tplTagsBase;
        const safeDescriptionFooter = tpl?.descriptionFooter &&
            !(brief.language === 'en' &&
                SEEDED_THAI_TEMPLATE_FOOTERS.has(tpl.descriptionFooter.trim()))
            ? tpl.descriptionFooter
            : '';
        if (format === 'YOUTUBE_SHORTS') {
            // Keep Shorts Title clean, high-CTR, and keyword front-loaded (<=55 chars) WITHOUT wasting
            // precious visible title characters on "#Shorts" — place #Shorts cleanly in description instead.
            const baseShortTitle = coverTitlePart.length >= 6 ? coverTitlePart : hook;
            const rawTitle = cleanNoAngleBrackets(`${tpl?.titlePrefix ?? ''}${baseShortTitle}${tpl?.titleSuffix ?? ''}`).replace(/\s*#shorts\b/gi, '').trim();
            const title = applyEpTitleFormat(rawTitle || topic, brief, 55, true);
            const parts = [];
            if (tpl?.descriptionHeader)
                parts.push(tpl.descriptionHeader);
            const epBadge = formatEpMarker(brief);
            if (brief.series?.trim() && epBadge) {
                parts.push(`${brief.series.trim()} — ${epBadge}`);
            }
            const conciseSummary = brief.storyPromise?.trim() ||
                (summary && summary !== baseShortTitle
                    ? clampString(summary, 220)
                    : hook !== baseShortTitle
                        ? clampString(hook, 160)
                        : '');
            if (conciseSummary)
                parts.push(conciseSummary);
            const shortCta = clampString(cta, 85);
            parts.push(shortCta);
            if (shortSourcesLine)
                parts.push(clampString(shortSourcesLine, 140));
            const hashLine = buildHashtagLine('YOUTUBE_SHORTS', briefHashtags, safeTemplateHashtags, ['#Shorts', ...genreFallbackTags], 4);
            if (hashLine)
                parts.push(hashLine);
            const description = truncateUtf8Bytes(cleanNoAngleBrackets(parts.filter(Boolean).join('\n')), 4950);
            const tags = buildLongTailTags({
                topic,
                coverTitlePart,
                keyPoints,
                briefHashtags: [...briefHashtags, ...genreFallbackTags],
                templateTags: safeTemplateTags,
                isShort: true,
            });
            const ytDefaultLanguage = brief.language === 'th' ? 'th' : 'en';
            const ytDetLocalizations = brief.language === 'bilingual' && hasThaiScript(`${brief.topic} ${brief.hook} ${brief.summary}`)
                ? {
                    th: {
                        title: clampString(cleanNoAngleBrackets(brief.hook || brief.topic), 56),
                        description: truncateUtf8Bytes(cleanNoAngleBrackets([brief.hook, brief.summary].filter(Boolean).join('\n\n')), 1800),
                    },
                }
                : undefined;
            result.YOUTUBE_SHORTS = {
                title,
                description,
                tags,
                categoryId: ytCategoryId,
                privacyStatus: 'public',
                madeForKids: false,
                notifySubscribers: true,
                containsSyntheticMedia: isSynthetic,
                thumbnailIndex: 0,
                defaultLanguage: ytDefaultLanguage,
                ...(ytDetLocalizations ? { localizations: ytDetLocalizations } : {}),
            };
        }
        if (format === 'YOUTUBE_LONG') {
            const seoBase = hook.length >= 12
                ? hook
                : brief.language === 'en'
                    ? `${topic} — Explained`
                    : `${topic} (สรุปเข้าใจง่าย)`;
            const rawTitle = cleanNoAngleBrackets(`${tpl?.titlePrefix ?? ''}${seoBase}${tpl?.titleSuffix ?? ''}`);
            const title = applyEpTitleFormat(rawTitle, brief, 70, true);
            const parts = [];
            if (tpl?.descriptionHeader)
                parts.push(tpl.descriptionHeader);
            const epBadgeLong = formatEpMarker(brief);
            if (brief.series?.trim() && epBadgeLong) {
                parts.push(`${brief.series.trim()} — ${epBadgeLong}`);
            }
            parts.push(hook && summary !== hook
                ? `${clampString(hook, 110)}\n${clampString(summary, 280)}`
                : clampString(summary, 300));
            if (keyPoints.length > 0 && !isStoryLike) {
                const heading = brief.language === 'en' ? '📌 Takeaways:' : '📌 สรุปประเด็นสำคัญ:';
                parts.push(`${heading}\n${keyPoints
                    .slice(0, 4)
                    .map((p) => `• ${clampString(p, 80)}`)
                    .join('\n')}`);
            }
            if (timestamps) {
                const tsHead = brief.language === 'en' ? '⏱️ Chapters:' : '⏱️ Chapters:';
                parts.push(`${tsHead}\n${timestamps}`);
            }
            parts.push(`💬 ${cta}`);
            if (sourcesBlock)
                parts.push(sourcesBlock);
            if (safeDescriptionFooter)
                parts.push(safeDescriptionFooter);
            const hashLine = buildHashtagLine('YOUTUBE_LONG', briefHashtags, safeTemplateHashtags, genreFallbackTags, 3);
            if (hashLine)
                parts.push(hashLine);
            const description = truncateUtf8Bytes(cleanNoAngleBrackets(parts.join('\n\n')), 4950);
            const tags = buildLongTailTags({
                topic,
                coverTitlePart,
                keyPoints,
                briefHashtags: [...briefHashtags, ...genreFallbackTags],
                templateTags: safeTemplateTags,
                isShort: false,
            });
            const ytDefaultLanguageLong = brief.language === 'th' ? 'th' : 'en';
            const ytDetLongLocalizations = brief.language === 'bilingual' && hasThaiScript(`${brief.topic} ${brief.hook} ${brief.summary}`)
                ? {
                    th: {
                        title: clampString(cleanNoAngleBrackets(brief.hook || brief.topic), 75),
                        description: truncateUtf8Bytes(cleanNoAngleBrackets([brief.hook, brief.summary].filter(Boolean).join('\n\n')), 4950),
                    },
                }
                : undefined;
            result.YOUTUBE_LONG = {
                title,
                description,
                tags,
                categoryId: ytCategoryId,
                privacyStatus: 'public',
                madeForKids: false,
                notifySubscribers: true,
                containsSyntheticMedia: isSynthetic,
                thumbnailIndex: 0,
                defaultLanguage: ytDefaultLanguageLong,
                ...(ytDetLongLocalizations ? { localizations: ytDetLongLocalizations } : {}),
            };
        }
        if (format === 'TIKTOK') {
            // TikTok 2026 SEO: Line 1 (<=75 chars) front-loads searchable keyword + hook BEFORE "...more",
            // Line 2 adds engagement question/search context, Line 3 places 3-5 niche hashtags at bottom.
            const tiktokLeadRaw = brief.storyPromise?.trim() ||
                (hook && hook !== coverTitlePart ? hook : coverHookPart || topic);
            const tiktokLead = applyEpCaptionLead(tiktokLeadRaw, brief, 76);
            const tiktokCta = cta;
            const hashLine = buildHashtagLine('TIKTOK', briefHashtags, safeTemplateHashtags, genreFallbackTags, 4);
            const caption = compactShortOverlayCaption({
                rawText: `${tiktokLead}\n${clampString(tiktokCta, 95)}\n${hashLine}`,
                format: 'TIKTOK',
                maxTotalChars: 280,
                maxHashtags: 5,
                maxFirstLineChars: 78,
            });
            result.TIKTOK = {
                caption,
                privacyLevel: 'PUBLIC_TO_EVERYONE',
                allowComment: true,
                allowDuet: true,
                allowStitch: true,
                brandOrganicToggle: false,
                brandContentToggle: false,
                isAigc: isSynthetic,
                coverTimestampMs: coverMs,
            };
        }
        if (format === 'INSTAGRAM_REELS') {
            // IG Reels 2026: Line 1 <=80 chars above "...more", Line 2 DM-share/Save CTA, strictly 3-5 tags.
            const igLeadRaw = brief.storyPromise?.trim() ||
                (hook && hook !== coverTitlePart ? hook : coverHookPart || topic);
            const igLead = applyEpCaptionLead(igLeadRaw, brief, 80);
            const igCta = cta;
            const hashLine = buildHashtagLine('INSTAGRAM_REELS', briefHashtags, safeTemplateHashtags, genreFallbackTags, 4);
            const caption = compactShortOverlayCaption({
                rawText: `${igLead}\n${clampString(igCta, 85)}\n${hashLine}`,
                format: 'INSTAGRAM_REELS',
                maxTotalChars: 250,
                maxHashtags: 5,
                maxFirstLineChars: 82,
            });
            result.INSTAGRAM_REELS = {
                caption,
                shareToFeed: true,
                thumbOffsetMs: coverMs,
                isAiGenerated: isSynthetic,
            };
        }
        if (format === 'FACEBOOK_REELS') {
            // Meta FB Reels: Title (<=48 chars) and Description MUST NOT repeat each other;
            // Description opens with a relatable tease/discussion prompt + 2-4 niche tags at bottom.
            const title = applyEpTitleFormat(`${tpl?.titlePrefix ?? ''}${coverTitlePart}${tpl?.titleSuffix ?? ''}`, brief, 48, false);
            const rawFbLead = brief.storyPromise?.trim() ||
                (summary && !summary.toLowerCase().startsWith(title.toLowerCase())
                    ? summary
                    : hook && !hook.toLowerCase().startsWith(title.toLowerCase())
                        ? hook
                        : cta);
            const fbLead = rawFbLead.toLowerCase().startsWith(title.toLowerCase())
                ? cta
                : rawFbLead;
            const fbSecondLine = fbLead === cta ? '' : cta;
            const hashLine = buildHashtagLine('FACEBOOK_REELS', briefHashtags, safeTemplateHashtags, genreFallbackTags, 4);
            const description = compactShortOverlayCaption({
                rawText: [
                    clampString(fbLead, 96),
                    fbSecondLine ? clampString(fbSecondLine, 85) : '',
                    hashLine,
                ]
                    .filter(Boolean)
                    .join('\n'),
                format: 'FACEBOOK_REELS',
                maxTotalChars: 240,
                maxHashtags: 4,
                maxFirstLineChars: 100,
            });
            result.FACEBOOK_REELS = {
                title,
                description,
                isAiGenerated: isSynthetic,
            };
        }
        if (format === 'FACEBOOK_VIDEO') {
            const title = applyEpTitleFormat(`${tpl?.titlePrefix ?? ''}${hook.length >= 12 ? hook : topic}${tpl?.titleSuffix ?? ''}`, brief, 75, true);
            const parts = [];
            if (tpl?.descriptionHeader)
                parts.push(tpl.descriptionHeader);
            const epBadgeFb = formatEpMarker(brief);
            if (brief.series?.trim() && epBadgeFb) {
                parts.push(`${brief.series.trim()} — ${epBadgeFb}`);
            }
            parts.push(hook && summary !== hook
                ? `${clampString(hook, 110)}\n${clampString(summary, 280)}`
                : clampString(summary, 300));
            if (keyPoints.length > 0 && !isStoryLike) {
                parts.push(keyPoints
                    .slice(0, 4)
                    .map((p) => `• ${clampString(p, 80)}`)
                    .join('\n'));
            }
            parts.push(`💬 ${cta}`);
            if (sourcesBlock)
                parts.push(sourcesBlock);
            if (safeDescriptionFooter)
                parts.push(safeDescriptionFooter);
            const hashLine = buildHashtagLine('FACEBOOK_VIDEO', briefHashtags, safeTemplateHashtags, genreFallbackTags, 4);
            if (hashLine)
                parts.push(hashLine);
            result.FACEBOOK_VIDEO = {
                title,
                description: clampString(parts.join('\n\n'), 60000),
                isAiGenerated: isSynthetic,
            };
        }
    }
    return result;
}
function sanitizeAiPlatformMetadata(raw, fallback, formats, brief) {
    const out = { ...fallback };
    for (const format of formats) {
        const candidate = raw[format];
        if (!candidate || typeof candidate !== 'object')
            continue;
        const obj = candidate;
        if (format === 'YOUTUBE_SHORTS' || format === 'YOUTUBE_LONG') {
            const base = (fallback[format] ?? {
                title: '',
                description: '',
                tags: [],
                categoryId: '22',
                privacyStatus: 'public',
                madeForKids: false,
                notifySubscribers: true,
            });
            const rawYtTitle = cleanNoAngleBrackets(String(obj.title || base.title)).replace(format === 'YOUTUBE_SHORTS' ? /\s*#shorts\b/gi : /$^/, '');
            const title = brief?.episodeNumber
                ? applyEpTitleFormat(rawYtTitle, brief, format === 'YOUTUBE_SHORTS' ? 56 : 75, format === 'YOUTUBE_LONG')
                : clampString(rawYtTitle, format === 'YOUTUBE_SHORTS' ? 56 : 75);
            // Thai characters occupy 3 UTF-8 bytes each; 1800 bytes (~550 Thai chars) prevents mid-sentence truncation on Shorts!
            const rawDesc = sanitizeCaptionForFormat(cleanNoAngleBrackets(String(obj.description || base.description)), format, format === 'YOUTUBE_SHORTS' ? 5 : 4);
            const finalShortsDesc = format === 'YOUTUBE_SHORTS' && !/#shorts\b/i.test(rawDesc)
                ? `${rawDesc}\n#Shorts`
                : rawDesc;
            const description = truncateUtf8Bytes(finalShortsDesc, format === 'YOUTUBE_SHORTS' ? 1800 : 4950);
            const rawTags = Array.isArray(obj.tags)
                ? obj.tags.map(String)
                : base.tags;
            const tags = packYouTubeTags(rawTags);
            const categoryId = typeof obj.categoryId === 'string' && /^\d{1,2}$/.test(obj.categoryId.trim())
                ? obj.categoryId.trim()
                : base.categoryId;
            const defaultLanguage = base.defaultLanguage ?? (brief?.language === 'th' ? 'th' : 'en');
            const rawLocObj = obj.localizations && typeof obj.localizations === 'object'
                ? obj.localizations
                : null;
            const aiThEntry = rawLocObj?.th && typeof rawLocObj.th === 'object'
                ? rawLocObj.th
                : null;
            const aiThTitle = aiThEntry
                ? clampString(cleanNoAngleBrackets(String(aiThEntry.title || '')), format === 'YOUTUBE_SHORTS' ? 56 : 75)
                : '';
            const aiThDesc = aiThEntry
                ? truncateUtf8Bytes(cleanNoAngleBrackets(String(aiThEntry.description || '')), format === 'YOUTUBE_SHORTS' ? 1800 : 4950)
                : '';
            const localizations = aiThTitle && aiThDesc
                ? { th: { title: aiThTitle, description: aiThDesc } }
                : brief?.language === 'bilingual' &&
                    hasThaiScript(`${brief.topic} ${brief.hook} ${brief.summary}`)
                    ? {
                        th: {
                            title: clampString(cleanNoAngleBrackets(brief.hook || brief.topic), format === 'YOUTUBE_SHORTS' ? 56 : 75),
                            description: truncateUtf8Bytes(cleanNoAngleBrackets([brief.hook, brief.summary].filter(Boolean).join('\n\n')), format === 'YOUTUBE_SHORTS' ? 1800 : 4950),
                        },
                    }
                    : base.localizations;
            out[format] = {
                ...base,
                title,
                description,
                tags,
                categoryId,
                defaultLanguage,
                ...(localizations ? { localizations } : {}),
            };
        }
        if (format === 'TIKTOK' && fallback.TIKTOK) {
            const base = fallback.TIKTOK;
            const caption = compactShortOverlayCaption({
                rawText: String(obj.caption || base.caption),
                format: 'TIKTOK',
                maxTotalChars: 300,
                maxHashtags: 5,
                maxFirstLineChars: 80,
            });
            out.TIKTOK = { ...base, caption };
        }
        if (format === 'INSTAGRAM_REELS' && fallback.INSTAGRAM_REELS) {
            const base = fallback.INSTAGRAM_REELS;
            const caption = compactShortOverlayCaption({
                rawText: String(obj.caption || base.caption),
                format: 'INSTAGRAM_REELS',
                maxTotalChars: 260,
                maxHashtags: 5,
                maxFirstLineChars: 85,
            });
            out.INSTAGRAM_REELS = { ...base, caption };
        }
        if (format === 'FACEBOOK_REELS' && fallback.FACEBOOK_REELS) {
            const base = fallback.FACEBOOK_REELS;
            const fbTitle = brief?.episodeNumber
                ? applyEpTitleFormat(String(obj.title || base.title), brief, 50, false)
                : clampString(String(obj.title || base.title), 50);
            let fbDesc = compactShortOverlayCaption({
                rawText: String(obj.description || base.description),
                format: 'FACEBOOK_REELS',
                maxTotalChars: 240,
                maxHashtags: 4,
                maxFirstLineChars: 105,
            });
            if (fbTitle.length >= 8 && fbDesc.toLowerCase().startsWith(fbTitle.toLowerCase())) {
                fbDesc = base.description;
            }
            out.FACEBOOK_REELS = {
                ...base,
                title: fbTitle,
                description: fbDesc,
            };
        }
        if (format === 'FACEBOOK_VIDEO' && fallback.FACEBOOK_VIDEO) {
            const base = fallback.FACEBOOK_VIDEO;
            out.FACEBOOK_VIDEO = {
                ...base,
                title: brief?.episodeNumber
                    ? applyEpTitleFormat(String(obj.title || base.title), brief, 85, true)
                    : clampString(String(obj.title || base.title), 85),
                description: clampString(sanitizeCaptionForFormat(String(obj.description || base.description), 'FACEBOOK_VIDEO', 4), 60000),
            };
        }
    }
    return out;
}
const GEMINI_MODEL_COOLDOWN_MS = 5 * 60_000;
const geminiModelCooldownUntil = new Map();
export function clearGeminiModelCooldownsForTest() {
    geminiModelCooldownUntil.clear();
}
const FORMAT_PROMPT_RULES = {
    YOUTUBE_SHORTS: '- YOUTUBE_SHORTS: { "title": "CLEAN <=52 chars WITHOUT #Shorts in title; front-load primary searchable keyword in first 35-40 chars + curiosity hook; complement cover text; NO < or >", "description": "2-3 concise lines (150-380 chars total): Line 1 primary keyword + crisp non-spoiler context; Line 2 episode-specific comment/Subscribe prompt; Line 3 #Shorts + 2-4 niche hashtags", "tags": ["8-12 real long-tail search queries in the MANDATORY OUTPUT LANGUAGE, <=500 chars total"] }',
    YOUTUBE_LONG: '- YOUTUBE_LONG: { "title": "<=68 chars front-loaded search SEO phrase + curiosity gap, NO < or >", "description": "Line 1-2 (<=140 chars) primary keyword + compelling hook before \'...more\' + concise summary + Takeaways/Chapters (if applicable) + Sources (if provided) + Subscribe/discussion CTA + 3 niche hashtags", "tags": ["10-15 real search phrases in the MANDATORY OUTPUT LANGUAGE, <=500 chars total"] }',
    TIKTOK: '- TIKTOK: { "caption": "3 clean lines (120-280 chars total): Line 1 (STRICT <=75 chars, NO hashtags): exact-match TikTok Search keyword + hook visible BEFORE \'...more\'; Line 2 (<=105 chars): natural conversational long-tail search context + provocative comment question; Line 3: 3-5 niche search hashtags (NO #fyp, NO #Shorts)" }',
    INSTAGRAM_REELS: '- INSTAGRAM_REELS: { "caption": "3 clean lines (110-250 chars total): Line 1 (STRICT <=80 chars, NO hashtags): scroll-stopping hook + core keyword before \'...more\'; Line 2 (<=95 chars): DM-Share or Save CTA (IG\'s top 2026 signal: e.g. send to a friend / save for EP.2); Line 3: STRICTLY 3-5 specific niche hashtags (Meta 2026 5-tag cap; NO \'.\\n.\\n\' dot spacers)" }',
    FACEBOOK_REELS: '- FACEBOOK_REELS: { "title": "ULTRA-CRISP <=46 chars (1 punchy curiosity headline)", "description": "3 clean lines (100-230 chars total, MUST NOT repeat title verbatim!): Line 1 (<=95 chars): relatable angle or intriguing question that sparks comments & shares; Line 2 (<=75 chars): discussion/tag-a-friend CTA; Line 3: 2-4 targeted community/niche hashtags" }',
    FACEBOOK_VIDEO: '- FACEBOOK_VIDEO: { "title": "<=72 chars compelling headline", "description": "First 2 lines (<=125 chars) intriguing hook before \'See more\' + concise context + Sources (if any) + Comment/Share CTA + 2-4 niche hashtags" }',
};
function buildLanguageDirective(language) {
    if (language === 'en') {
        return `- MANDATORY OUTPUT LANGUAGE — ENGLISH ONLY: Write EVERY title, description, caption, CTA, tag, and hashtag 100% in natural, idiomatic English — EVEN IF the input topic, hook, summary, visual summary, or transcript is written in Thai. Translate/adapt Thai concepts naturally into compelling English. NEVER output Thai characters, Thai hashtags, or Thai punctuation.`;
    }
    if (language === 'bilingual') {
        return `- MANDATORY OUTPUT LANGUAGE — BILINGUAL (THAI + ENGLISH): Combine Thai and English naturally so both Thai and international viewers engage. Format titles with a punchy Thai hook + concise English keyword/phrase (or vice versa within the character limit), write descriptions/captions with a clean Thai line followed by a crisp English line (keeping Line 1 strictly within the above-the-fold limit), and include balanced Thai + English search tags/hashtags.`;
    }
    return `- MANDATORY OUTPUT LANGUAGE — THAI (ภาษาไทย): Write EVERY title, description, caption, and CTA in natural, conversational Thai — EVEN IF the video speech, transcript, filename, or brief is in English. Translate/adapt English concepts smoothly into engaging Thai (globally known proper nouns/brands like Minecraft, AI, YouTube may remain in English). Prefer Thai niche hashtags alongside at most 1-2 relevant global English tags if natural.`;
}
export async function generateMetadataWithAI(params) {
    const deterministic = generateMetadataDeterministic({
        brief: params.brief,
        formats: params.formats,
        templates: params.templates,
        probe: params.probe,
    });
    const { settings } = params;
    if (settings.aiProvider === 'NONE' || !settings.aiApiKey) {
        return { metadata: deterministic, engineUsed: 'DETERMINISTIC' };
    }
    const detectedGenre = inferContentGenre(params.brief);
    const epBadge = formatEpMarker(params.brief);
    const nextEpNumber = Number.isInteger(params.brief.episodeNumber) && (params.brief.episodeNumber ?? 0) >= 1
        ? params.brief.episodeNumber + 1
        : null;
    const epDirective = epBadge
        ? params.brief.isFinale
            ? `- EPISODIC SERIES RULE (${epBadge} — FINALE / ตอนจบ): Front-load the curiosity hook FIRST and include "${epBadge}" cleanly in every title / TikTok & IG Line 1 (never bury the hook behind a long series prefix). Because this is the FINALE, NEVER tell viewers to wait for a next EP — instead invite new viewers to binge from EP.1 on the channel and comment on the ending!`
            : `- EPISODIC SERIES RULE (${epBadge}): Front-load the curiosity hook FIRST and include "${epBadge}" cleanly (e.g. "Hook | ${epBadge}" on Shorts/Reels, or "${epBadge} Hook" on TikTok/IG Line 1 — never bury the hook behind a long series prefix and never duplicate "${epBadge}"). Point the binge CTA to **EP.${nextEpNumber}** specifically (NEVER hardcode the wrong EP number!).`
        : '';
    const noSpoilerDirective = detectedGenre === 'HORROR_MYSTERY' || detectedGenre === 'STORY_SERIES'
        ? '- CRITICAL NO-SPOILER RULE (Story/Horror/Series): NEVER reveal the final plot twist, ending answer, or cliffhanger punchline inside ANY title, caption, or description! Build tension around the setup/rule/mystery so viewers MUST watch to the final second and comment theories for the next episode.'
        : '- Curiosity Gap & Value Rule: Open a crisp curiosity gap or tangible takeaway without repeating the exact first spoken sentence verbatim.';
    const prompt = `You are a top Thai & global social video strategist (2026 Social SEO + Multi-Platform Algorithm Optimization).
Write distinct, high-CTR, algorithm-native metadata tailored separately for each requested platform key: ${params.formats.join(', ')}.
Never copy-paste the exact same title or caption across platforms. Each platform has different truncation points and ranking signals:

Input Master Brief:
- Detected Genre: ${detectedGenre}${params.brief.series ? `\n- Series Name: ${params.brief.series}` : ''}${epBadge ? `\n- Episode Number: ${epBadge}` : ''}
- Topic: ${params.brief.topic}
- Hook: ${params.brief.hook}${params.brief.storyPromise ? `\n- Story Promise (Mystery Question): ${params.brief.storyPromise}` : ''}
- Summary: ${params.brief.summary}
- Key points: ${params.brief.keyPoints.join(' | ')}
- CTA: ${params.brief.cta}
- Seed Hashtags: ${params.brief.coreHashtags.join(' ')}
- Target Output Language: ${params.brief.language === 'en' ? 'English (en)' : params.brief.language === 'bilingual' ? 'Bilingual Thai + English (bilingual)' : 'Thai (th)'}
- Tone: ${params.brief.tone}
- Video Duration: ${params.probe?.durationSec ?? 0}s${params.brief.timestampsText
        ? `\n- Chapters/Timestamps:\n${params.brief.timestampsText}`
        : ''}${params.brief.coverHeadline
        ? `\n- Cover Artwork Text (Complement this—do NOT duplicate verbatim): ${[params.brief.coverKicker, params.brief.coverHeadline, params.brief.coverSubline].filter(Boolean).join(' | ')}`
        : ''}${params.brief.visualSummary
        ? `\n- Observed Visuals in Video:\n${params.brief.visualSummary.slice(0, 1200)}`
        : ''}${params.brief.transcriptText
        ? `\n- Full Video Script / Transcript (context only; remember No-Spoiler rule):\n${params.brief.transcriptText.slice(0, 2500)}`
        : ''}${params.brief.sources?.length
        ? `\n- Sources (cite cleanly on YouTube/Facebook long descriptions if relevant):\n${params.brief.sources.map((s) => `${s.title} (${s.url})`).join('\n')}`
        : ''}

Strict 2026 Platform SEO, Above-the-Fold & Algorithm Rules:
${buildLanguageDirective(params.brief.language)}
${noSpoilerDirective}${epDirective ? `\n${epDirective}` : ''}
- Anti-Slop Originality Rule: NEVER reuse generic boilerplate CTAs (like "กดติดตามไว้ไม่พลาดคลิปใหม่!"). Craft a distinct, episode-specific question or action aligned to each platform's #1 engagement driver.
- Universal Hashtag Rule: Use 3 to 5 hyper-relevant niche/series/topic hashtags (2 to 4 on Facebook) placed STRICTLY on the final line (NEVER in Line 1 above "...more"). NEVER use generic spam tags (#fyp, #foryou, #viral, #trending, #reels, #คลิปสั้น, #TikTokThailand). NEVER leak platform tags across platforms (e.g., never put #Shorts on TikTok/IG/FB). NEVER force #สาระน่ารู้ onto horror/story/fiction episodes!
${params.formats.map((fmt) => FORMAT_PROMPT_RULES[fmt]).join('\n')}${params.brief.language === 'bilingual' &&
        (params.formats.includes('YOUTUBE_LONG') || params.formats.includes('YOUTUBE_SHORTS'))
        ? '\n- BILINGUAL YOUTUBE LOCALIZATION RULE: Inside YOUTUBE_LONG / YOUTUBE_SHORTS, write primary "title" and "description" in clean natural English (for international viewers), AND also include `"localizations": { "th": { "title": "<Thai title <=68 chars>", "description": "<concise Thai description matching this video>" } }` so Thai viewers see Thai automatically.'
        : ''}

Return ONLY a valid raw JSON object containing the exact requested keys from [${params.formats.join(', ')}].`;
    try {
        let rawText = '';
        if (settings.aiProvider === 'GEMINI') {
            const apiKeys = settings.aiApiKey
                .split(/[\r\n,]+/)
                .map((k) => k.trim())
                .filter(Boolean);
            const preferredRaw = settings.aiModel?.trim() || '';
            const retiredOrPhantom = /^(?:gemini-2\.5-|gemini-3\.[67]-|gemini-3\.1-flash-lite$)/i;
            const preferredModel = preferredRaw && !retiredOrPhantom.test(preferredRaw) ? preferredRaw : '';
            const allModels = dedupeStrings([
                preferredModel,
                'gemini-3.5-flash-lite',
                'gemini-3.8-flash',
                'gemini-3.5-flash',
                'gemini-3-flash-preview',
                'gemini-3.1-flash-lite-preview',
            ]);
            const nowMs = Date.now();
            const healthyModels = allModels.filter((m) => (geminiModelCooldownUntil.get(m) ?? 0) <= nowMs);
            const candidateModels = healthyModels.length > 0 ? healthyModels : allModels;
            const thinkingForModel = (modelName) => {
                if (/^gemini-3(?:\.\d+)?-flash-lite/i.test(modelName)) {
                    return { thinkingConfig: { thinkingLevel: 'MINIMAL' } };
                }
                if (/^gemini-3(?:\.\d+)?-/i.test(modelName)) {
                    return { thinkingConfig: { thinkingLevel: 'LOW' } };
                }
                if (/^gemini-2\.5-flash/i.test(modelName)) {
                    return { thinkingConfig: { thinkingBudget: 0 } };
                }
                return {};
            };
            let lastErr = null;
            outer: for (const model of candidateModels) {
                for (const key of apiKeys) {
                    try {
                        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
                        const res = await fetch(url, {
                            method: 'POST',
                            signal: AbortSignal.timeout(15_000),
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                contents: [{ parts: [{ text: prompt }] }],
                                generationConfig: {
                                    responseMimeType: 'application/json',
                                    temperature: 0.45,
                                    ...thinkingForModel(model),
                                },
                            }),
                        });
                        if (res.ok) {
                            geminiModelCooldownUntil.delete(model);
                            const data = (await res.json());
                            rawText =
                                data.candidates?.[0]?.content?.parts
                                    ?.filter((p) => p && !p.thought && typeof p.text === 'string')
                                    .map((p) => p.text)
                                    .join('') ?? '';
                            if (rawText)
                                break outer;
                        }
                        else {
                            const errBody = await res.text();
                            lastErr = new Error(`Gemini HTTP ${res.status} (${model}): ${errBody}`);
                            if (res.status === 400 && /API key/i.test(errBody)) {
                                continue;
                            }
                            // Model-level errors (overloaded/deprecated/unsupported) won't be fixed by rotating keys -> cooldown & skip to next model
                            if (res.status === 400 || res.status === 404 || res.status === 503 || res.status >= 500) {
                                geminiModelCooldownUntil.set(model, Date.now() + GEMINI_MODEL_COOLDOWN_MS);
                                continue outer;
                            }
                        }
                    }
                    catch (fetchErr) {
                        lastErr = fetchErr instanceof Error ? fetchErr : new Error(String(fetchErr));
                        // Timeout / transient network error on this model -> cooldown & move to next model quickly
                        geminiModelCooldownUntil.set(model, Date.now() + GEMINI_MODEL_COOLDOWN_MS);
                        continue outer;
                    }
                }
            }
            if (!rawText) {
                throw lastErr ?? new Error('Gemini API did not return generated text');
            }
        }
        else if (settings.aiProvider === 'OPENAI') {
            const base = (settings.aiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
            const model = settings.aiModel || 'gpt-4o-mini';
            const res = await fetch(`${base}/chat/completions`, {
                method: 'POST',
                signal: AbortSignal.timeout(15_000),
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${settings.aiApiKey}`,
                },
                body: JSON.stringify({
                    model,
                    response_format: { type: 'json_object' },
                    messages: [
                        {
                            role: 'system',
                            content: 'Return strictly valid JSON object without markdown wrappers.',
                        },
                        { role: 'user', content: prompt },
                    ],
                    temperature: 0.7,
                }),
            });
            if (!res.ok) {
                throw new Error(`OpenAI HTTP ${res.status}: ${await res.text()}`);
            }
            const data = (await res.json());
            rawText = data.choices?.[0]?.message?.content ?? '';
        }
        const cleanedJson = rawText
            .replace(/^```json\s*/i, '')
            .replace(/^```\s*/i, '')
            .replace(/```$/i, '')
            .trim();
        const parsed = JSON.parse(cleanedJson);
        const sanitized = sanitizeAiPlatformMetadata(parsed, deterministic, params.formats, params.brief);
        return {
            metadata: sanitized,
            engineUsed: settings.aiProvider === 'GEMINI' ? 'AI_GEMINI' : 'AI_OPENAI',
        };
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
            metadata: deterministic,
            engineUsed: 'DETERMINISTIC',
            warning: `AI Generator fallback to Smart Rule Engine (${msg})`,
        };
    }
}
//# sourceMappingURL=metadata-engine.js.map