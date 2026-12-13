import { useEffect, useState } from 'react';
import {
  Clapperboard,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  getNextDayDateStr,
  type MetadataLanguage,
  type SyncCutEpisodeSummary,
  type SyncCutImportResponse,
} from '@clipflow/shared';
import { api, type ChannelWithAccounts } from '../api';
import { SegmentedControl } from './AppleUI';

interface Props {
  channel: ChannelWithAccounts;
  connected: boolean;
  dataDir: string;
  episodes: SyncCutEpisodeSummary[];
  onRefresh: () => Promise<void>;
  onImported: (result: SyncCutImportResponse, targetDate: string) => void;
  onOpenSettings: () => void;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

export function SyncCutLibraryView({
  channel,
  connected,
  episodes,
  onRefresh,
  onImported,
  onOpenSettings,
  onNotify,
}: Props) {
  const [targetDate, setTargetDate] = useState<string>(() =>
    getNextDayDateStr(channel.timezone)
  );
  const [metaLanguage, setMetaLanguage] = useState<MetadataLanguage>(
    () => channel.defaultLanguage ?? 'th'
  );
  useEffect(() => {
    setMetaLanguage(channel.defaultLanguage ?? 'th');
  }, [channel.id, channel.defaultLanguage]);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [showQuickUpload, setShowQuickUpload] = useState(false);
  const [quickVideo, setQuickVideo] = useState<File | null>(null);
  const [quickCover, setQuickCover] = useState<File | null>(null);
  const [quickTopic, setQuickTopic] = useState('');
  const [quickUploadingPct, setQuickUploadingPct] = useState<number | null>(
    null
  );

  const readyEpisodes = episodes.filter((e) => e.hasVideo);

  async function handleQuickBundleUpload() {
    if (!quickVideo) {
      onNotify?.('error', 'กรุณาเลือกไฟล์วิดีโอก่อน');
      return;
    }
    setQuickUploadingPct(0);
    try {
      const res = await api.uploadSyncCutBundleWithProgress(
        {
          channelId: channel.id,
          video: quickVideo,
          cover: quickCover,
          topic: quickTopic,
          language: metaLanguage,
          createDraft: false,
        },
        setQuickUploadingPct
      );
      setQuickVideo(null);
      setQuickCover(null);
      setQuickTopic('');
      setQuickUploadingPct(null);
      setShowQuickUpload(false);
      await onRefresh();
      onImported(res, targetDate);
    } catch (err) {
      setQuickUploadingPct(null);
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleImport(ep: SyncCutEpisodeSummary) {
    setImportingId(ep.episodeId);
    try {
      const res = await api.importSyncCutEpisode({
        channelId: channel.id,
        episodeId: ep.episodeId,
        exportId: ep.exportId ?? undefined,
        language: metaLanguage,
      });
      onImported(res, targetDate);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    } finally {
      setImportingId(null);
    }
  }

  async function handleDelete(ep: SyncCutEpisodeSummary) {
    setDeletingId(ep.episodeId);
    try {
      const res = await api.deleteSyncCutEpisode(ep.episodeId, ep.exportId);
      setConfirmDeleteId(null);
      await onRefresh();
      onNotify?.(
        'success',
        res.mode === 'archived'
          ? 'ซ่อนคลิปออกจากคลังแล้ว'
          : 'ลบคลิปออกจากคลังแล้ว'
      );
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="apple-title text-[22px] text-apple-label">
          คลังคลิป SyncCut
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <label
            className="flex items-center gap-2 rounded-full border bg-apple-card px-3 py-1.5 text-[12px]"
            style={{ borderColor: 'var(--separator)' }}
          >
            <span className="text-apple-secondary">วันลง:</span>
            <input
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="bg-transparent font-semibold text-apple-label tabular-nums focus:outline-none"
            />
          </label>

          <SegmentedControl<MetadataLanguage>
            size="sm"
            value={metaLanguage}
            onChange={setMetaLanguage}
            options={[
              { value: 'th', label: 'ไทย' },
              { value: 'en', label: 'EN' },
              { value: 'bilingual', label: 'ไทย+EN' },
            ]}
          />

          <button
            type="button"
            onClick={() => setShowQuickUpload((v) => !v)}
            className="apple-btn-secondary"
          >
            {showQuickUpload ? (
              <X className="h-3.5 w-3.5" />
            ) : (
              <Upload className="h-3.5 w-3.5 text-apple-blue" />
            )}
            อัปโหลดพร้อมปก
          </button>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="apple-btn-secondary"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-apple-blue ${
                refreshing ? 'animate-spin' : ''
              }`}
            />
            รีเฟรช
          </button>
        </div>
      </div>

      {/* Collapsible Quick Upload Bar */}
      {showQuickUpload && (
        <div className="apple-card space-y-3 p-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <label
              className="flex cursor-pointer items-center gap-2.5 rounded-[12px] border bg-apple-grouped/50 px-3 py-2 text-[12.5px] md:col-span-4"
              style={{
                borderColor: quickVideo
                  ? 'var(--apple-green)'
                  : 'var(--separator)',
              }}
            >
              <Upload className="h-4 w-4 shrink-0 text-apple-blue" />
              <span className="truncate font-medium text-apple-label">
                {quickVideo ? quickVideo.name : 'เลือกไฟล์วิดีโอ (.mp4)'}
              </span>
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setQuickVideo(f);
                  if (f && !quickTopic) {
                    setQuickTopic(
                      f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
                    );
                  }
                }}
              />
            </label>

            <label
              className="flex cursor-pointer items-center gap-2.5 rounded-[12px] border bg-apple-grouped/50 px-3 py-2 text-[12.5px] md:col-span-3"
              style={{
                borderColor: quickCover
                  ? 'var(--apple-green)'
                  : 'var(--separator)',
              }}
            >
              <ImagePlus className="h-4 w-4 shrink-0 text-apple-blue" />
              <span className="truncate font-medium text-apple-label">
                {quickCover ? quickCover.name : 'เลือกภาพหน้าปก'}
              </span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => setQuickCover(e.target.files?.[0] ?? null)}
              />
            </label>

            <input
              value={quickTopic}
              onChange={(e) => setQuickTopic(e.target.value)}
              placeholder="หัวข้อคลิป"
              className="apple-input text-[12.5px] md:col-span-5"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={!quickVideo || quickUploadingPct !== null}
              onClick={() => void handleQuickBundleUpload()}
              className="apple-btn-primary"
            >
              <Sparkles className="h-4 w-4" />
              {quickUploadingPct !== null
                ? `กำลังอัปโหลด (${quickUploadingPct}%)...`
                : 'อัปโหลดและสร้างแคปชั่น'}
            </button>
          </div>
        </div>
      )}

      {/* Only show connection warning if disconnected */}
      {!connected ? (
        <div className="apple-card flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-2.5 text-[13px]">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: 'var(--apple-orange)' }}
            />
            <span className="font-medium text-apple-label">
              ยังไม่ได้เชื่อมต่อโฟลเดอร์ SyncCut
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="apple-btn-secondary py-1.5 text-[12px]"
          >
            <FolderOpen className="h-3.5 w-3.5 text-apple-blue" />
            ตั้งค่าโฟลเดอร์
          </button>
        </div>
      ) : readyEpisodes.length === 0 ? (
        <div className="apple-card space-y-2 p-10 text-center">
          <Clapperboard className="mx-auto h-9 w-9 text-apple-tertiary" />
          <p className="apple-headline text-[15px] text-apple-label">
            ยังไม่มีคลิปที่ Export เสร็จ
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {readyEpisodes.map((ep) => {
            const isBusy = importingId === ep.episodeId;
            return (
              <div
                key={ep.episodeId}
                className="apple-card flex flex-col overflow-hidden transition hover:shadow-apple-popover"
              >
                <div className="relative h-52 w-full bg-black/90">
                  {ep.hasCover ? (
                    <img
                      src={`/api/integrations/synccut/episodes/${ep.episodeId}/cover${
                        ep.exportId
                          ? `?exportId=${encodeURIComponent(ep.exportId)}`
                          : ''
                      }`}
                      alt={ep.cleanTitle}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-400">
                      <ImageIcon className="h-8 w-8" />
                    </div>
                  )}

                  <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
                    <span className="apple-glass rounded-full border px-2 py-0.5 text-[10.5px] font-semibold text-apple-label tabular-nums">
                      {ep.aspectRatio}
                    </span>
                    {ep.durationSec !== null && (
                      <span className="apple-glass rounded-full border px-2 py-0.5 text-[10.5px] font-semibold text-apple-label tabular-nums">
                        {Math.round(ep.durationSec)}s
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between space-y-3 p-4">
                  <div className="space-y-1">
                    {ep.coverKicker && (
                      <span className="text-[10.5px] font-semibold uppercase tracking-wide text-apple-blue">
                        {ep.coverKicker}
                      </span>
                    )}
                    <h3 className="apple-headline line-clamp-2 text-[14px] text-apple-label">
                      {ep.cleanTitle}
                    </h3>
                    {ep.narrationPreview && (
                      <p className="line-clamp-2 text-[11.5px] text-apple-tertiary">
                        “{ep.narrationPreview}”
                      </p>
                    )}
                  </div>

                  <div className="pt-1">
                    {confirmDeleteId === ep.episodeId ? (
                      <div className="flex items-center justify-between gap-2 rounded-[10px] border border-red-500/30 bg-red-500/5 px-2.5 py-1.5">
                        <span className="text-[11.5px] font-medium text-red-600">
                          ลบคลิปนี้?
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingId === ep.episodeId}
                            onClick={() => void handleDelete(ep)}
                            className="inline-flex items-center gap-1 rounded-[7px] bg-red-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-red-700 disabled:opacity-50"
                          >
                            {deletingId === ep.episodeId
                              ? 'กำลังลบ...'
                              : 'ยืนยันลบ'}
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === ep.episodeId}
                            onClick={() => setConfirmDeleteId(null)}
                            className="inline-flex items-center rounded-[7px] border border-[var(--separator)] bg-apple-window px-2 py-1 text-[11px] font-medium text-apple-secondary transition hover:text-apple-label disabled:opacity-50"
                          >
                            ยกเลิก
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy || deletingId === ep.episodeId}
                          onClick={() => void handleImport(ep)}
                          className="apple-btn-primary flex-1"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {isBusy ? 'กำลังนำเข้า...' : 'นำเข้าคลิปนี้'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || deletingId === ep.episodeId}
                          onClick={() => setConfirmDeleteId(ep.episodeId)}
                          title="ลบคลิปออกจากคลัง"
                          aria-label={`ลบคลิป ${ep.cleanTitle}`}
                          className="apple-btn-destructive px-2.5"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
