import type { Readable } from 'node:stream';
import type { MediaProbeInfo } from '@clipflow/shared';
import type { AppSettingsFull } from '../db/database.js';
export interface SavedObjectResult {
    storageProvider: 'LOCAL' | 'R2';
    storageKey: string;
    localPath: string;
    publicUrl: string | null;
    sizeBytes: number;
}
export declare class StorageService {
    readonly dataDir: string;
    readonly uploadsDir: string;
    readonly thumbnailsDir: string;
    private readonly coverVideoBuilds;
    constructor(baseDataDir?: string);
    private createR2Client;
    resolveLocalPath(storageKey: string): string;
    resolveThumbnailDir(assetId: string): string;
    saveUploadStream(params: {
        assetId: string;
        originalFilename: string;
        mimeType: string;
        stream: Readable;
        settings: AppSettingsFull;
    }): Promise<SavedObjectResult>;
    syncLocalFileToStorage(params: {
        localPath: string;
        storageKey: string;
        mimeType: string;
        settings: AppSettingsFull;
    }): Promise<{
        publicUrl: string | null;
        sizeBytes: number;
    }>;
    ensureLocalFile(storageKey: string, settings: AppSettingsFull): Promise<string>;
    resolveCustomCoverPath(assetId: string): string;
    ensureCustomCover(assetId: string, settings: AppSettingsFull): Promise<string | null>;
    ensureCoverPrependedVideo(params: {
        assetId: string;
        videoPath: string;
        coverPath: string;
        probe: MediaProbeInfo;
        coverDurationSec?: number;
    }): Promise<string>;
    saveCustomCoverFromPath(params: {
        assetId: string;
        sourceFilePath: string;
        settings: AppSettingsFull;
    }): Promise<{
        customCoverKey: string;
        customCoverPublicUrl: string | null;
        localPath: string;
    }>;
    copyLocalVideoIntoStorage(params: {
        assetId: string;
        sourcePath: string;
        originalFilename: string;
        mimeType: string;
        settings: AppSettingsFull;
    }): Promise<SavedObjectResult>;
    deleteFile(storageKey: string, settings: AppSettingsFull): Promise<void>;
    deleteMediaAssetFiles(asset: {
        id: string;
        storageKey: string;
        optimizedStorageKey?: string | null;
        customCoverKey?: string | null;
    }, settings: AppSettingsFull): Promise<void>;
    pruneOldCoverCache(maxAgeDays?: number): Promise<number>;
    backupDatabaseToR2(writeBackup: (destPath: string) => void, settings: AppSettingsFull, keepDays?: number): Promise<{
        uploadedKey: string | null;
        prunedBackups: number;
    }>;
}
//# sourceMappingURL=storage.d.ts.map