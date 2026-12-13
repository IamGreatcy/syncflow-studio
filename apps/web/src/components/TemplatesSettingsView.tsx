import { useEffect, useState } from 'react';
import { Download, LogOut, RefreshCw, Save, Upload } from 'lucide-react';
import {
  CONTENT_FORMATS,
  type AppSettingsPublic,
  type ContentFormat,
  type MetadataTemplate,
} from '@clipflow/shared';
import { api, type ChannelWithAccounts } from '../api';
import { InsetGroup, InsetRow, SegmentedControl } from './AppleUI';
import { FORMAT_LABELS } from './PlatformBadge';

interface Props {
  channel: ChannelWithAccounts;
  onSettingsUpdated: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

export function TemplatesSettingsView({
  channel,
  onSettingsUpdated,
  onNotify,
}: Props) {
  const [subTab, setSubTab] = useState<'templates' | 'preferences'>(
    'templates'
  );
  const [templates, setTemplates] = useState<MetadataTemplate[]>([]);
  const [selectedFmt, setSelectedFmt] =
    useState<ContentFormat>('YOUTUBE_SHORTS');
  const [settings, setSettings] = useState<AppSettingsPublic | null>(null);

  const [aiApiKey, setAiApiKey] = useState('');
  const [r2AccessKeyId, setR2AccessKeyId] = useState('');
  const [r2SecretAccessKey, setR2SecretAccessKey] = useState('');
  const [unifiedApiKey, setUnifiedApiKey] = useState('');
  const [restartingCloud, setRestartingCloud] = useState(false);
  const [restoringDb, setRestoringDb] = useState(false);

  async function handleRestoreDbFile(file: File) {
    setRestoringDb(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = btoa(binary);
      const res = await api.importDatabaseBase64(b64);
      await onSettingsUpdated();
      onNotify?.(
        'success',
        `กู้คืนข้อมูลแล้ว (${res.imported.channels} ช่อง, ${res.imported.accounts} บัญชี)`
      );
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    } finally {
      setRestoringDb(false);
    }
  }

  async function handleRestartCloud() {
    setRestartingCloud(true);
    try {
      await api.restartCloudServer();
      onNotify?.('success', 'กำลังรีสตาร์ทระบบ (รอประมาณ 15 วินาที)');
      setTimeout(() => {
        setRestartingCloud(false);
        void onSettingsUpdated();
      }, 15000);
    } catch (err) {
      setRestartingCloud(false);
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handleLogout() {
    await api.logout().catch(() => {});
    window.location.reload();
  }

  useEffect(() => {
    void api.listTemplates(channel.id).then((res) => setTemplates(res.templates));
    void api.getSettings().then((res) => setSettings(res.settings));
  }, [channel.id]);

  const activeTemplate = templates.find((t) => t.format === selectedFmt) ?? {
    id: '',
    channelId: channel.id,
    format: selectedFmt,
    name: `เทมเพลต ${FORMAT_LABELS[selectedFmt]}`,
    titlePrefix: '',
    titleSuffix: '',
    descriptionHeader: '',
    descriptionFooter: '',
    defaultHashtags: [],
    defaultTags: [],
    defaultCta: '',
    platformDefaults: {},
    updatedAt: '',
  };

  function updateLocalTemplate(patch: Partial<MetadataTemplate>) {
    setTemplates((prev) => {
      const idx = prev.findIndex((t) => t.format === selectedFmt);
      const next = { ...activeTemplate, ...patch };
      if (idx === -1) return [...prev, next];
      return prev.map((t, i) => (i === idx ? next : t));
    });
  }

  async function saveTemplate() {
    try {
      await api.saveTemplate({
        channelId: channel.id,
        format: selectedFmt,
        name: activeTemplate.name,
        titlePrefix: activeTemplate.titlePrefix,
        titleSuffix: activeTemplate.titleSuffix,
        descriptionHeader: activeTemplate.descriptionHeader,
        descriptionFooter: activeTemplate.descriptionFooter,
        defaultHashtags: activeTemplate.defaultHashtags,
        defaultTags: activeTemplate.defaultTags,
        defaultCta: activeTemplate.defaultCta,
      });
      onNotify?.('success', `บันทึกเทมเพลต ${FORMAT_LABELS[selectedFmt]} แล้ว`);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    try {
      const payload: Record<string, unknown> = {
        aiProvider: settings.aiProvider,
        aiModel: settings.aiModel,
        aiBaseUrl: settings.aiBaseUrl,
        r2AccountId: settings.r2AccountId,
        r2BucketName: settings.r2BucketName,
        r2PublicBaseUrl: settings.r2PublicBaseUrl,
        unifiedApiBaseUrl: settings.unifiedApiBaseUrl,
        notificationWebhookUrl: settings.notificationWebhookUrl,
        maxChannels: settings.maxChannels,
        synccutDataDir: settings.synccutDataDir,
      };
      if (aiApiKey) payload.aiApiKey = aiApiKey;
      if (r2AccessKeyId) payload.r2AccessKeyId = r2AccessKeyId;
      if (r2SecretAccessKey) payload.r2SecretAccessKey = r2SecretAccessKey;
      if (unifiedApiKey) payload.unifiedApiKey = unifiedApiKey;

      const res = await api.updateSettings(payload);
      setSettings(res.settings);
      setAiApiKey('');
      setR2AccessKeyId('');
      setR2SecretAccessKey('');
      setUnifiedApiKey('');
      await onSettingsUpdated();
      onNotify?.('success', 'บันทึกการตั้งค่าแล้ว');
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="apple-title text-[22px] text-apple-label">ตั้งค่า</h2>

        <SegmentedControl
          size="sm"
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: 'templates', label: 'เทมเพลต' },
            { value: 'preferences', label: 'ทั่วไป' },
          ]}
        />
      </div>

      {subTab === 'templates' && (
        <div className="space-y-4">
          <SegmentedControl
            size="sm"
            value={selectedFmt}
            onChange={setSelectedFmt}
            options={CONTENT_FORMATS.map((fmt) => ({
              value: fmt,
              label: FORMAT_LABELS[fmt],
            }))}
          />

          <InsetGroup
            title={`${FORMAT_LABELS[selectedFmt]} — ${channel.name}`}
          >
            <InsetRow className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-apple-secondary">
                  คำนำหน้าชื่อ
                </label>
                <input
                  value={activeTemplate.titlePrefix}
                  onChange={(e) =>
                    updateLocalTemplate({ titlePrefix: e.target.value })
                  }
                  placeholder="เช่น [EP.1] "
                  className="apple-input"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-apple-secondary">
                  คำต่อท้ายชื่อ
                </label>
                <input
                  value={activeTemplate.titleSuffix}
                  onChange={(e) =>
                    updateLocalTemplate({ titleSuffix: e.target.value })
                  }
                  placeholder="เช่น | ชื่อช่อง"
                  className="apple-input"
                />
              </div>
            </InsetRow>
            <InsetRow className="space-y-1.5">
              <label className="text-[12px] font-medium text-apple-secondary">
                ข้อความต้นคำอธิบาย
              </label>
              <textarea
                rows={2}
                value={activeTemplate.descriptionHeader}
                onChange={(e) =>
                  updateLocalTemplate({ descriptionHeader: e.target.value })
                }
                className="apple-input"
              />
            </InsetRow>
            <InsetRow className="space-y-1.5">
              <label className="text-[12px] font-medium text-apple-secondary">
                ข้อความท้ายคำอธิบาย
              </label>
              <textarea
                rows={3}
                value={activeTemplate.descriptionFooter}
                onChange={(e) =>
                  updateLocalTemplate({ descriptionFooter: e.target.value })
                }
                className="apple-input"
              />
            </InsetRow>
            <InsetRow className="space-y-1.5">
              <label className="text-[12px] font-medium text-apple-secondary">
                ข้อความชวนติดตาม (CTA)
              </label>
              <input
                value={activeTemplate.defaultCta}
                onChange={(e) =>
                  updateLocalTemplate({ defaultCta: e.target.value })
                }
                className="apple-input"
              />
            </InsetRow>
            <InsetRow className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-apple-secondary">
                  แฮชแท็กประจำช่อง
                </label>
                <input
                  value={activeTemplate.defaultHashtags.join(' ')}
                  onChange={(e) =>
                    updateLocalTemplate({
                      defaultHashtags: e.target.value
                        .split(/\s+/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="apple-input"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-apple-secondary">
                  แท็กประจำช่อง
                </label>
                <input
                  value={activeTemplate.defaultTags.join(', ')}
                  onChange={(e) =>
                    updateLocalTemplate({
                      defaultTags: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="apple-input"
                />
              </div>
            </InsetRow>
          </InsetGroup>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void saveTemplate()}
              className="apple-btn-primary"
            >
              <Save className="h-4 w-4" />
              บันทึกเทมเพลต
            </button>
          </div>
        </div>
      )}

      {subTab === 'preferences' && settings && (
        <form onSubmit={(e) => void saveSettings(e)} className="space-y-5">
          <InsetGroup title="AI สร้างแคปชั่น">
            <InsetRow className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-apple-secondary">
                  ผู้ให้บริการ
                </label>
                <select
                  value={settings.aiProvider}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      aiProvider: e.target
                        .value as AppSettingsPublic['aiProvider'],
                    })
                  }
                  className="apple-input"
                >
                  <option value="NONE">อัตโนมัติ (ไม่ใช้ AI)</option>
                  <option value="GEMINI">Google Gemini</option>
                  <option value="OPENAI">OpenAI</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-apple-secondary">
                  โมเดล
                </label>
                <input
                  value={settings.aiModel}
                  onChange={(e) =>
                    setSettings({ ...settings, aiModel: e.target.value })
                  }
                  placeholder="gemini-2.5-flash"
                  className="apple-input"
                />
              </div>
            </InsetRow>
            <InsetRow className="space-y-1">
              <label className="text-[12px] font-medium text-apple-secondary">
                API Key
              </label>
              <input
                type="password"
                value={aiApiKey}
                onChange={(e) => setAiApiKey(e.target.value)}
                placeholder={settings.hasAiApiKey ? '••••••••' : 'ใส่ API Key'}
                className="apple-input"
              />
            </InsetRow>
          </InsetGroup>

          <InsetGroup title="เชื่อมต่อ SyncCut">
            <InsetRow className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-apple-secondary">
                  โฟลเดอร์ข้อมูล SyncCut
                </span>
                <span
                  className="font-semibold"
                  style={{
                    color: settings.synccutConnected
                      ? 'var(--apple-green)'
                      : 'var(--apple-orange)',
                  }}
                >
                  {settings.synccutConnected ? 'เชื่อมต่อแล้ว' : 'ไม่พบไฟล์'}
                </span>
              </div>
              <input
                value={settings.synccutDataDir}
                onChange={(e) =>
                  setSettings({ ...settings, synccutDataDir: e.target.value })
                }
                placeholder="C:\Users\...\SyncCut\.studio-data"
                className="apple-input"
              />
            </InsetRow>
          </InsetGroup>

          <details className="apple-card p-4">
            <summary className="cursor-pointer select-none text-[13px] font-semibold text-apple-label">
              ตั้งค่าขั้นสูง (Storage, Unified API, Webhook)
            </summary>
            <div className="mt-4 space-y-4">
              <div className="space-y-2">
                <p className="text-[12px] font-semibold text-apple-secondary">
                  Cloudflare R2 Storage
                </p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    value={settings.r2AccountId}
                    onChange={(e) =>
                      setSettings({ ...settings, r2AccountId: e.target.value })
                    }
                    placeholder="Account ID"
                    className="apple-input"
                  />
                  <input
                    value={settings.r2BucketName}
                    onChange={(e) =>
                      setSettings({ ...settings, r2BucketName: e.target.value })
                    }
                    placeholder="Bucket Name"
                    className="apple-input"
                  />
                </div>
                <input
                  value={settings.r2PublicBaseUrl}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      r2PublicBaseUrl: e.target.value,
                    })
                  }
                  placeholder="Public URL"
                  className="apple-input"
                />
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="password"
                    value={r2AccessKeyId}
                    onChange={(e) => setR2AccessKeyId(e.target.value)}
                    placeholder={
                      settings.hasR2Config ? '••••••••' : 'Access Key ID'
                    }
                    className="apple-input"
                  />
                  <input
                    type="password"
                    value={r2SecretAccessKey}
                    onChange={(e) => setR2SecretAccessKey(e.target.value)}
                    placeholder={
                      settings.hasR2Config ? '••••••••' : 'Secret Access Key'
                    }
                    className="apple-input"
                  />
                </div>
              </div>

              <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--separator)' }}>
                <p className="text-[12px] font-semibold text-apple-secondary">
                  Unified API & Webhook
                </p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    value={settings.unifiedApiBaseUrl}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        unifiedApiBaseUrl: e.target.value,
                      })
                    }
                    placeholder="Base URL"
                    className="apple-input"
                  />
                  <input
                    type="password"
                    value={unifiedApiKey}
                    onChange={(e) => setUnifiedApiKey(e.target.value)}
                    placeholder={
                      settings.hasUnifiedApiKey ? '••••••••' : 'API Key'
                    }
                    className="apple-input"
                  />
                </div>
                <input
                  value={settings.notificationWebhookUrl}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      notificationWebhookUrl: e.target.value,
                    })
                  }
                  placeholder="Webhook URL"
                  className="apple-input"
                />
              </div>
            </div>
          </details>

          <div className="flex justify-end">
            <button type="submit" className="apple-btn-primary">
              <Save className="h-4 w-4" />
              บันทึกการตั้งค่า
            </button>
          </div>

          <InsetGroup title="ข้อมูลและระบบ">
            <InsetRow className="flex flex-wrap items-center gap-2">
              <a
                href="/api/admin/export-db"
                className="apple-btn-secondary text-[12px]"
              >
                <Download className="h-3.5 w-3.5 text-apple-blue" />
                สำรองข้อมูล
              </a>
              <label className="apple-btn-secondary cursor-pointer text-[12px]">
                <Upload className="h-3.5 w-3.5 text-apple-blue" />
                {restoringDb ? 'กำลังกู้คืน...' : 'กู้คืนข้อมูล'}
                <input
                  type="file"
                  accept=".sqlite,.db,application/octet-stream"
                  className="hidden"
                  disabled={restoringDb}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleRestoreDbFile(f);
                  }}
                />
              </label>
              <button
                type="button"
                disabled={restartingCloud}
                onClick={() => void handleRestartCloud()}
                className="apple-btn-secondary text-[12px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-apple-blue ${
                    restartingCloud ? 'animate-spin' : ''
                  }`}
                />
                {restartingCloud ? 'กำลังรีสตาร์ท...' : 'รีสตาร์ทระบบ'}
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="apple-btn-secondary text-[12px]"
              >
                <LogOut className="h-3.5 w-3.5 text-apple-red" />
                ล็อกหน้าจอ
              </button>
            </InsetRow>
          </InsetGroup>
        </form>
      )}
    </div>
  );
}
