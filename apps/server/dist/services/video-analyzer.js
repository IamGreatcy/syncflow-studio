import { extractVideoAnalysisPayload } from './media.js';
const VALID_TONES = new Set([
    'FRIENDLY',
    'EDUCATIONAL',
    'ENTERTAINING',
    'PROFESSIONAL',
    'URGENT_HOOK',
    'STORY',
]);
function normalizeFilenameStem(name) {
    return name
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}
export function isFilenamePlaceholderTopic(topic, originalFilename) {
    const trimmed = (topic ?? '').trim();
    if (!trimmed)
        return true;
    if (originalFilename) {
        const stem = normalizeFilenameStem(originalFilename);
        const topicNorm = normalizeFilenameStem(trimmed);
        if (stem && topicNorm === stem) {
            return true;
        }
    }
    // Generic numeric / camera / editor export names without real descriptive words
    if (/^\d[\d\s()_.-]*$/.test(trimmed)) {
        return true;
    }
    if (!/[\u0E00-\u0E7F]{3,}/.test(trimmed) &&
        /^(?:img|vid|mov|clip|video|export|final|untitled|synccut|project|draft|screen|recording)[_\s-]*[\d\w\s().-]{0,20}$/i.test(trimmed) &&
        trimmed.split(/\s+/).length <= 3) {
        return true;
    }
    return false;
}
export function mergeBriefWithVideoAnalysis(brief, analysis, originalFilename, options) {
    const topicWasPlaceholder = isFilenamePlaceholderTopic(brief.topic, originalFilename);
    const hookWasPlaceholder = isFilenamePlaceholderTopic(brief.hook, originalFilename);
    const summaryWasEmpty = isFilenamePlaceholderTopic(brief.summary, originalFilename);
    const mergedTopic = topicWasPlaceholder
        ? analysis.topic || brief.topic
        : brief.topic;
    const mergedHook = hookWasPlaceholder
        ? analysis.hook || mergedTopic || brief.hook
        : brief.hook;
    const mergedSummary = summaryWasEmpty
        ? analysis.summary || brief.summary
        : brief.summary;
    return {
        ...brief,
        topic: mergedTopic,
        hook: mergedHook,
        summary: mergedSummary,
        visualSummary: brief.visualSummary?.trim() || analysis.visualSummary || undefined,
        transcriptText: brief.transcriptText?.trim() || analysis.transcriptText || undefined,
        keyPoints: brief.keyPoints && brief.keyPoints.length > 0
            ? brief.keyPoints
            : analysis.keyPoints,
        coreHashtags: brief.coreHashtags && brief.coreHashtags.length > 0
            ? brief.coreHashtags
            : analysis.suggestedHashtags,
        language: options?.preserveLanguage
            ? brief.language
            : topicWasPlaceholder && summaryWasEmpty
                ? analysis.detectedLanguage
                : brief.language,
        tone: topicWasPlaceholder &&
            summaryWasEmpty &&
            brief.tone === 'FRIENDLY' &&
            analysis.tone
            ? analysis.tone
            : brief.tone,
        isSyntheticMedia: typeof brief.isSyntheticMedia === 'boolean'
            ? brief.isSyntheticMedia
            : analysis.isSyntheticMedia,
    };
}
function dedupeStrings(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
        const clean = item.trim();
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}
function normalizeHashtagList(raw) {
    if (!Array.isArray(raw))
        return [];
    return dedupeStrings(raw
        .filter((x) => typeof x === 'string')
        .map((tag) => {
        const cleaned = tag.trim().replace(/\s+/g, '');
        if (!cleaned)
            return '';
        return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
    })
        .filter((t) => t.length > 1)).slice(0, 6);
}
function parseAnalysisJson(params) {
    const cleaned = params.rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
    const parsed = JSON.parse(cleaned);
    const topic = String(parsed.topic ?? '').trim();
    const summary = String(parsed.summary ?? '').trim();
    const visualSummary = String(parsed.visualSummary ?? '').trim();
    if (!topic && !summary && !visualSummary) {
        return null;
    }
    const rawLang = String(parsed.detectedLanguage ?? '').toLowerCase();
    const detectedLanguage = rawLang === 'en' || rawLang === 'th' || rawLang === 'bilingual'
        ? rawLang
        : params.fallbackLanguage;
    const rawTone = String(parsed.tone ?? '').toUpperCase();
    const tone = VALID_TONES.has(rawTone) ? rawTone : 'FRIENDLY';
    const keyPoints = Array.isArray(parsed.keyPoints)
        ? parsed.keyPoints
            .filter((x) => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim())
            .slice(0, 5)
        : [];
    return {
        analyzedAt: new Date().toISOString(),
        model: params.model,
        frameCount: params.frameCount,
        hasAudio: params.hasAudio,
        detectedLanguage,
        topic: topic || summary.slice(0, 80),
        hook: String(parsed.hook ?? '').trim() || topic || summary.slice(0, 80),
        summary: summary || visualSummary || topic,
        visualSummary: visualSummary || summary,
        keyPoints,
        transcriptText: String(parsed.transcriptText ?? '').trim(),
        tone,
        suggestedHashtags: normalizeHashtagList(parsed.suggestedHashtags),
        isSyntheticMedia: typeof parsed.isSyntheticMedia === 'boolean'
            ? parsed.isSyntheticMedia
            : true,
        visualStyleHint: typeof parsed.visualStyleHint === 'string' &&
            parsed.visualStyleHint.trim()
            ? parsed.visualStyleHint.trim()
            : undefined,
    };
}
export async function analyzeVideoContentWithAI(params) {
    const { settings } = params;
    if (settings.aiProvider === 'NONE' || !settings.aiApiKey) {
        return null;
    }
    const extracted = await extractVideoAnalysisPayload({
        filePath: params.filePath,
        probe: params.probe,
        coverPath: params.coverPath,
        maxAudioSec: 180,
    });
    if (extracted.frames.length === 0 && !extracted.audio) {
        return null;
    }
    const fallbackLang = params.hintLanguage ?? 'th';
    const targetOutputLang = params.outputLanguage;
    const outputLangRule = targetOutputLang
        ? `\n- Target language for topic, hook, summary, keyPoints, and suggestedHashtags: ${targetOutputLang === 'en' ? 'ENGLISH ONLY (translate/summarize in natural English)' : targetOutputLang === 'bilingual' ? 'BILINGUAL THAI + ENGLISH' : 'THAI (ภาษาไทย) (translate/summarize in natural Thai)'} — while still transcribing transcriptText verbatim in the original spoken language and setting detectedLanguage to the language actually spoken in the video.`
        : '';
    const prompt = `You are analyzing a real video clip from its chronological video frames${extracted.audio ? ' and its audio track' : ''}.
Ignore any cryptic filename (e.g. "1213 (1).mp4"). Base your understanding strictly on what is SEEN across the frames and HEARD in the audio.

Video info:
- Duration: ${Math.round(params.probe.durationSec)}s (${params.probe.width}x${params.probe.height})
- Audio present in prompt: ${extracted.audio ? 'YES (listen for spoken words, narration, language, and sound cues)' : 'NO (silent video — analyze visually)'}
- Default fallback language if silent/no speech: ${fallbackLang}${outputLangRule}

Tasks:
1. Watch every frame in chronological order to identify characters/subjects, setting, visual style, action/story progression, and any visible text or cover headline.
2. ${extracted.audio ? 'Listen to the audio track and transcribe spoken dialogue/narration accurately into transcriptText. Identify detectedLanguage ("th", "en", or "bilingual") from the actual spoken language; if music/SFX only with no speech, use the fallback language.' : 'Since there is no spoken audio, set transcriptText to "" and set detectedLanguage to the fallback language.'}
3. Write an accurate, engaging, NON-SPOILER topic and hook grounded strictly in what actually happens in this video.
4. Determine isSyntheticMedia: true ONLY if photorealistic AI-generated or deepfake characters/scenes; false for authentic real-life footage, screen recordings, or clearly stylized cartoon/2D/voxel/stickman animation.

Return ONLY valid raw JSON matching this schema:
{
  "detectedLanguage": "th" | "en" | "bilingual",
  "topic": "concise accurate clip title (<= 80 chars, no clickbait lies)",
  "hook": "compelling opening curiosity hook matching the clip content (<= 100 chars)",
  "summary": "2-3 sentence summary of what actually happens without spoiling the ending",
  "visualSummary": "concise factual description of scenes, subjects, costumes, setting, and mood observed in the frames",
  "transcriptText": "verbatim spoken narration/dialogue from audio, or empty string if none",
  "keyPoints": ["2 to 4 key moments or factual takeaways observed"],
  "tone": "FRIENDLY" | "STORY" | "EDUCATIONAL" | "ENTERTAINING" | "PROFESSIONAL" | "URGENT_HOOK",
  "suggestedHashtags": ["#tag1", "#tag2", "#tag3", "#tag4"],
  "isSyntheticMedia": true | false,
  "visualStyleHint": "live-action | cinematic-ai | 3d-animation | voxel | cartoon | screen-recording"
}`;
    try {
        if (settings.aiProvider === 'GEMINI') {
            const apiKeys = settings.aiApiKey
                .split(/[\r\n,]+/)
                .map((k) => k.trim())
                .filter(Boolean);
            const preferredRaw = settings.aiModel?.trim() || '';
            const retiredOrPhantom = /^(?:gemini-2\.5-|gemini-3\.[67]-|gemini-3\.1-flash-lite$)/i;
            const preferredModel = preferredRaw && !retiredOrPhantom.test(preferredRaw)
                ? preferredRaw
                : '';
            const candidateModels = dedupeStrings([
                preferredModel,
                'gemini-3.5-flash-lite',
                'gemini-3.8-flash',
                'gemini-3.5-flash',
                'gemini-3-flash-preview',
                'gemini-3.1-flash-lite-preview',
            ]);
            const parts = [{ text: prompt }];
            for (const frame of extracted.frames) {
                parts.push({
                    text: frame.isCover
                        ? '[Cover Artwork]'
                        : `[Frame at ${frame.timestampSec}s]`,
                });
                parts.push({
                    inline_data: {
                        mime_type: frame.mimeType,
                        data: frame.base64,
                    },
                });
            }
            if (extracted.audio) {
                parts.push({
                    text: `[Audio Track (${extracted.audio.durationSec}s)]`,
                });
                parts.push({
                    inline_data: {
                        mime_type: extracted.audio.mimeType,
                        data: extracted.audio.base64,
                    },
                });
            }
            const thinkingForModel = (modelName) => {
                if (/^gemini-3(?:\.\d+)?-flash-lite/i.test(modelName)) {
                    return { thinkingConfig: { thinkingLevel: 'MINIMAL' } };
                }
                if (/^gemini-3(?:\.\d+)?-/i.test(modelName)) {
                    return { thinkingConfig: { thinkingLevel: 'LOW' } };
                }
                return {};
            };
            for (const model of candidateModels) {
                for (const key of apiKeys) {
                    try {
                        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
                        const res = await fetch(url, {
                            method: 'POST',
                            signal: AbortSignal.timeout(25_000),
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                contents: [{ parts }],
                                generationConfig: {
                                    responseMimeType: 'application/json',
                                    temperature: 0.25,
                                    ...thinkingForModel(model),
                                },
                            }),
                        });
                        if (res.ok) {
                            const data = (await res.json());
                            const rawText = data.candidates?.[0]?.content?.parts
                                ?.filter((p) => p && !p.thought && typeof p.text === 'string')
                                .map((p) => p.text)
                                .join('') ?? '';
                            if (rawText) {
                                const parsed = parseAnalysisJson({
                                    rawText,
                                    model,
                                    frameCount: extracted.frames.length,
                                    hasAudio: Boolean(extracted.audio),
                                    fallbackLanguage: fallbackLang,
                                });
                                if (parsed)
                                    return parsed;
                            }
                        }
                        else {
                            const errBody = await res.text();
                            if (res.status === 400 && /API key/i.test(errBody)) {
                                continue;
                            }
                            if (res.status === 400 ||
                                res.status === 404 ||
                                res.status === 503 ||
                                res.status >= 500) {
                                break;
                            }
                        }
                    }
                    catch {
                        break;
                    }
                }
            }
            return null;
        }
        if (settings.aiProvider === 'OPENAI') {
            const base = (settings.aiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
            const model = settings.aiModel || 'gpt-4o-mini';
            const content = [{ type: 'text', text: prompt }];
            for (const frame of extracted.frames) {
                content.push({
                    type: 'image_url',
                    image_url: {
                        url: `data:${frame.mimeType};base64,${frame.base64}`,
                        detail: 'low',
                    },
                });
            }
            const res = await fetch(`${base}/chat/completions`, {
                method: 'POST',
                signal: AbortSignal.timeout(25_000),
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
                        { role: 'user', content },
                    ],
                    temperature: 0.25,
                }),
            });
            if (!res.ok)
                return null;
            const data = (await res.json());
            const rawText = data.choices?.[0]?.message?.content ?? '';
            if (!rawText)
                return null;
            return parseAnalysisJson({
                rawText,
                model,
                frameCount: extracted.frames.length,
                hasAudio: Boolean(extracted.audio),
                fallbackLanguage: fallbackLang,
            });
        }
    }
    catch {
        return null;
    }
    return null;
}
//# sourceMappingURL=video-analyzer.js.map