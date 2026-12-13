import type { MasterBrief, MediaProbeInfo, VideoAnalysisResult } from '@clipflow/shared';
import type { AppSettingsFull } from '../db/database.js';
export declare function isFilenamePlaceholderTopic(topic: string | undefined | null, originalFilename?: string): boolean;
export declare function mergeBriefWithVideoAnalysis(brief: MasterBrief, analysis: VideoAnalysisResult, originalFilename?: string): MasterBrief;
export declare function analyzeVideoContentWithAI(params: {
    filePath: string;
    probe: MediaProbeInfo;
    coverPath?: string | null;
    originalFilename?: string;
    hintLanguage?: 'th' | 'en' | 'bilingual';
    settings: AppSettingsFull;
}): Promise<VideoAnalysisResult | null>;
//# sourceMappingURL=video-analyzer.d.ts.map