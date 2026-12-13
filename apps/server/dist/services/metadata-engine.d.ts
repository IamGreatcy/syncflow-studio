import { type ContentFormat, type MasterBrief, type MediaProbeInfo, type MetadataTemplate, type PlatformMetadataMap } from '@clipflow/shared';
import type { AppSettingsFull } from '../db/database.js';
type ContentGenre = 'HORROR_MYSTERY' | 'STORY_SERIES' | 'EDUCATIONAL' | 'GENERAL';
export declare function inferContentGenre(brief: MasterBrief): ContentGenre;
export declare function inferYouTubeCategoryId(brief: MasterBrief, tpl?: MetadataTemplate): string;
export declare function generateMetadataDeterministic(params: {
    brief: MasterBrief;
    formats: ContentFormat[];
    templates: MetadataTemplate[];
    probe?: MediaProbeInfo;
}): PlatformMetadataMap;
export declare function clearGeminiModelCooldownsForTest(): void;
export declare function generateMetadataWithAI(params: {
    brief: MasterBrief;
    formats: ContentFormat[];
    templates: MetadataTemplate[];
    probe?: MediaProbeInfo;
    settings: AppSettingsFull;
}): Promise<{
    metadata: PlatformMetadataMap;
    engineUsed: 'AI_GEMINI' | 'AI_OPENAI' | 'DETERMINISTIC';
    warning?: string;
}>;
export {};
//# sourceMappingURL=metadata-engine.d.ts.map