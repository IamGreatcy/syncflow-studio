import type { ContentFormat, MediaProbeInfo, Orientation, Platform, PlatformCopyInsight, ValidationIssue } from './types.js';
export interface PlatformCopyGuide {
    format: ContentFormat;
    primarySignalTh: string;
    titleVisibleChars: number | null;
    firstLineFoldChars: number;
    recommendedTotalChars: number;
    minHashtags: number;
    maxRecommendedHashtags: number;
    formulaTh: string;
}
export declare const PLATFORM_COPY_GUIDES: Record<ContentFormat, PlatformCopyGuide>;
export interface FormatSpec {
    format: ContentFormat;
    platform: Platform;
    labelTh: string;
    labelEn: string;
    minDurationSec: number;
    maxDurationSec: number;
    maxFileSizeBytes: number;
    maxTitleChars: number | null;
    maxCaptionChars: number | null;
    maxDescriptionBytes: number | null;
    maxHashtags: number | null;
    maxMentions: number | null;
    maxTagsTotalChars: number | null;
    nativeScheduleWindowMinMin: number | null;
    nativeScheduleWindowMaxDays: number | null;
    preferredAspect: '9:16' | '16:9' | 'ANY';
}
export declare const PLATFORM_LIMITS: Record<ContentFormat, FormatSpec>;
export declare const STYLIZED_ANIMATION_VISUAL_STYLES: Set<string>;
/**
 * Per 2025-2026 YouTube Altered/Synthetic, TikTok AIGC, and Meta AI Info rules:
 * Clearly stylized/cartoon/2D animation is exempt from realistic-AI disclosure labels,
 * whereas photorealistic or unspecified synthetic media requires disclosure.
 */
export declare function requiresRealisticAiDisclosure(visualStyle?: string | null, fallback?: boolean): boolean;
export declare function formatToPlatform(format: ContentFormat): Platform;
export declare function utf8ByteLength(text: string): number;
export declare function truncateUtf8Bytes(text: string, maxBytes: number): string;
/**
 * YouTube API counts total tag characters including commas separating tags,
 * and quotes around any tag containing spaces.
 */
export declare function calculateYouTubeTagsLength(tags: string[]): number;
export declare function extractHashtags(text: string): string[];
export declare function extractMentions(text: string): string[];
export declare function detectOrientation(width: number, height: number, rotation?: number): Orientation;
export declare function detectRecommendedFormats(probe: MediaProbeInfo): {
    orientation: Orientation;
    clipCategory: 'SHORT' | 'LONG';
    recommendedFormats: ContentFormat[];
};
export declare function validateVideoCompatibility(format: ContentFormat, probe: MediaProbeInfo): ValidationIssue[];
export declare function validateFormatMetadata(format: ContentFormat, meta: Record<string, unknown> | undefined, probe?: MediaProbeInfo): ValidationIssue[];
/**
 * Evaluates live mobile Above-the-Fold truncation and 2025-2026 platform SEO/algorithm quality
 * so creators can inspect exactly what viewers see before tapping "...more" and fix weak copy.
 */
export declare function analyzePlatformCopy(format: ContentFormat, meta: Record<string, unknown> | undefined): PlatformCopyInsight;
export interface TikTokChunk {
    index: number;
    start: number;
    end: number;
    size: number;
}
export interface TikTokChunkPlan {
    chunkSize: number;
    totalChunkCount: number;
    chunks: TikTokChunk[];
}
/**
 * Implements TikTok Content Posting API v2 FILE_UPLOAD chunk specification:
 * - Files <= 5 MB: single chunk (chunk_size = fileSize, total_chunk_count = 1)
 * - Regular chunks: 5 MB .. 64 MB
 * - total_chunk_count MUST be Math.floor(videoSize / chunkSize)
 * - Final trailing chunk absorbs remainder bytes and may be up to 128 MB
 * - Max 1000 chunks
 */
export declare function computeTikTokChunkPlan(videoSizeBytes: number, preferredChunkBytes?: number): TikTokChunkPlan;
//# sourceMappingURL=platform-specs.d.ts.map