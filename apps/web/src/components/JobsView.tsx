import { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  ExternalLink,
  FileText,
  Film,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ContentItem,
  JobLog,
  JobStatus,
  Platform,
  PublishJob,
} from '@clipflow/shared';
import { api, ApiError, type ChannelWithAccounts } from '../api';
import { SegmentedControl } from './AppleUI';
import {
  FORMAT_LABELS,
  JobStatusBadge,
  PlatformPill,
  StrategyBadge,
  formatLocalDateTimeFromIso,
} from './PlatformBadge';

interface Props {
  channel: ChannelWithAccounts;
  jobs: PublishJob[];
  contents?: ContentItem[];
  onRefresh: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

type QueueFilterTab = 'QUEUE' | 'PUBLISHED' | 'FAILED' | 'ALL';

const TERMINAL_STATUSES = new Set<JobStatus>([
  'PUBLISHED',
  'FAILED',
  'CANCELLED',
]);

function isQueueJob(job: PublishJob): boolean {
  return job.status !== 'PUBLISHED' && job.status !== 'CANCELLED';
}

function localizeIsoInText(text: string, timezone = 'Asia/Bangkok'): string {
  return text.replace(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g,
    (iso) => formatLocalDateTimeFromIso(iso, timezone)
  );
}

function formatThaiDateOnly(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return dateStr;
  try {
    const dt = new Date(
      Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
    );
    return new Intl.DateTimeFormat('th-TH', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(dt);
  } catch {
    return dateStr;
  }
}

function formatRelativeDiff(iso: string, nowMs: number): string {
  const targetMs = new Date(iso).getTime();
  if (!Number.isFinite(targetMs)) return '';
  const diffMin = Math.round((targetMs - nowMs) / 60_000);
  const absMin = Math.abs(diffMin);
  if (absMin < 1) return diffMin >= 0 ? 'ถึงกำหนดแล้ว' : 'เพิ่งผ่านมา';
  const days = Math.floor(absMin / (60 * 24));
  const hours = Math.floor((absMin % (60 * 24)) / 60);
  const mins = absMin % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} วัน`);
  if (hours > 0) parts.push(`${hours} ชม.`);
  if (days === 0 && mins > 0) parts.push(`${mins} นาที`);
  const span = parts.join(' ');
  return diffMin >= 0 ? `อีก ${span}` : `เลยมา ${span}`;
}

function getJobSnapshotSnippet(job: PublishJob): string {
  const snap = job.metadataSnapshot || {};
  const title = typeof snap.title === 'string' ? snap.title.trim() : '';
  if (title) return title;
  const caption = typeof snap.caption === 'string' ? snap.caption.trim() : '';
  if (caption) return caption.split(/\r?\n/)[0] || caption;
  const desc =
    typeof snap.description === 'string' ? snap.description.trim() : '';
  if (desc) return desc.split(/\r?\n/)[0] || desc;
  return '';
}

function stageLabel(stage: string): string {
  const labels: Record<string, string> = {
    JOB_CREATED: 'สร้างคิวงาน',
    JIT_PREWARM_READY: 'เตรียมไฟล์พร้อมโพสต์',
    FB_REELS_COVER_FRAME_INJECTED: 'ใส่หน้าปก Reels',
    FB_THUMBNAIL_SET: 'อัปโหลดหน้าปก FB',
    FB_NATIVE_VERIFY: 'ถึงเวลาที่ตั้งไว้',
    FB_REEL_PAGE_IDENTITY: 'ตรวจสอบเพจ Facebook',
    FB_REEL_START: 'เริ่มอัปโหลด Reel',
    FB_REEL_UPLOAD: 'อัปโหลดวิดีโอ Reel',
    FB_REEL_FINISH: 'ส่งคำขอโพสต์ Reel',
    FB_REEL_STATUS: 'ตรวจสอบสถานะจาก Meta',
    FB_REEL_METADATA: 'อ่านข้อมูลโพสต์จาก Meta',
    FB_REEL_PHASE_FAILED: 'Meta แจ้งข้อผิดพลาด',
    FB_REEL_PUBLISHED: 'โพสต์ Reel สำเร็จ',
    YT_UPLOADED: 'อัปโหลดขึ้น YouTube',
    PUBLISHED: 'โพสต์สำเร็จ',
    UNIFIED_PUBLISHED: 'โพสต์ผ่านตัวกลางสำเร็จ',
    RETRY_SCHEDULED: 'รอลองใหม่อัตโนมัติ',
    NETWORK_WAIT_RETRY: 'รอเครือข่ายเพื่อลองใหม่',
    JOB_FAILED: 'โพสต์ไม่สำเร็จ',
    JOB_CANCELLED: 'ยกเลิกคิวงาน',
    CANCEL_REMOTE_WARN: 'แจ้งเตือนการยกเลิกบนแพลตฟอร์ม',
    MANUAL_RETRY: 'สั่งเข้าคิวใหม่',
    RESCHEDULED_NATIVE: 'เลื่อนเวลาบนแพลตฟอร์ม',
    RESCHEDULED_QUEUE: 'เลื่อนเวลาในคิว',
  };
  return labels[stage] || stage;
}

export function JobsView({
  channel,
  jobs,
  contents = [],
  onRefresh,
  onNotify,
}: Props) {
  const [scope, setScope] = useState<QueueFilterTab>(() =>
    jobs.some(isQueueJob) ? 'QUEUE' : 'ALL'
  );
  const [platformFilter, setPlatformFilter] = useState<'ALL' | Platform>('ALL');
  const [searchText, setSearchText] = useState('');
  const [drawerJobId, setDrawerJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<JobLog[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [tickBusy, setTickBusy] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [confirmDeleteClipId, setConfirmDeleteClipId] = useState<string | null>(
    null
  );
  const [forceDeleteClipId, setForceDeleteClipId] = useState<string | null>(
    null
  );

  useEffect(() => {
    setConfirmClearHistory(false);
  }, [scope, channel.id]);

  const nowMs = Date.now();

  const contentMap = useMemo(() => {
    const map = new Map<string, ContentItem>();
    for (const c of contents) map.set(c.id, c);
    return map;
  }, [contents]);

  const multiAccountPlatforms = useMemo(() => {
    const countsByPlatform = new Map<Platform, number>();
    for (const acc of channel.accounts) {
      countsByPlatform.set(
        acc.platform,
        (countsByPlatform.get(acc.platform) ?? 0) + 1
      );
    }
    const set = new Set<Platform>();
    for (const [platform, count] of countsByPlatform) {
      if (count > 1) set.add(platform);
    }
    return set;
  }, [channel.accounts]);

  const counts = useMemo(() => {
    let queueTotal = 0;
    let published = 0;
    let failed = 0;
    let cancelled = 0;

    for (const j of jobs) {
      if (isQueueJob(j)) queueTotal++;
      if (j.status === 'PUBLISHED') published++;
      if (j.status === 'FAILED') failed++;
      if (j.status === 'CANCELLED') cancelled++;
    }
    return {
      total: jobs.length,
      queueTotal,
      published,
      failed,
      cancelled,
      historyTotal: published + failed + cancelled,
    };
  }, [jobs]);

  const clearTarget: {
    statuses: Array<'PUBLISHED' | 'FAILED' | 'CANCELLED'>;
    count: number;
    label: string;
  } =
    scope === 'PUBLISHED'
      ? {
          statuses: ['PUBLISHED'],
          count: counts.published,
          label: 'เคลียที่โพสต์แล้ว',
        }
      : scope === 'FAILED'
        ? {
            statuses: ['FAILED'],
            count: counts.failed,
            label: 'เคลียที่ล้มเหลว',
          }
        : {
            statuses: ['PUBLISHED', 'FAILED', 'CANCELLED'],
            count: counts.historyTotal,
            label: 'เคลียประวัติ',
          };

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = jobs.filter((job) => {
      if (scope === 'QUEUE' && !isQueueJob(job)) return false;
      if (scope === 'PUBLISHED' && job.status !== 'PUBLISHED') return false;
      if (scope === 'FAILED' && job.status !== 'FAILED') return false;
      if (platformFilter !== 'ALL' && job.platform !== platformFilter) {
        return false;
      }
      if (q) {
        const content = contentMap.get(job.contentItemId);
        const haystack = [
          job.contentTopic,
          content?.masterBrief?.topic,
          job.accountName,
          FORMAT_LABELS[job.format],
          getJobSnapshotSnippet(job),
          job.lastError,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (scope === 'PUBLISHED' || scope === 'FAILED') {
        return (
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );
      }
      if (scope === 'QUEUE') {
        return (
          new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
        );
      }
      const aQueue = isQueueJob(a);
      const bQueue = isQueueJob(b);
      if (aQueue !== bQueue) return aQueue ? -1 : 1;
      if (aQueue) {
        return (
          new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
        );
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }, [jobs, scope, platformFilter, searchText, contentMap]);

  const groupedByClip = useMemo(() => {
    const groups: Array<{
      contentItemId: string;
      topic: string;
      targetDate: string;
      coverUrl: string | null;
      jobs: PublishJob[];
      allContentJobs: PublishJob[];
    }> = [];
    const byId = new Map<string, (typeof groups)[number]>();

    for (const job of filtered) {
      let group = byId.get(job.contentItemId);
      if (!group) {
        const content = contentMap.get(job.contentItemId);
        const assetId = job.mediaAssetId || content?.mediaAsset?.id;
        const hasCover = Boolean(
          job.hasCustomCover || content?.mediaAsset?.customCoverKey
        );
        const hasThumb = Boolean(
          job.thumbnailFilename ||
            (content?.mediaAsset?.thumbnailPaths?.length ?? 0) > 0
        );
        const coverUrl = assetId
          ? hasCover
            ? `/api/media/${assetId}/custom-cover`
            : hasThumb
              ? `/api/media/${assetId}/thumbnail/0`
              : null
          : null;

        group = {
          contentItemId: job.contentItemId,
          topic:
            job.contentTopic ||
            content?.masterBrief?.topic ||
            content?.mediaAsset?.originalFilename ||
            getJobSnapshotSnippet(job) ||
            'คลิปไม่มีชื่อ',
          targetDate: job.contentTargetDate || content?.targetDate || '',
          coverUrl,
          jobs: [],
          allContentJobs:
            content?.jobs ??
            jobs.filter((x) => x.contentItemId === job.contentItemId),
        };
        byId.set(job.contentItemId, group);
        groups.push(group);
      }
      group.jobs.push(job);
    }
    return groups;
  }, [filtered, contentMap, jobs]);

  const drawerJob = useMemo(
    () => (drawerJobId ? jobs.find((j) => j.id === drawerJobId) ?? null : null),
    [jobs, drawerJobId]
  );

  useEffect(() => {
    if (!drawerJob) {
      setLogs([]);
      return;
    }
    void api.getJobLogs(drawerJob.id).then((res) => setLogs(res.logs));
  }, [drawerJob, jobs]);

  useEffect(() => {
    if (!drawerJobId) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setDrawerJobId(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerJobId]);

  async function runAction(
    jobId: string,
    fn: () => Promise<unknown>,
    successMsg: string
  ) {
    setBusyId(jobId);
    try {
      await fn();
      await onRefresh();
      if (drawerJobId === jobId) {
        const l = await api.getJobLogs(jobId);
        setLogs(l.logs);
      }
      onNotify?.('success', successMsg);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function deleteClipHistory(
    contentItemId: string,
    options?: { force?: boolean }
  ) {
    setBusyId(contentItemId);
    try {
      await api.deleteContent(contentItemId, options);
      setConfirmDeleteClipId(null);
      setForceDeleteClipId(null);
      await onRefresh();
      onNotify?.('success', 'ลบประวัติคลิปแล้ว');
    } catch (err) {
      if (err instanceof ApiError && err.canForceDelete && !options?.force) {
        setForceDeleteClipId(contentItemId);
      }
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleClearHistory() {
    setClearingHistory(true);
    try {
      const res = await api.clearJobHistory({
        channelId: channel.id,
        statuses: clearTarget.statuses,
      });
      setConfirmClearHistory(false);
      setDrawerJobId(null);
      await onRefresh();
      onNotify?.('success', `เคลียประวัติแล้ว ${res.deletedJobs} รายการ`);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    } finally {
      setClearingHistory(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="apple-title text-[22px] text-apple-label">คิวโพสต์</h2>

        <div className="flex flex-wrap items-center gap-2">
          {clearTarget.count > 0 && (
            <button
              type="button"
              disabled={clearingHistory}
              onClick={() => setConfirmClearHistory((v) => !v)}
              className="apple-btn-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearTarget.label}
            </button>
          )}

          <button
            type="button"
            disabled={tickBusy}
            onClick={() => {
              setTickBusy(true);
              void api
                .tickScheduler()
                .then(async (r) => {
                  await onRefresh();
                  onNotify?.(
                    'success',
                    r.processed > 0
                      ? `อัปเดตคิวแล้ว (${r.processed} รายการ)`
                      : 'คิวงานเป็นปัจจุบันแล้ว'
                  );
                })
                .catch((err) => {
                  onNotify?.(
                    'error',
                    err instanceof Error ? err.message : String(err)
                  );
                })
                .finally(() => setTickBusy(false));
            }}
            className="apple-btn-secondary"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-apple-blue ${
                tickBusy ? 'animate-spin' : ''
              }`}
            />
            รีเฟรช
          </button>
        </div>
      </div>

      {confirmClearHistory && clearTarget.count > 0 && (
        <div
          className="apple-card flex flex-wrap items-center justify-between gap-3 border px-4 py-3 text-[12.5px]"
          style={{
            borderColor: 'rgba(255, 59, 48, 0.28)',
            backgroundColor: 'rgba(255, 59, 48, 0.06)',
          }}
        >
          <span className="font-medium text-apple-label">
            เคลียประวัติคิวโพสต์ {clearTarget.count} รายการ?
            (ไม่ลบโพสต์จริงและไม่กระทบคิวรอโพสต์)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={clearingHistory}
              onClick={() => void handleClearHistory()}
              className="rounded-full bg-red-600 px-3.5 py-1 text-[12px] font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
            >
              {clearingHistory ? 'กำลังเคลีย...' : 'ยืนยันเคลีย'}
            </button>
            <button
              type="button"
              disabled={clearingHistory}
              onClick={() => setConfirmClearHistory(false)}
              className="apple-btn-secondary py-1 text-[12px]"
            >
              ยกเลิก
            </button>
          </div>
        </div>
      )}

      {/* Single Unified Filter Bar */}
      <div className="apple-card flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
        <SegmentedControl<QueueFilterTab>
          size="sm"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'QUEUE', label: `รอโพสต์ (${counts.queueTotal})` },
            { value: 'PUBLISHED', label: `โพสต์แล้ว (${counts.published})` },
            {
              value: 'FAILED',
              label: `ล้มเหลว (${counts.failed})`,
              dot: counts.failed > 0,
            },
            { value: 'ALL', label: `ทั้งหมด (${counts.total})` },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            {(['ALL', 'YOUTUBE', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK'] as const).map(
              (pf) => {
                const active = platformFilter === pf;
                const label =
                  pf === 'ALL'
                    ? 'ทั้งหมด'
                    : pf === 'YOUTUBE'
                      ? 'YT'
                      : pf === 'TIKTOK'
                        ? 'TT'
                        : pf === 'INSTAGRAM'
                          ? 'IG'
                          : 'FB';
                return (
                  <button
                    key={pf}
                    type="button"
                    onClick={() => setPlatformFilter(pf)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition ${
                      active
                        ? 'border-apple-blue bg-apple-blue/10 text-apple-blue'
                        : 'border-transparent bg-apple-grouped text-apple-secondary hover:text-apple-label'
                    }`}
                  >
                    {label}
                  </button>
                );
              }
            )}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-apple-tertiary" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="ค้นหาคลิป..."
              className="apple-input w-44 py-1 pl-8 pr-2.5 text-[12px]"
            />
          </div>
        </div>
      </div>

      {/* Full-Width Job List */}
      <div className="space-y-3">
        {groupedByClip.length === 0 ? (
          <div className="apple-card px-4 py-14 text-center text-[13px] text-apple-tertiary">
            {scope === 'QUEUE'
              ? 'ไม่มีคิวรอโพสต์'
              : 'ไม่พบรายการที่ตรงกับตัวกรอง'}
          </div>
        ) : (
          groupedByClip.map((group) => {
            const activeCount = group.allContentJobs.filter(isQueueJob).length;

            return (
              <div key={group.contentItemId} className="apple-card overflow-hidden">
                {/* Clip Header */}
                <div
                  className="flex flex-wrap items-center justify-between gap-3 border-b bg-apple-grouped/50 px-4 py-2.5"
                  style={{ borderColor: 'var(--separator)' }}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-[9px] bg-black/80">
                      {group.coverUrl ? (
                        <img
                          src={group.coverUrl}
                          alt={group.topic}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-slate-400">
                          <Film className="h-4 w-4" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <h3 className="apple-headline truncate text-[13.5px] text-apple-label">
                        {group.topic}
                      </h3>
                      {group.targetDate && (
                        <p className="text-[11px] text-apple-secondary tabular-nums">
                          {formatThaiDateOnly(group.targetDate)}
                        </p>
                      )}
                    </div>
                  </div>

                  {activeCount === 0 && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {confirmDeleteClipId === group.contentItemId ? (
                        <>
                          <span className="text-[11px] font-medium text-red-600">
                            {forceDeleteClipId === group.contentItemId
                              ? 'ลบเฉพาะใน SyncFlow?'
                              : 'ลบประวัตินี้?'}
                          </span>
                          <button
                            type="button"
                            disabled={busyId === group.contentItemId}
                            onClick={() =>
                              void deleteClipHistory(group.contentItemId, {
                                force: forceDeleteClipId === group.contentItemId,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-[7px] bg-red-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-red-700 disabled:opacity-50"
                          >
                            {busyId === group.contentItemId
                              ? 'กำลังลบ...'
                              : forceDeleteClipId === group.contentItemId
                                ? 'ยืนยันลบเฉพาะใน SyncFlow'
                                : 'ยืนยันลบ'}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === group.contentItemId}
                            onClick={() => {
                              setConfirmDeleteClipId(null);
                              setForceDeleteClipId(null);
                            }}
                            className="inline-flex items-center rounded-[7px] border border-[var(--separator)] bg-apple-window px-2 py-1 text-[11px] font-medium text-apple-secondary transition hover:text-apple-label disabled:opacity-50"
                          >
                            ยกเลิก
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId === group.contentItemId}
                          onClick={() =>
                            setConfirmDeleteClipId(group.contentItemId)
                          }
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--separator)] bg-apple-window px-2.5 py-1 text-[11px] font-medium text-apple-secondary transition hover:border-red-500/30 hover:bg-red-500/5 hover:text-red-600 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          ลบประวัติ
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Platform Jobs in Clip */}
                <div className="divide-y divide-[var(--separator)] bg-apple-window">
                  {group.jobs.map((job) => {
                    const isActive = !TERMINAL_STATUSES.has(job.status);
                    const isPastDue =
                      isActive && new Date(job.scheduledAt).getTime() < nowMs;
                    const relText = isActive
                      ? formatRelativeDiff(job.scheduledAt, nowMs)
                      : '';

                    return (
                      <div
                        key={job.id}
                        onClick={() => setDrawerJobId(job.id)}
                        className={`flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 transition hover:bg-apple-hover ${
                          job.status === 'CANCELLED' ? 'opacity-70' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <PlatformPill platform={job.platform} compact />
                            <span className="text-[12.5px] font-semibold text-apple-label">
                              {FORMAT_LABELS[job.format]}
                            </span>
                            <JobStatusBadge status={job.status} />
                            <StrategyBadge isPastDue={isPastDue} />
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-apple-secondary tabular-nums">
                            <span>
                              {formatLocalDateTimeFromIso(
                                job.scheduledAt,
                                channel.timezone
                              )}
                            </span>

                            {relText && (
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-medium ${
                                  isPastDue
                                    ? 'bg-apple-red/10 text-apple-red'
                                    : 'bg-apple-grouped text-apple-secondary'
                                }`}
                              >
                                {relText}
                              </span>
                            )}

                            {multiAccountPlatforms.has(job.platform) &&
                              job.accountName && (
                                <span className="text-apple-tertiary">
                                  • {job.accountName}
                                </span>
                              )}

                            {job.status === 'PUBLISHED' && job.externalUrl && (
                              <a
                                href={job.externalUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 font-medium text-apple-blue hover:underline"
                              >
                                เปิดโพสต์ <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>

                          {job.lastError && (
                            <p
                              className={`text-[11.5px] ${
                                job.status === 'CANCELLED'
                                  ? 'text-apple-tertiary'
                                  : 'text-apple-red'
                              }`}
                            >
                              {job.lastError}
                            </p>
                          )}
                        </div>

                        {/* Row Actions */}
                        <div
                          className="flex shrink-0 items-center gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {job.facebookReel?.videoId &&
                            ['UNKNOWN', 'FAILED'].includes(job.status) && (
                              <button
                                type="button"
                                disabled={
                                  busyId === job.id ||
                                  Boolean(
                                    job.nextRetryAt &&
                                      Date.parse(job.nextRetryAt) > nowMs
                                  )
                                }
                                onClick={() =>
                                  void runAction(
                                    job.id,
                                    () => api.verifyFacebookReel(job.id),
                                    'ตรวจสอบสถานะแล้ว'
                                  )
                                }
                                className="apple-btn-secondary py-1 px-2.5 text-[11.5px]"
                              >
                                <RefreshCw className="h-3 w-3" />
                                ตรวจสถานะ
                              </button>
                            )}
                          {!job.facebookReel?.startRequestedAt &&
                            !job.facebookReel?.legacy &&
                            !job.facebookReel?.videoId &&
                            job.status !== 'UNKNOWN' &&
                            job.status !== 'PUBLISHED' &&
                            job.status !== 'CANCELLED' &&
                            job.status !== 'PUBLISHING' &&
                            !(
                              job.format === 'FACEBOOK_REELS' &&
                              job.connectionMode === 'LIVE_OFFICIAL' &&
                              job.status === 'PREUPLOADING'
                            ) && (
                              <button
                                type="button"
                                disabled={busyId === job.id}
                                onClick={() =>
                                  void runAction(
                                    job.id,
                                    () => api.runJobNow(job.id),
                                    `สั่งโพสต์ ${FORMAT_LABELS[job.format]} แล้ว`
                                  )
                                }
                                className="apple-btn-secondary py-1 px-2.5 text-[11.5px]"
                              >
                                <Play className="h-3 w-3 text-apple-blue" />
                                โพสต์ทันที
                              </button>
                            )}
                          {!job.facebookReel?.startRequestedAt &&
                            !job.facebookReel?.legacy &&
                            !job.facebookReel?.videoId &&
                            (job.status === 'FAILED' ||
                              job.status === 'CANCELLED') && (
                              <button
                                type="button"
                                disabled={busyId === job.id}
                                onClick={() =>
                                  void runAction(
                                    job.id,
                                    () => api.retryJob(job.id),
                                    'เข้าคิวใหม่แล้ว'
                                  )
                                }
                                className="apple-btn-secondary py-1 px-2.5 text-[11.5px]"
                              >
                                <RotateCcw className="h-3 w-3" />
                                ลองใหม่
                              </button>
                            )}
                          {job.status !== 'PUBLISHED' &&
                            job.status !== 'CANCELLED' &&
                            (job.status === 'NATIVE_SCHEDULED' ||
                              (job.status === 'UNKNOWN' &&
                                Boolean(job.facebookReel?.videoId)) ||
                              (!job.facebookReel?.startRequestedAt &&
                                !job.facebookReel?.legacy &&
                                !job.facebookReel?.videoId &&
                                job.status !== 'UNKNOWN')) && (
                              <button
                                type="button"
                                disabled={busyId === job.id}
                                onClick={() =>
                                  void runAction(
                                    job.id,
                                    () => api.cancelJob(job.id),
                                    'ยกเลิกแล้ว'
                                  )
                                }
                                className="apple-btn-destructive py-1 px-2.5 text-[11.5px]"
                                title="ยกเลิก"
                              >
                                <Ban className="h-3 w-3" />
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => setDrawerJobId(job.id)}
                            className="apple-btn-secondary py-1 px-2.5 text-[11.5px]"
                            title="ดูบันทึก"
                          >
                            <FileText className="h-3 w-3" />
                            บันทึก
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* On-Demand Slide-Over Log Drawer */}
      {drawerJob && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[2px]"
          onClick={() => setDrawerJobId(null)}
        >
          <div
            className="apple-glass flex h-full w-full max-w-md flex-col border-l bg-apple-window shadow-apple-sheet"
            style={{ borderColor: 'var(--separator)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between border-b px-5 py-4"
              style={{ borderColor: 'var(--separator)' }}
            >
              <div className="flex items-center gap-2.5">
                <PlatformPill platform={drawerJob.platform} compact />
                <div>
                  <h3 className="apple-headline text-[14px] text-apple-label">
                    {FORMAT_LABELS[drawerJob.format]}
                  </h3>
                  <p className="text-[11px] text-apple-secondary tabular-nums">
                    {formatLocalDateTimeFromIso(
                      drawerJob.scheduledAt,
                      channel.timezone
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerJobId(null)}
                className="rounded-full bg-apple-grouped p-1.5 text-apple-secondary hover:text-apple-label"
                aria-label="ปิด"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="flex items-center justify-between">
                <JobStatusBadge status={drawerJob.status} />
                {drawerJob.externalUrl && (
                  <a
                    href={drawerJob.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-apple-blue hover:underline"
                  >
                    เปิดโพสต์ <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              {getJobSnapshotSnippet(drawerJob) && (
                <div
                  className="rounded-[12px] border bg-apple-grouped/50 p-3 text-[12px]"
                  style={{ borderColor: 'var(--separator)' }}
                >
                  <p className="line-clamp-4 text-apple-label">
                    {getJobSnapshotSnippet(drawerJob)}
                  </p>
                </div>
              )}

              <div className="space-y-2.5">
                <h4 className="text-[12px] font-semibold text-apple-secondary">
                  ประวัติการทำงาน
                </h4>
                {logs.length === 0 ? (
                  <div className="flex flex-col items-center gap-1.5 py-8 text-center text-[12px] text-apple-tertiary">
                    <History className="h-5 w-5 opacity-50" />
                    <p>ยังไม่มีบันทึกการทำงาน</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {logs.map((l) => (
                      <div
                        key={l.id}
                        className="rounded-[12px] border bg-apple-grouped/60 p-3 text-[11.5px]"
                        style={{ borderColor: 'var(--separator)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="font-semibold"
                            style={{
                              color:
                                l.level === 'ERROR'
                                  ? 'var(--apple-red)'
                                  : l.level === 'WARN'
                                    ? 'var(--apple-orange)'
                                    : 'var(--apple-green)',
                            }}
                          >
                            {stageLabel(l.stage)}
                          </span>
                          <span className="text-[10.5px] text-apple-tertiary tabular-nums">
                            {formatLocalDateTimeFromIso(
                              l.createdAt,
                              channel.timezone
                            )}
                          </span>
                        </div>
                        <p className="mt-1 text-apple-label">
                          {localizeIsoInText(l.message, channel.timezone)}
                        </p>
                        {l.details && (
                          <details className="mt-1.5">
                            <summary className="cursor-pointer select-none text-[10.5px] text-apple-tertiary hover:text-apple-secondary">
                              ข้อมูลเทคนิค
                            </summary>
                            <pre className="mt-1.5 overflow-x-auto rounded-[8px] bg-apple-window p-2 text-[10px] text-apple-secondary">
                              {JSON.stringify(l.details, null, 2)}
                            </pre>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <details
                className="rounded-[12px] border bg-apple-grouped/40 p-3 text-[11px]"
                style={{ borderColor: 'var(--separator)' }}
              >
                <summary className="cursor-pointer select-none font-medium text-apple-secondary">
                  ข้อมูลเทคนิค
                </summary>
                <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 tabular-nums">
                  <span className="text-apple-tertiary">Job ID</span>
                  <span className="truncate text-right font-mono text-apple-secondary">
                    {drawerJob.id}
                  </span>
                  <span className="text-apple-tertiary">Retry</span>
                  <span className="text-right text-apple-secondary">
                    {drawerJob.retryCount} / {drawerJob.maxRetries}
                  </span>
                  {drawerJob.facebookReel?.videoId && (
                    <>
                      <span className="text-apple-tertiary">Video ID</span>
                      <span className="break-all text-right font-mono text-apple-secondary">
                        {drawerJob.facebookReel.videoId}
                      </span>
                    </>
                  )}
                  {(drawerJob.externalPostId ||
                    drawerJob.facebookReel?.postId) && (
                    <>
                      <span className="text-apple-tertiary">Post ID</span>
                      <span className="truncate text-right font-mono text-apple-secondary">
                        {drawerJob.externalPostId ||
                          drawerJob.facebookReel?.postId}
                      </span>
                    </>
                  )}
                </div>
                {drawerJob.facebookReel?.videoId && (
                  <a
                    href={
                      '/api/jobs/' +
                      encodeURIComponent(drawerJob.id) +
                      '/facebook-diagnostics'
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1 text-apple-blue hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    รายงานสถานะจาก Meta
                  </a>
                )}
              </details>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
