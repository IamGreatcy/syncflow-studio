import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Copy,
  Film,
  ImagePlus,
  RefreshCw,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  calculateYouTubeTagsLength,
  determinePublishStrategy,
  extractHashtags,
  getLocalDateTimeParts,
  utf8ByteLength,
  validateFormatMetadata,
  zonedDateTimeToUtcIso,
  type ContentFormat,
  type FacebookReelsMetadata,
  type FacebookVideoMetadata,
  type InstagramReelsMetadata,
  type MasterBrief,
  type MediaAsset,
  type MetadataLanguage,
  type PlatformMetadataMap,
  type ResolvedSlot,
  type SyncCutEpisodeSummary,
  type TikTokMetadata,
  type ToneStyle,
  type ValidationIssue,
  type VideoAnalysisResult,
  type YouTubeMetadata,
} from '@clipflow/shared';
import { api, type ChannelWithAccounts, type MediaUploadResponse } from '../api';
import {
  AppleSwitch,
  InsetGroup,
  InsetRow,
  SegmentedControl,
} from './AppleUI';
import { FORMAT_LABELS, PlatformPill } from './PlatformBadge';

export interface PlannerPrefill {
  draftContentId?: string;
  asset: MediaAsset;
  brief: MasterBrief;
  metadata: PlatformMetadataMap;
  engineUsed?: string;
  startStep?: '1' | '2' | '3';
}

interface Props {
  channel: ChannelWithAccounts;
  initialDate: string;
  initialFile?: File | null;
  prefill?: PlannerPrefill | null;
  onClose: () => void;
  onCreated: () => Promise<void>;
}

interface TargetDraft {
  socialAccountId: string;
  accountName: string;
  platform: ResolvedSlot['platform'];
  format: ContentFormat;
  targetDate: string;
  localTime: string;
  strategy: ResolvedSlot['strategy'];
  enabled: boolean;
  wasPastSlot?: boolean;
  nominalLocalTime?: string;
  allowImmediate?: boolean;
}

type SheetStep = '1' | '2';

const TIKTOK_PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'สาธารณะ',
  MUTUAL_FOLLOW_FRIENDS: 'เพื่อน',
  FOLLOWER_OF_CREATOR: 'ผู้ติดตาม',
  SELF_ONLY: 'ส่วนตัว',
};

function normalizeInitialStep(raw?: '1' | '2' | '3'): SheetStep {
  return raw === '2' || raw === '3' ? '2' : '1';
}

export function ContentPlannerModal({
  channel,
  initialDate,
  initialFile,
  prefill,
  onClose,
  onCreated,
}: Props) {
  const [step, setStep] = useState<SheetStep>(() =>
    normalizeInitialStep(prefill?.startStep)
  );
  const [sourceTab, setSourceTab] = useState<'upload' | 'synccut' | 'library'>(
    'upload'
  );
  const [targetDate, setTargetDate] = useState(initialDate);
  const [asset, setAsset] = useState<MediaAsset | null>(prefill?.asset ?? null);
  const [coverVersion, setCoverVersion] = useState(1);
  const [existingMedia, setExistingMedia] = useState<MediaAsset[]>([]);
  const [synccutEpisodes, setSynccutEpisodes] = useState<
    SyncCutEpisodeSummary[]
  >([]);
  const [importingEpId, setImportingEpId] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [analyzingVideo, setAnalyzingVideo] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const userEditedTopicRef = useRef(false);
  const userSelectedLanguageRef = useRef(Boolean(prefill?.brief?.language));

  const [targets, setTargets] = useState<TargetDraft[]>([]);
  const [brief, setBrief] = useState<MasterBrief>(
    prefill?.brief ?? {
      topic: '',
      hook: '',
      summary: '',
      keyPoints: [],
      cta: '',
      coreHashtags: [],
      language: channel.defaultLanguage ?? 'th',
      tone: channel.defaultTone || 'FRIENDLY',
      timestampsText: '',
    }
  );
  const [keyPointsText, setKeyPointsText] = useState(
    (prefill?.brief?.keyPoints ?? []).join('\n')
  );
  const [hashtagsText, setHashtagsText] = useState(
    (prefill?.brief?.coreHashtags ?? []).join(' ')
  );

  const [platformMeta, setPlatformMeta] = useState<PlatformMetadataMap>(
    prefill?.metadata ?? {}
  );
  const [activeTab, setActiveTab] = useState<ContentFormat>('YOUTUBE_SHORTS');
  const [generating, setGenerating] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [copiedActive, setCopiedActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    void api.listMedia(channel.id).then((res) => setExistingMedia(res.assets));
    void api
      .listSyncCutEpisodes()
      .then((res) => setSynccutEpisodes(res.episodes.filter((e) => e.hasVideo)))
      .catch(() => {});
  }, [channel.id]);

  useEffect(() => {
    if (initialFile) {
      void handleUploadFile(initialFile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  useEffect(() => {
    const category = asset?.clipCategory ?? 'SHORT';
    void api.resolveSlots(channel.id, targetDate, category).then((res) => {
      setTargets((prev) => {
        const prevMap = new Map(prev.map((p) => [p.socialAccountId, p]));
        return res.slots.map((slot) => {
          const old = prevMap.get(slot.socialAccountId);
          let format = slot.format;
          if (
            !old &&
            format === 'FACEBOOK_REELS' &&
            asset &&
            asset.probe.durationSec > 90
          ) {
            format = 'FACEBOOK_VIDEO';
          }
          return {
            socialAccountId: slot.socialAccountId,
            accountName: slot.accountName,
            platform: slot.platform,
            format,
            targetDate: slot.targetDate ?? targetDate,
            localTime: slot.localTime,
            strategy: slot.strategy,
            enabled: old ? old.enabled : true,
            wasPastSlot: slot.wasPastSlot,
            nominalLocalTime: slot.nominalLocalTime,
            allowImmediate: false,
          };
        });
      });
    });
  }, [channel.id, targetDate, asset?.clipCategory, asset?.probe.durationSec]);

  function getTargetScheduledMs(t: TargetDraft): number {
    try {
      const iso = zonedDateTimeToUtcIso(
        t.targetDate,
        t.localTime,
        channel.timezone
      );
      return new Date(iso).getTime();
    } catch {
      return Number.NaN;
    }
  }

  function updateTargetDraft(
    socialAccountId: string,
    patch: Partial<
      Pick<
        TargetDraft,
        'format' | 'targetDate' | 'localTime' | 'enabled' | 'allowImmediate'
      >
    >
  ) {
    const now = new Date();
    const accMap = new Map(channel.accounts.map((a) => [a.id, a]));
    setTargets((prev) =>
      prev.map((item) => {
        if (item.socialAccountId !== socialAccountId) return item;
        const next: TargetDraft = { ...item, ...patch };
        if (
          patch.targetDate !== undefined ||
          patch.localTime !== undefined ||
          patch.format !== undefined
        ) {
          try {
            const iso = zonedDateTimeToUtcIso(
              next.targetDate,
              next.localTime,
              channel.timezone
            );
            const acc = accMap.get(item.socialAccountId);
            if (acc) {
              next.strategy =
                acc.connectionMode === 'UNIFIED_API'
                  ? 'JIT_PUBLISH'
                  : determinePublishStrategy(next.format, iso, acc, now);
            }
            if (new Date(iso).getTime() > now.getTime()) {
              next.allowImmediate = false;
            }
          } catch {
            // Keep existing strategy while editing partial time
          }
        }
        return next;
      })
    );
  }

  function scheduleTargetMinutesAhead(
    socialAccountId: string,
    minutesAhead = 15
  ) {
    const future = new Date(Date.now() + minutesAhead * 60_000);
    const parts = getLocalDateTimeParts(future, channel.timezone);
    updateTargetDraft(socialAccountId, {
      targetDate: parts.dateStr,
      localTime: parts.localTime,
      allowImmediate: false,
    });
  }

  const pastEnabledTargets = useMemo(() => {
    const nowMs = Date.now();
    return targets.filter((t) => {
      if (!t.enabled) return false;
      const ms = getTargetScheduledMs(t);
      return Number.isFinite(ms) && ms <= nowMs;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, channel.timezone]);

  const unconfirmedPastTargets = useMemo(
    () => pastEnabledTargets.filter((t) => !t.allowImmediate),
    [pastEnabledTargets]
  );

  const enabledFormats = useMemo(
    () => targets.filter((t) => t.enabled).map((t) => t.format),
    [targets]
  );

  useEffect(() => {
    if (enabledFormats.length > 0 && !enabledFormats.includes(activeTab)) {
      setActiveTab(enabledFormats[0]);
    }
  }, [enabledFormats, activeTab]);

  const allIssues = useMemo(() => {
    const out: ValidationIssue[] = [];
    for (const fmt of enabledFormats) {
      const m = platformMeta[fmt] as Record<string, unknown> | undefined;
      out.push(...validateFormatMetadata(fmt, m, asset?.probe));
    }
    return out;
  }, [enabledFormats, platformMeta, asset?.probe]);

  const hardErrors = allIssues.filter((i) => i.severity === 'error');

  const hasCaptionsForEnabled = useMemo(
    () =>
      enabledFormats.length > 0 &&
      enabledFormats.every((fmt) => Boolean(platformMeta[fmt])),
    [enabledFormats, platformMeta]
  );

  function applyVideoAnalysisToBrief(
    analysis: VideoAnalysisResult,
    forceReplaceTopic = false
  ) {
    const canReplaceTopic = forceReplaceTopic || !userEditedTopicRef.current;
    setBrief((prev) => ({
      ...prev,
      topic: canReplaceTopic ? analysis.topic : prev.topic,
      hook: canReplaceTopic ? analysis.hook : prev.hook,
      summary:
        canReplaceTopic || !prev.summary.trim()
          ? analysis.summary
          : prev.summary,
      visualSummary: analysis.visualSummary || prev.visualSummary,
      transcriptText: analysis.transcriptText || prev.transcriptText,
      keyPoints:
        canReplaceTopic || prev.keyPoints.length === 0
          ? analysis.keyPoints
          : prev.keyPoints,
      coreHashtags:
        canReplaceTopic || prev.coreHashtags.length === 0
          ? analysis.suggestedHashtags
          : prev.coreHashtags,
      language:
        !userSelectedLanguageRef.current && canReplaceTopic
          ? analysis.detectedLanguage
          : prev.language,
      tone: canReplaceTopic ? analysis.tone : prev.tone,
      isSyntheticMedia: analysis.isSyntheticMedia,
    }));
    if (canReplaceTopic) {
      setKeyPointsText(analysis.keyPoints.join('\n'));
      setHashtagsText(analysis.suggestedHashtags.join(' '));
      if (forceReplaceTopic) {
        userEditedTopicRef.current = false;
      }
    }
  }

  async function runVideoAnalysis(
    assetId: string,
    force = false,
    fallbackFilename?: string,
    explicitLang?: MetadataLanguage
  ) {
    setAnalyzingVideo(true);
    try {
      const targetLang = explicitLang ?? brief.language;
      const shouldSpecifyOutput = Boolean(
        explicitLang || userSelectedLanguageRef.current
      );
      const res = await api.analyzeMedia(assetId, {
        force,
        hintLanguage: targetLang,
        outputLanguage: shouldSpecifyOutput ? targetLang : undefined,
      });
      if (res.asset) {
        setAsset(res.asset);
        setExistingMedia((list) =>
          list.map((m) => (m.id === res.asset.id ? res.asset : m))
        );
      }
      if (res.analysis) {
        applyVideoAnalysisToBrief(res.analysis, force);
      } else if (fallbackFilename && !userEditedTopicRef.current) {
        const cleanTitle = fallbackFilename
          .replace(/\.[^.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim();
        setBrief((b) =>
          b.topic ? b : { ...b, topic: cleanTitle, hook: cleanTitle }
        );
      }
    } catch {
      if (fallbackFilename && !userEditedTopicRef.current) {
        const cleanTitle = fallbackFilename
          .replace(/\.[^.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim();
        setBrief((b) =>
          b.topic ? b : { ...b, topic: cleanTitle, hook: cleanTitle }
        );
      }
    } finally {
      setAnalyzingVideo(false);
    }
  }

  async function handleUploadFile(file: File) {
    setErrorMsg(null);
    setUploadPct(0);
    userEditedTopicRef.current = false;
    try {
      const res: MediaUploadResponse = await api.uploadMediaWithProgress(
        channel.id,
        file,
        setUploadPct
      );
      setAsset(res.asset);
      setUploadPct(null);
      setExistingMedia((list) => [res.asset, ...list]);
      void runVideoAnalysis(res.asset.id, false, file.name);
    } catch (err) {
      setUploadPct(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleOptimizeVideo() {
    if (!asset) return;
    setOptimizing(true);
    setErrorMsg(null);
    try {
      const res = await api.optimizeMedia(asset.id);
      setAsset(res.asset);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setOptimizing(false);
    }
  }

  async function handleUploadCustomCover(file: File) {
    if (!asset) return;
    setUploadingCover(true);
    setErrorMsg(null);
    try {
      const res = await api.uploadCustomCover(asset.id, file);
      setAsset(res.asset);
      setCoverVersion((v) => v + 1);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingCover(false);
    }
  }

  async function handleImportSyncCutInModal(ep: SyncCutEpisodeSummary) {
    setImportingEpId(ep.episodeId);
    setErrorMsg(null);
    try {
      const res = await api.importSyncCutEpisode({
        channelId: channel.id,
        episodeId: ep.episodeId,
        exportId: ep.exportId ?? undefined,
        language: userSelectedLanguageRef.current
          ? brief.language
          : channel.defaultLanguage,
      });
      setAsset(res.asset);
      setBrief(res.brief);
      setKeyPointsText((res.brief.keyPoints ?? []).join('\n'));
      setHashtagsText((res.brief.coreHashtags ?? []).join(' '));
      setPlatformMeta(res.metadata);
      setFallbackNotice(null);
      setCoverVersion((v) => v + 1);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingEpId(null);
    }
  }

  async function handleGenerateMetadata(
    advanceToStep2 = true,
    onlyFormats?: ContentFormat[],
    overrideLanguage?: MetadataLanguage,
    forceLockLanguage = false
  ) {
    const targetFormats =
      onlyFormats && onlyFormats.length > 0 ? onlyFormats : enabledFormats;
    if (targetFormats.length === 0) return;
    setGenerating(true);
    setErrorMsg(null);
    try {
      const effectiveLanguage = overrideLanguage ?? brief.language;
      const shouldLockLanguage =
        forceLockLanguage ||
        Boolean(overrideLanguage) ||
        userSelectedLanguageRef.current;
      const parsedBrief: MasterBrief = {
        ...brief,
        language: effectiveLanguage,
        keyPoints: keyPointsText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        coreHashtags: hashtagsText
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
      setBrief(parsedBrief);
      const res = await api.generateMetadata({
        channelId: channel.id,
        mediaAssetId: asset?.id,
        lockLanguage: shouldLockLanguage,
        formats: targetFormats,
        brief: parsedBrief,
      });
      setPlatformMeta((prev) => ({ ...prev, ...res.metadata }));
      if (res.resolvedBrief) {
        const nextBrief: MasterBrief = {
          ...res.resolvedBrief,
          topic: userEditedTopicRef.current
            ? parsedBrief.topic
            : res.resolvedBrief.topic,
          language: shouldLockLanguage
            ? parsedBrief.language
            : res.resolvedBrief.language,
        };
        setBrief(nextBrief);
        setKeyPointsText((nextBrief.keyPoints ?? []).join('\n'));
        setHashtagsText((nextBrief.coreHashtags ?? []).join(' '));
      }
      if (res.warning) {
        setFallbackNotice(res.warning);
      } else if (res.engineUsed === 'DETERMINISTIC') {
        setFallbackNotice('AI ตอบช้า ใช้ข้อความสำรองชั่วคราว (กดสร้างใหม่ได้)');
      } else {
        setFallbackNotice(null);
      }
      if (advanceToStep2) {
        setStep('2');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  }

  function handleSelectLanguage(
    nextLang: MetadataLanguage,
    autoRegenerateInStep2 = false
  ) {
    if (generating) return;
    userSelectedLanguageRef.current = true;
    setBrief((b) => ({ ...b, language: nextLang }));
    if (autoRegenerateInStep2 && enabledFormats.length > 0) {
      void handleGenerateMetadata(false, undefined, nextLang, true);
    }
  }

  async function handleGoStep2() {
    if (!hasCaptionsForEnabled && asset && enabledFormats.length > 0) {
      await handleGenerateMetadata(true);
    } else {
      setStep('2');
    }
  }

  function updateFormatMeta<K extends ContentFormat>(
    fmt: K,
    patch: Partial<NonNullable<PlatformMetadataMap[K]>>
  ) {
    setPlatformMeta((prev) => ({
      ...prev,
      [fmt]: { ...(prev[fmt] as object), ...patch },
    }));
  }

  function switchFbReelsToVideo() {
    setTargets((prev) =>
      prev.map((t) =>
        t.format === 'FACEBOOK_REELS'
          ? { ...t, format: 'FACEBOOK_VIDEO', strategy: 'NATIVE_PREUPLOAD' }
          : t
      )
    );
    const cur = platformMeta.FACEBOOK_REELS;
    if (cur && !platformMeta.FACEBOOK_VIDEO) {
      setPlatformMeta((prev) => ({
        ...prev,
        FACEBOOK_VIDEO: {
          title: cur.title || brief.topic || 'Facebook Video',
          description: cur.description || brief.summary || '',
        },
      }));
    }
    setActiveTab('FACEBOOK_VIDEO');
  }

  async function copyActivePlatformText() {
    const raw = platformMeta[activeTab] as Record<string, unknown> | undefined;
    if (!raw) return;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const body =
      activeTab === 'TIKTOK' || activeTab === 'INSTAGRAM_REELS'
        ? String(raw.caption ?? '').trim()
        : String(raw.description ?? '').trim();
    const combined = title && body ? `${title}\n\n${body}` : title || body;
    if (!combined) return;
    try {
      await navigator.clipboard.writeText(combined);
      setCopiedActive(true);
      setTimeout(() => setCopiedActive(false), 1600);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  async function handleSubmit() {
    if (!asset) {
      setErrorMsg('กรุณาเลือกไฟล์วิดีโอก่อน');
      setStep('1');
      return;
    }
    const chosen = targets.filter((t) => t.enabled);
    if (chosen.length === 0) {
      setErrorMsg('กรุณาเลือกอย่างน้อย 1 แพลตฟอร์ม');
      setStep('1');
      return;
    }
    if (unconfirmedPastTargets.length > 0) {
      setErrorMsg(
        `เวลาของ ${unconfirmedPastTargets
          .map((t) => `${t.platform} (${t.localTime})`)
          .join(', ')} ผ่านมาแล้ว กรุณาเลื่อนเวลาหรือยืนยันโพสต์ทันที`
      );
      setStep('1');
      return;
    }
    if (hardErrors.length > 0) {
      setErrorMsg(hardErrors[0].message);
      setStep('2');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      await api.createContent({
        draftContentId: prefill?.draftContentId,
        channelId: channel.id,
        mediaAssetId: asset.id,
        targetDate,
        masterBrief: {
          ...brief,
          keyPoints: keyPointsText
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
          coreHashtags: hashtagsText
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
        platformMetadata: platformMeta,
        targets: chosen.map((t) => ({
          socialAccountId: t.socialAccountId,
          format: t.format,
          targetDate: t.targetDate,
          localTime: t.localTime,
          allowImmediate: Boolean(t.allowImmediate),
        })),
      });
      await onCreated();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const tiktokAccount = channel.accounts.find((a) => a.platform === 'TIKTOK');
  const tiktokPrivacyOpts = tiktokAccount?.creatorInfo?.privacyLevelOptions ?? [
    'PUBLIC_TO_EVERYONE',
    'MUTUAL_FOLLOW_FRIENDS',
    'SELF_ONLY',
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-3 backdrop-blur-sm md:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[22px] border bg-apple-window shadow-apple-sheet"
        style={{ borderColor: 'var(--separator)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sheet Header + 2-Step Apple Segmented Stepper */}
        <div
          className="apple-glass flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4"
          style={{ borderColor: 'var(--separator)' }}
        >
          <div className="flex items-center gap-2.5">
            <span
              className="h-3 w-3 rounded-full"
              style={{ backgroundColor: channel.color }}
            />
            <div>
              <h2 className="apple-headline text-[15px] text-apple-label">
                ลงคลิป — {channel.name}
              </h2>
              <p className="text-[11px] text-apple-secondary tabular-nums">
                {targetDate} • {enabledFormats.length} แพลตฟอร์ม
              </p>
            </div>
          </div>

          <SegmentedControl<SheetStep>
            size="sm"
            value={step}
            onChange={(next) => {
              if (next === '2') {
                void handleGoStep2();
              } else {
                setStep('1');
              }
            }}
            options={[
              { value: '1', label: '1. วิดีโอและเวลา' },
              {
                value: '2',
                label: '2. แคปชั่นและโพสต์',
                dot: hardErrors.length > 0,
              },
            ]}
          />

          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-apple-grouped p-1.5 text-apple-secondary transition hover:text-apple-label"
            aria-label="ปิด"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* STEP 1: Video, Brief & Platform Times */}
          {step === '1' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left Column: Video Picker / Preview + Essential Brief */}
              <div className="space-y-4 lg:col-span-6">
                {!asset ? (
                  <div className="space-y-4">
                    <SegmentedControl
                      size="sm"
                      value={sourceTab}
                      onChange={setSourceTab}
                      options={[
                        { value: 'upload', label: 'อัปโหลด' },
                        {
                          value: 'synccut',
                          label: `SyncCut (${synccutEpisodes.length})`,
                        },
                        {
                          value: 'library',
                          label: `คลัง (${existingMedia.length})`,
                        },
                      ]}
                    />

                    {sourceTab === 'upload' && (
                      <>
                        <label
                          onDragOver={(e) => {
                            e.preventDefault();
                            setIsDraggingFile(true);
                          }}
                          onDragLeave={() => setIsDraggingFile(false)}
                          onDrop={(e) => {
                            e.preventDefault();
                            setIsDraggingFile(false);
                            const f = e.dataTransfer.files?.[0];
                            if (f) void handleUploadFile(f);
                          }}
                          className={`flex cursor-pointer flex-col items-center justify-center rounded-[18px] border-2 border-dashed p-8 text-center transition ${
                            isDraggingFile
                              ? 'border-apple-blue bg-apple-blue/5'
                              : 'bg-apple-grouped/50 hover:border-apple-blue'
                          }`}
                          style={{
                            borderColor: isDraggingFile
                              ? 'var(--apple-blue)'
                              : 'var(--separator-strong)',
                          }}
                        >
                          <div
                            className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl text-white shadow-sm"
                            style={{ backgroundColor: 'var(--apple-blue)' }}
                          >
                            <Upload className="h-6 w-6" />
                          </div>
                          <span className="text-[14px] font-semibold text-apple-label">
                            เลือกหรือลากไฟล์วิดีโอมาวาง
                          </span>
                          <span className="mt-1 text-[12px] text-apple-secondary">
                            .mp4 / .mov
                          </span>
                          <input
                            type="file"
                            accept="video/*"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadFile(f);
                            }}
                          />
                        </label>

                        {uploadPct !== null && (
                          <div className="apple-card space-y-1.5 p-3.5">
                            <div className="flex justify-between text-[12px] font-medium text-apple-label tabular-nums">
                              <span>กำลังอัปโหลด...</span>
                              <span>{uploadPct}%</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-apple-grouped">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${uploadPct}%`,
                                  backgroundColor: 'var(--apple-blue)',
                                }}
                              />
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {sourceTab === 'synccut' && (
                      <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                        {synccutEpisodes.length === 0 ? (
                          <p className="apple-card p-6 text-center text-[12px] text-apple-tertiary">
                            ยังไม่มีคลิปที่ Export จาก SyncCut
                          </p>
                        ) : (
                          synccutEpisodes.map((ep) => (
                            <button
                              key={ep.episodeId}
                              type="button"
                              disabled={importingEpId === ep.episodeId}
                              onClick={() => void handleImportSyncCutInModal(ep)}
                              className="apple-card flex w-full items-center gap-3 p-2.5 text-left transition hover:border-apple-blue"
                            >
                              {ep.hasCover ? (
                                <img
                                  src={`/api/integrations/synccut/episodes/${ep.episodeId}/cover`}
                                  alt={ep.cleanTitle}
                                  className="h-14 w-11 shrink-0 rounded-lg bg-black object-cover"
                                />
                              ) : (
                                <div className="flex h-14 w-11 shrink-0 items-center justify-center rounded-lg bg-apple-grouped">
                                  <Film className="h-4 w-4 text-apple-secondary" />
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[12.5px] font-semibold text-apple-label">
                                  {ep.cleanTitle}
                                </p>
                                <p className="text-[11px] text-apple-secondary tabular-nums">
                                  {ep.aspectRatio}
                                  {ep.durationSec !== null
                                    ? ` • ${Math.round(ep.durationSec)}s`
                                    : ''}
                                </p>
                              </div>
                              <span className="shrink-0 text-[11px] font-semibold text-apple-blue">
                                {importingEpId === ep.episodeId
                                  ? 'กำลังนำเข้า...'
                                  : 'เลือก'}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}

                    {sourceTab === 'library' && (
                      <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto pr-1">
                        {existingMedia.length === 0 ? (
                          <p className="apple-card col-span-2 p-6 text-center text-[12px] text-apple-tertiary">
                            ยังไม่มีวิดีโอในคลัง
                          </p>
                        ) : (
                          existingMedia.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                userEditedTopicRef.current = false;
                                setAsset(m);
                                if (m.sourceMeta?.videoAnalysis) {
                                  applyVideoAnalysisToBrief(
                                    m.sourceMeta.videoAnalysis,
                                    false
                                  );
                                } else {
                                  void runVideoAnalysis(m.id, false, m.originalFilename);
                                }
                              }}
                              className="apple-card flex items-center gap-2.5 p-2 text-left transition hover:border-apple-blue"
                            >
                              {m.customCoverKey ? (
                                <img
                                  src={`/api/media/${m.id}/custom-cover`}
                                  alt={m.originalFilename}
                                  className="h-10 w-10 shrink-0 rounded-lg object-cover"
                                />
                              ) : m.thumbnailPaths[0] ? (
                                <img
                                  src={`/api/media/${m.id}/thumbnail/0`}
                                  alt={m.originalFilename}
                                  className="h-10 w-10 shrink-0 rounded-lg object-cover"
                                />
                              ) : (
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-apple-grouped">
                                  <Film className="h-4 w-4 text-apple-secondary" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="truncate text-[12px] font-medium text-apple-label">
                                  {m.originalFilename}
                                </p>
                                <p className="text-[10.5px] text-apple-secondary tabular-nums">
                                  {Math.round(m.probe.durationSec)}s •{' '}
                                  {m.orientation}
                                </p>
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="apple-card space-y-3 overflow-hidden p-3.5">
                    <div className="overflow-hidden rounded-[12px] bg-black">
                      <video
                        src={`/api/media/${asset.id}/stream`}
                        controls
                        className="max-h-56 w-full object-contain"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      <span className="font-medium text-apple-secondary tabular-nums">
                        {asset.probe.width}×{asset.probe.height} •{' '}
                        {Math.round(asset.probe.durationSec)}s •{' '}
                        {(asset.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB
                      </span>
                      <button
                        type="button"
                        onClick={() => setAsset(null)}
                        className="text-[12px] font-medium text-apple-blue hover:underline"
                      >
                        เปลี่ยนไฟล์
                      </button>
                    </div>

                    {/* Cover */}
                    <div
                      className="flex items-center justify-between gap-3 rounded-[12px] border bg-apple-grouped/50 p-2.5"
                      style={{ borderColor: 'var(--separator)' }}
                    >
                      <div className="flex items-center gap-2.5">
                        {asset.customCoverKey ? (
                          <img
                            src={`/api/media/${asset.id}/custom-cover?v=${coverVersion}`}
                            alt="Cover"
                            className="h-12 w-10 shrink-0 rounded-lg border object-cover"
                            style={{ borderColor: 'var(--apple-green)' }}
                          />
                        ) : (
                          <div
                            className="flex h-12 w-10 shrink-0 items-center justify-center rounded-lg border bg-apple-card"
                            style={{ borderColor: 'var(--separator)' }}
                          >
                            <ImagePlus className="h-4 w-4 text-apple-tertiary" />
                          </div>
                        )}
                        <p className="text-[12px] font-medium text-apple-label">
                          {asset.customCoverKey
                            ? 'หน้าปกคลิป'
                            : 'ยังไม่มีหน้าปก'}
                        </p>
                      </div>

                      <label className="apple-btn-secondary cursor-pointer py-1 px-2.5 text-[11px]">
                        <ImagePlus className="h-3.5 w-3.5 text-apple-blue" />
                        {uploadingCover
                          ? 'กำลังอัปโหลด...'
                          : asset.customCoverKey
                            ? 'เปลี่ยนปก'
                            : 'เพิ่มปก'}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadCustomCover(f);
                          }}
                        />
                      </label>
                    </div>

                    {!asset.customCoverKey && asset.thumbnailPaths.length > 0 && (
                      <div>
                        <p className="mb-1.5 text-[11px] font-medium text-apple-secondary">
                          เลือกเฟรมจากวิดีโอ
                        </p>
                        <div className="grid grid-cols-4 gap-2">
                          {asset.thumbnailPaths.map((_, idx) => {
                            const selected =
                              (platformMeta.YOUTUBE_SHORTS?.thumbnailIndex ??
                                platformMeta.YOUTUBE_LONG?.thumbnailIndex ??
                                0) === idx;
                            return (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => {
                                  if (platformMeta.YOUTUBE_SHORTS) {
                                    updateFormatMeta('YOUTUBE_SHORTS', {
                                      thumbnailIndex: idx,
                                    });
                                  }
                                  if (platformMeta.YOUTUBE_LONG) {
                                    updateFormatMeta('YOUTUBE_LONG', {
                                      thumbnailIndex: idx,
                                    });
                                  }
                                }}
                                className={`overflow-hidden rounded-[10px] border-2 transition ${
                                  selected
                                    ? 'border-apple-blue ring-2 ring-apple-blue/25'
                                    : 'border-transparent opacity-75 hover:opacity-100'
                                }`}
                              >
                                <img
                                  src={`/api/media/${asset.id}/thumbnail/${idx}`}
                                  alt={`Frame ${idx + 1}`}
                                  className="h-14 w-full object-cover"
                                />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Faststart warning: ONLY show when action needed */}
                    {asset.probe.hasFaststartMoov === false && (
                      <div className="flex items-center justify-between rounded-[11px] bg-amber-500/10 px-3 py-2">
                        <span className="text-[11.5px] font-medium text-apple-orange">
                          ไฟล์ยังไม่ได้จัดเรียงสำหรับสตรีมมิง
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleOptimizeVideo()}
                          disabled={optimizing}
                          className="apple-btn-secondary py-1 px-3 text-[11.5px]"
                        >
                          <Wand2 className="h-3 w-3" />
                          {optimizing
                            ? 'กำลังปรับไฟล์...'
                            : 'ปรับไฟล์ให้พร้อมโพสต์'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Essential Brief (inline in Step 1) */}
                <InsetGroup title="เนื้อหาคลิป">
                  <InsetRow className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[12px] font-medium text-apple-secondary">
                        หัวข้อคลิป
                      </label>
                      {asset &&
                        (analyzingVideo ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-apple-blue">
                            <Sparkles className="h-3 w-3 animate-pulse" />
                            กำลังวิเคราะห์ภาพและเสียง...
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void runVideoAnalysis(
                                asset.id,
                                true,
                                asset.originalFilename
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-apple-blue hover:underline"
                          >
                            <Sparkles className="h-3 w-3" />
                            วิเคราะห์จากคลิป
                          </button>
                        ))}
                    </div>
                    <input
                      value={brief.topic}
                      onChange={(e) => {
                        userEditedTopicRef.current = true;
                        setBrief((b) => ({ ...b, topic: e.target.value }));
                      }}
                      placeholder={
                        analyzingVideo
                          ? 'กำลังดูภาพและฟังเสียงในคลิป...'
                          : 'คลิปนี้เกี่ยวกับอะไร?'
                      }
                      className="apple-input"
                    />
                  </InsetRow>
                  <InsetRow className="flex items-center justify-between gap-3">
                    <span className="text-[12px] font-medium text-apple-secondary">
                      ภาษาชื่อคลิปและคำอธิบาย
                    </span>
                    <SegmentedControl<MetadataLanguage>
                      size="sm"
                      value={brief.language}
                      onChange={(val) => handleSelectLanguage(val, false)}
                      options={[
                        { value: 'th', label: 'ไทย' },
                        { value: 'en', label: 'English' },
                        { value: 'bilingual', label: 'ไทย + EN' },
                      ]}
                    />
                  </InsetRow>
                  <InsetRow>
                    <details className="group">
                      <summary className="cursor-pointer select-none text-[12px] font-medium text-apple-blue hover:underline">
                        รายละเอียดบรีฟเพิ่มเติม
                      </summary>
                      <div className="mt-3 space-y-3">
                        <div className="space-y-1">
                          <label className="text-[11.5px] font-medium text-apple-secondary">
                            Hook
                          </label>
                          <input
                            value={brief.hook}
                            onChange={(e) =>
                              setBrief((b) => ({ ...b, hook: e.target.value }))
                            }
                            className="apple-input"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11.5px] font-medium text-apple-secondary">
                            สรุปเนื้อหา
                          </label>
                          <textarea
                            rows={2}
                            value={brief.summary}
                            onChange={(e) =>
                              setBrief((b) => ({
                                ...b,
                                summary: e.target.value,
                              }))
                            }
                            className="apple-input"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11.5px] font-medium text-apple-secondary">
                            จุดเด่น
                          </label>
                          <textarea
                            rows={2}
                            value={keyPointsText}
                            onChange={(e) => setKeyPointsText(e.target.value)}
                            className="apple-input"
                          />
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="space-y-1">
                            <label className="text-[11.5px] font-medium text-apple-secondary">
                              Hashtags หลัก
                            </label>
                            <input
                              value={hashtagsText}
                              onChange={(e) => setHashtagsText(e.target.value)}
                              className="apple-input"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11.5px] font-medium text-apple-secondary">
                              Call to Action
                            </label>
                            <input
                              value={brief.cta}
                              onChange={(e) =>
                                setBrief((b) => ({ ...b, cta: e.target.value }))
                              }
                              className="apple-input"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="space-y-1">
                            <label className="text-[11.5px] font-medium text-apple-secondary">
                              โทนเสียง
                            </label>
                            <select
                              value={brief.tone}
                              onChange={(e) =>
                                setBrief((b) => ({
                                  ...b,
                                  tone: e.target.value as ToneStyle,
                                }))
                              }
                              className="apple-input"
                            >
                              <option value="FRIENDLY">เป็นกันเอง</option>
                              <option value="STORY">เล่าเรื่อง / ซีรีส์</option>
                              <option value="EDUCATIONAL">ให้ความรู้</option>
                              <option value="ENTERTAINING">สนุกสนาน</option>
                              <option value="PROFESSIONAL">ทางการ</option>
                              <option value="URGENT_HOOK">พาดหัวแรง</option>
                            </select>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11.5px] font-medium text-apple-secondary">
                              ชื่อซีรีส์
                            </label>
                            <input
                              value={brief.series || ''}
                              onChange={(e) =>
                                setBrief((b) => ({
                                  ...b,
                                  series: e.target.value,
                                }))
                              }
                              className="apple-input"
                            />
                          </div>
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11.5px] font-medium text-apple-secondary">
                            Chapters
                          </label>
                          <input
                            value={brief.timestampsText || ''}
                            onChange={(e) =>
                              setBrief((b) => ({
                                ...b,
                                timestampsText: e.target.value,
                              }))
                            }
                            placeholder="00:00 เกริ่นนำ | 01:20 ขั้นตอน"
                            className="apple-input"
                          />
                        </div>
                      </div>
                    </details>
                  </InsetRow>
                </InsetGroup>
              </div>

              {/* Right Column: Date & Platform Targets */}
              <div className="space-y-4 lg:col-span-6">
                <InsetGroup>
                  <InsetRow className="flex items-center justify-between">
                    <span className="text-[13px] font-medium text-apple-label">
                      วันที่
                    </span>
                    <input
                      type="date"
                      value={targetDate}
                      onChange={(e) => setTargetDate(e.target.value)}
                      className="apple-input w-auto tabular-nums"
                    />
                  </InsetRow>
                </InsetGroup>

                <InsetGroup title="แพลตฟอร์มและเวลา">
                  {targets.map((t) => {
                    const fbTooLong =
                      t.format === 'FACEBOOK_REELS' &&
                      asset &&
                      asset.probe.durationSec > 90;
                    const schedMs = getTargetScheduledMs(t);
                    const isPastDue =
                      t.enabled &&
                      Number.isFinite(schedMs) &&
                      schedMs <= Date.now();
                    const isAutoShifted =
                      t.wasPastSlot && t.targetDate !== targetDate && !isPastDue;

                    return (
                      <InsetRow key={t.socialAccountId} className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <AppleSwitch
                              checked={t.enabled}
                              onChange={(val) =>
                                updateTargetDraft(t.socialAccountId, {
                                  enabled: val,
                                })
                              }
                            />
                            <PlatformPill platform={t.platform} />
                            <select
                              value={t.format}
                              disabled={!t.enabled}
                              onChange={(e) =>
                                updateTargetDraft(t.socialAccountId, {
                                  format: e.target.value as ContentFormat,
                                })
                              }
                              className="apple-input w-auto py-1 text-[12px]"
                            >
                              {t.platform === 'YOUTUBE' && (
                                <>
                                  <option value="YOUTUBE_SHORTS">Shorts</option>
                                  <option value="YOUTUBE_LONG">คลิปยาว</option>
                                </>
                              )}
                              {t.platform === 'TIKTOK' && (
                                <option value="TIKTOK">TikTok</option>
                              )}
                              {t.platform === 'INSTAGRAM' && (
                                <option value="INSTAGRAM_REELS">
                                  IG Reels
                                </option>
                              )}
                              {t.platform === 'FACEBOOK' && (
                                <>
                                  <option value="FACEBOOK_REELS">Reels</option>
                                  <option value="FACEBOOK_VIDEO">
                                    วิดีโอเพจ
                                  </option>
                                </>
                              )}
                            </select>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <input
                              type="date"
                              value={t.targetDate}
                              disabled={!t.enabled}
                              onChange={(e) =>
                                updateTargetDraft(t.socialAccountId, {
                                  targetDate: e.target.value,
                                })
                              }
                              className="apple-input w-auto py-1 text-[11.5px] tabular-nums"
                            />
                            <input
                              type="time"
                              value={t.localTime}
                              disabled={!t.enabled}
                              onChange={(e) =>
                                updateTargetDraft(t.socialAccountId, {
                                  localTime: e.target.value,
                                })
                              }
                              className="apple-input w-auto py-1 text-[12px] font-semibold tabular-nums"
                            />
                          </div>
                        </div>

                        {isAutoShifted && t.enabled && (
                          <div
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-3 py-1.5 text-[11.5px]"
                            style={{
                              backgroundColor: 'rgba(255, 149, 0, 0.12)',
                              color: 'var(--apple-orange)',
                            }}
                          >
                            <span>
                              เลยเวลาวันนี้แล้ว · เลื่อนเป็น {t.targetDate}{' '}
                              {t.localTime}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                scheduleTargetMinutesAhead(t.socialAccountId, 15)
                              }
                              className="font-semibold underline"
                            >
                              ลงใน 15 นาที
                            </button>
                          </div>
                        )}

                        {isPastDue && (
                          <div
                            className="space-y-1.5 rounded-[10px] px-3 py-2 text-[11.5px]"
                            style={{
                              backgroundColor: 'rgba(255, 59, 48, 0.10)',
                              color: 'var(--apple-red)',
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span>
                                เลยเวลาที่เลือกแล้ว ({t.localTime})
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  scheduleTargetMinutesAhead(
                                    t.socialAccountId,
                                    15
                                  )
                                }
                                className="font-semibold underline"
                              >
                                เลื่อน +15 นาที
                              </button>
                            </div>
                            <label className="flex cursor-pointer select-none items-center gap-2 text-[11.5px] font-medium">
                              <input
                                type="checkbox"
                                checked={Boolean(t.allowImmediate)}
                                onChange={(e) =>
                                  updateTargetDraft(t.socialAccountId, {
                                    allowImmediate: e.target.checked,
                                  })
                                }
                              />
                              <span>ยืนยันโพสต์ทันที</span>
                            </label>
                          </div>
                        )}

                        {fbTooLong && t.enabled && (
                          <div
                            className="flex items-center justify-between rounded-[10px] px-3 py-1.5 text-[11.5px]"
                            style={{
                              backgroundColor: 'rgba(255, 149, 0, 0.12)',
                              color: 'var(--apple-orange)',
                            }}
                          >
                            <span>
                              ยาว {Math.round(asset.probe.durationSec)}s เกิน
                              Reels (90s)
                            </span>
                            <button
                              type="button"
                              onClick={switchFbReelsToVideo}
                              className="inline-flex items-center gap-1 font-semibold underline"
                            >
                              <ArrowRightLeft className="h-3 w-3" />
                              สลับเป็นวิดีโอเพจ
                            </button>
                          </div>
                        )}
                      </InsetRow>
                    );
                  })}
                </InsetGroup>
              </div>
            </div>
          )}

          {/* STEP 2: Per-Platform Captions & Publish */}
          {step === '2' && (
            <div className="mx-auto max-w-3xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <SegmentedControl
                  size="sm"
                  value={activeTab}
                  onChange={setActiveTab}
                  options={enabledFormats.map((fmt) => ({
                    value: fmt,
                    label: FORMAT_LABELS[fmt],
                    dot: allIssues.some(
                      (i) => i.format === fmt && i.severity === 'error'
                    ),
                  }))}
                />

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11.5px] font-medium text-apple-secondary">
                      ภาษา:
                    </span>
                    <SegmentedControl<MetadataLanguage>
                      size="sm"
                      value={brief.language}
                      onChange={(val) => handleSelectLanguage(val, true)}
                      options={[
                        { value: 'th', label: 'ไทย' },
                        { value: 'en', label: 'EN' },
                        { value: 'bilingual', label: 'ไทย+EN' },
                      ]}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyActivePlatformText()}
                    className="apple-btn-secondary text-[12px]"
                  >
                    {copiedActive ? (
                      <Check className="h-3.5 w-3.5 text-apple-green" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedActive ? 'คัดลอกแล้ว' : 'คัดลอก'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleGenerateMetadata(false, [activeTab])
                    }
                    disabled={generating}
                    className="apple-btn-secondary text-[12px]"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-apple-blue" />
                    {generating ? 'กำลังสร้าง...' : 'สร้างแท็บนี้ใหม่'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleGenerateMetadata(false)}
                    disabled={generating}
                    className="apple-btn-secondary text-[12px]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-apple-blue" />
                    {generating ? 'กำลังสร้าง...' : 'สร้างใหม่ทั้งหมด'}
                  </button>
                </div>
              </div>

              {fallbackNotice && (
                <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-medium text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>{fallbackNotice}</span>
                </div>
              )}

              {(activeTab === 'YOUTUBE_SHORTS' ||
                activeTab === 'YOUTUBE_LONG') && (
                <YouTubeEditor
                  format={activeTab}
                  meta={
                    (platformMeta[activeTab] as YouTubeMetadata | undefined) ?? {
                      title: brief.topic || '',
                      description: brief.summary || '',
                      tags: [],
                      categoryId: '22',
                      privacyStatus: 'public',
                      madeForKids: false,
                      notifySubscribers: true,
                    }
                  }
                  onChange={(next) => updateFormatMeta(activeTab, next)}
                />
              )}

              {activeTab === 'TIKTOK' && (
                <TikTokEditor
                  meta={
                    (platformMeta.TIKTOK as TikTokMetadata | undefined) ?? {
                      caption: brief.hook || brief.topic || '',
                      privacyLevel:
                        tiktokPrivacyOpts[0] ?? 'PUBLIC_TO_EVERYONE',
                      allowComment: true,
                      allowDuet: true,
                      allowStitch: true,
                      brandOrganicToggle: false,
                      brandContentToggle: false,
                      isAigc: false,
                      coverTimestampMs: 0,
                    }
                  }
                  privacyOptions={tiktokPrivacyOpts}
                  creatorInfo={tiktokAccount?.creatorInfo ?? null}
                  onChange={(next) => updateFormatMeta('TIKTOK', next)}
                />
              )}

              {activeTab === 'INSTAGRAM_REELS' && (
                <InstagramEditor
                  meta={
                    (platformMeta.INSTAGRAM_REELS as
                      | InstagramReelsMetadata
                      | undefined) ?? {
                      caption: brief.hook || brief.topic || '',
                      shareToFeed: true,
                      thumbOffsetMs: 0,
                    }
                  }
                  onChange={(next) =>
                    updateFormatMeta('INSTAGRAM_REELS', next)
                  }
                />
              )}

              {(activeTab === 'FACEBOOK_REELS' ||
                activeTab === 'FACEBOOK_VIDEO') && (
                <FacebookEditor
                  format={activeTab}
                  meta={
                    (platformMeta[activeTab] as
                      | FacebookReelsMetadata
                      | FacebookVideoMetadata
                      | undefined) ?? {
                      title: brief.topic || '',
                      description: brief.summary || '',
                    }
                  }
                  onChange={(next) => updateFormatMeta(activeTab, next)}
                />
              )}

              {allIssues.length > 0 && (
                <div className="apple-card space-y-1.5 p-3.5">
                  {allIssues.map((iss, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2 text-[12px]"
                      style={{
                        color:
                          iss.severity === 'error'
                            ? 'var(--apple-red)'
                            : 'var(--apple-orange)',
                      }}
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        <strong>[{FORMAT_LABELS[iss.format]}]</strong>{' '}
                        {iss.message}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sheet Footer */}
        <div
          className="apple-glass flex flex-wrap items-center justify-between gap-3 border-t px-6 py-3.5"
          style={{ borderColor: 'var(--separator)' }}
        >
          <div className="text-[12px]">
            {errorMsg ? (
              <span className="font-medium text-apple-red">{errorMsg}</span>
            ) : unconfirmedPastTargets.length > 0 ? (
              <span className="font-medium text-apple-red">
                มี {unconfirmedPastTargets.length} แพลตฟอร์มที่เลยเวลาแล้ว
              </span>
            ) : hardErrors.length === 0 && asset ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-apple-green">
                <CheckCircle2 className="h-4 w-4" />
                พร้อมลง {enabledFormats.length} แพลตฟอร์ม
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {step === '2' ? (
              <button
                type="button"
                onClick={() => setStep('1')}
                className="apple-btn-secondary"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                ย้อนกลับ
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleGoStep2()}
                disabled={generating || enabledFormats.length === 0}
                className="apple-btn-secondary"
              >
                {generating
                  ? 'กำลังสร้าง...'
                  : hasCaptionsForEnabled
                    ? 'ถัดไป'
                    : 'สร้างแคปชั่นและไปต่อ'}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={submitting || !asset || hardErrors.length > 0}
              className="apple-btn-primary"
            >
              <Film className="h-4 w-4" />
              {submitting ? 'กำลังบันทึก...' : 'ตั้งเวลาลงคลิป'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function LimitBar({
  label,
  current,
  max,
  recommendedMax,
}: {
  label: string;
  current: number;
  max: number;
  recommendedMax?: number;
}) {
  const over = current > max;
  const overRec =
    !over && recommendedMax !== undefined && current > recommendedMax;
  const pct = Math.min(100, Math.round((current / max) * 100));
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-2 text-[11.5px]">
        <span className="font-medium text-apple-secondary">{label}</span>
        <span
          className={`font-medium tabular-nums ${
            over
              ? 'text-apple-red'
              : overRec
                ? 'text-apple-orange'
                : 'text-apple-tertiary'
          }`}
        >
          {current.toLocaleString()} / {max.toLocaleString()}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-apple-grouped">
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${pct}%`,
            backgroundColor: over
              ? 'var(--apple-red)'
              : overRec
                ? 'var(--apple-orange)'
                : 'var(--apple-blue)',
          }}
        />
      </div>
    </div>
  );
}

function YouTubeEditor({
  format,
  meta,
  onChange,
}: {
  format: 'YOUTUBE_SHORTS' | 'YOUTUBE_LONG';
  meta: YouTubeMetadata;
  onChange: (patch: Partial<YouTubeMetadata>) => void;
}) {
  const descBytes = utf8ByteLength(meta.description);
  const tagsLen = calculateYouTubeTagsLength(meta.tags ?? []);

  return (
    <InsetGroup title={FORMAT_LABELS[format]}>
      <InsetRow className="space-y-2">
        <LimitBar
          label="ชื่อคลิป"
          current={meta.title.length}
          max={100}
          recommendedMax={format === 'YOUTUBE_SHORTS' ? 55 : 72}
        />
        <input
          value={meta.title}
          onChange={(e) => onChange({ title: e.target.value })}
          className="apple-input"
        />
      </InsetRow>
      <InsetRow className="space-y-2">
        <LimitBar label="คำอธิบาย" current={descBytes} max={5000} />
        <textarea
          rows={5}
          value={meta.description}
          onChange={(e) => onChange({ description: e.target.value })}
          className="apple-input"
        />
      </InsetRow>
      <InsetRow>
        <details>
          <summary className="cursor-pointer select-none text-[12px] font-medium text-apple-blue hover:underline">
            ตัวเลือกเพิ่มเติม
          </summary>
          <div className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <LimitBar label="Tags (คั่นด้วย ,)" current={tagsLen} max={500} />
              <input
                value={(meta.tags ?? []).join(', ')}
                onChange={(e) =>
                  onChange({
                    tags: e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
                className="apple-input"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-apple-secondary">
                หมวดหมู่
              </label>
              <select
                value={meta.categoryId || '22'}
                onChange={(e) => onChange({ categoryId: e.target.value })}
                className="apple-input"
              >
                <option value="27">การศึกษา &amp; ความรู้</option>
                <option value="24">บันเทิง &amp; เรื่องเล่า</option>
                <option value="28">วิทยาศาสตร์ &amp; เทคโนโลยี</option>
                <option value="22">ผู้คน &amp; บล็อก</option>
                <option value="1">ภาพยนตร์ &amp; แอนิเมชัน</option>
                <option value="25">ข่าว &amp; การเมือง</option>
              </select>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                แจ้งเตือนผู้ติดตาม
              </span>
              <AppleSwitch
                checked={meta.notifySubscribers}
                onChange={(v) => onChange({ notifySubscribers: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                สร้างมาเพื่อเด็ก
              </span>
              <AppleSwitch
                checked={meta.madeForKids}
                onChange={(v) => onChange({ madeForKids: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                ติดป้ายเนื้อหา AI
              </span>
              <AppleSwitch
                checked={Boolean(meta.containsSyntheticMedia)}
                onChange={(v) => onChange({ containsSyntheticMedia: v })}
              />
            </div>
          </div>
        </details>
      </InsetRow>
    </InsetGroup>
  );
}

function TikTokEditor({
  meta,
  privacyOptions,
  creatorInfo,
  onChange,
}: {
  meta: TikTokMetadata;
  privacyOptions: TikTokMetadata['privacyLevel'][];
  creatorInfo: ChannelWithAccounts['accounts'][number]['creatorInfo'];
  onChange: (patch: Partial<TikTokMetadata>) => void;
}) {
  return (
    <InsetGroup title="TikTok">
      <InsetRow className="space-y-2">
        <LimitBar
          label="แคปชั่น"
          current={meta.caption.length}
          max={2200}
          recommendedMax={300}
        />
        <textarea
          rows={5}
          value={meta.caption}
          onChange={(e) => onChange({ caption: e.target.value })}
          className="apple-input"
        />
      </InsetRow>
      <InsetRow>
        <details>
          <summary className="cursor-pointer select-none text-[12px] font-medium text-apple-blue hover:underline">
            ตัวเลือกเพิ่มเติม
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-apple-secondary">
                  ความเป็นส่วนตัว
                </label>
                <select
                  value={meta.privacyLevel}
                  onChange={(e) =>
                    onChange({
                      privacyLevel: e.target
                        .value as TikTokMetadata['privacyLevel'],
                    })
                  }
                  className="apple-input"
                >
                  {privacyOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {TIKTOK_PRIVACY_LABELS[opt] ?? opt}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-apple-secondary">
                  เวลาหน้าปก (ms)
                </label>
                <input
                  type="number"
                  min={0}
                  step={500}
                  value={meta.coverTimestampMs}
                  onChange={(e) =>
                    onChange({ coverTimestampMs: Number(e.target.value) || 0 })
                  }
                  className="apple-input tabular-nums"
                />
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                อนุญาตคอมเมนต์
              </span>
              <AppleSwitch
                disabled={creatorInfo?.commentDisabled}
                checked={meta.allowComment}
                onChange={(v) => onChange({ allowComment: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">อนุญาต Duet</span>
              <AppleSwitch
                disabled={creatorInfo?.duetDisabled}
                checked={meta.allowDuet}
                onChange={(v) => onChange({ allowDuet: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                อนุญาต Stitch
              </span>
              <AppleSwitch
                disabled={creatorInfo?.stitchDisabled}
                checked={meta.allowStitch}
                onChange={(v) => onChange({ allowStitch: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                โปรโมตแบรนด์ตัวเอง
              </span>
              <AppleSwitch
                checked={meta.brandOrganicToggle}
                onChange={(v) => onChange({ brandOrganicToggle: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                คอนเทนต์สปอนเซอร์
              </span>
              <AppleSwitch
                checked={meta.brandContentToggle}
                onChange={(v) => onChange({ brandContentToggle: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                ติดป้ายเนื้อหา AI
              </span>
              <AppleSwitch
                checked={meta.isAigc}
                onChange={(v) => onChange({ isAigc: v })}
              />
            </div>
          </div>
        </details>
      </InsetRow>
    </InsetGroup>
  );
}

function InstagramEditor({
  meta,
  onChange,
}: {
  meta: InstagramReelsMetadata;
  onChange: (patch: Partial<InstagramReelsMetadata>) => void;
}) {
  const hashCount = extractHashtags(meta.caption).length;

  return (
    <InsetGroup title="Instagram Reels">
      <InsetRow className="space-y-2">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="font-medium text-apple-secondary">แคปชั่น</span>
          <span
            className={`tabular-nums ${
              meta.caption.length > 300 || hashCount > 5
                ? 'font-medium text-apple-orange'
                : 'text-apple-tertiary'
            }`}
          >
            {meta.caption.length}/2,200 • #{hashCount}
          </span>
        </div>
        <textarea
          rows={5}
          value={meta.caption}
          onChange={(e) => onChange({ caption: e.target.value })}
          className="apple-input"
        />
      </InsetRow>
      <InsetRow>
        <details>
          <summary className="cursor-pointer select-none text-[12px] font-medium text-apple-blue hover:underline">
            ตัวเลือกเพิ่มเติม
          </summary>
          <div className="mt-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                แชร์ขึ้นหน้าโปรไฟล์
              </span>
              <AppleSwitch
                checked={meta.shareToFeed}
                onChange={(v) => onChange({ shareToFeed: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                ติดป้ายเนื้อหา AI
              </span>
              <AppleSwitch
                checked={Boolean(meta.isAiGenerated)}
                onChange={(v) => onChange({ isAiGenerated: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-apple-label">
                เวลาหน้าปก (ms)
              </span>
              <input
                type="number"
                min={0}
                step={500}
                value={meta.thumbOffsetMs}
                onChange={(e) =>
                  onChange({ thumbOffsetMs: Number(e.target.value) || 0 })
                }
                className="apple-input w-28 tabular-nums"
              />
            </div>
          </div>
        </details>
      </InsetRow>
    </InsetGroup>
  );
}

function FacebookEditor({
  format,
  meta,
  onChange,
}: {
  format: 'FACEBOOK_REELS' | 'FACEBOOK_VIDEO';
  meta: FacebookReelsMetadata | FacebookVideoMetadata;
  onChange: (patch: Partial<FacebookVideoMetadata>) => void;
}) {
  const maxDesc = format === 'FACEBOOK_REELS' ? 2200 : 63206;
  return (
    <InsetGroup title={FORMAT_LABELS[format]}>
      <InsetRow className="space-y-2">
        <LimitBar
          label="หัวข้อคลิป"
          current={meta.title.length}
          max={255}
          recommendedMax={format === 'FACEBOOK_REELS' ? 48 : 75}
        />
        <input
          value={meta.title}
          onChange={(e) => onChange({ title: e.target.value })}
          className="apple-input"
        />
      </InsetRow>
      <InsetRow className="space-y-2">
        <LimitBar
          label="คำอธิบาย"
          current={meta.description.length}
          max={maxDesc}
          recommendedMax={format === 'FACEBOOK_REELS' ? 240 : undefined}
        />
        <textarea
          rows={5}
          value={meta.description}
          onChange={(e) => onChange({ description: e.target.value })}
          className="apple-input"
        />
      </InsetRow>
      <InsetRow>
        <details>
          <summary className="cursor-pointer select-none text-[12px] font-medium text-apple-blue hover:underline">
            ตัวเลือกเพิ่มเติม
          </summary>
          <div className="mt-3 flex items-center justify-between">
            <span className="text-[13px] text-apple-label">
              ติดป้ายเนื้อหา AI
            </span>
            <AppleSwitch
              checked={Boolean(meta.isAiGenerated)}
              onChange={(v) => onChange({ isAiGenerated: v })}
            />
          </div>
        </details>
      </InsetRow>
    </InsetGroup>
  );
}
