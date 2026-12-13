import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Link2,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ConnectionMode,
  MetadataLanguage,
  Platform,
  SocialAccount,
  ToneStyle,
} from '@clipflow/shared';
import { api, type ChannelWithAccounts } from '../api';
import { InsetGroup, InsetRow, SegmentedControl } from './AppleUI';
import { ConnectAccountModal } from './ConnectAccountModal';
import { PlatformPill } from './PlatformBadge';

interface Props {
  channels: ChannelWithAccounts[];
  activeChannel: ChannelWithAccounts;
  maxChannels: number;
  onSelectChannel: (id: string) => void;
  onReload: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

export function ChannelsView({
  channels,
  activeChannel,
  maxChannels,
  onSelectChannel,
  onReload,
  onNotify,
}: Props) {
  const [showCreateChannel, setShowCreateChannel] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('#34C759');
  const [newTone, setNewTone] = useState<ToneStyle>('FRIENDLY');
  const [newLanguage, setNewLanguage] = useState<MetadataLanguage>('th');
  const [expandedAccountId, setExpandedAccountId] = useState<string | null>(
    null
  );
  const [connectModalAccount, setConnectModalAccount] =
    useState<SocialAccount | null>(null);
  const [refreshingAccountId, setRefreshingAccountId] = useState<string | null>(
    null
  );

  useEffect(() => {
    function handleOAuthMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        platform?: string;
        accountId?: string;
      } | null;
      if (data?.type === 'syncflow_oauth_done') {
        setConnectModalAccount(null);
        void Promise.resolve(onReload());
        onNotify?.('success', `เชื่อมต่อ ${data.platform ?? 'บัญชี'} แล้ว`);
      }
    }
    window.addEventListener('message', handleOAuthMessage);
    return () => window.removeEventListener('message', handleOAuthMessage);
  }, [onReload, onNotify]);

  async function handleCreateChannel(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const res = await api.createChannel({
        name: newName.trim(),
        color: newColor,
        defaultTone: newTone,
        defaultLanguage: newLanguage,
      });
      setNewName('');
      setShowCreateChannel(false);
      await onReload();
      onSelectChannel(res.channel.id);
      onNotify?.('success', `สร้างช่อง "${res.channel.name}" แล้ว`);
    } catch (error) {
      onNotify?.(
        'error',
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  async function handleSyncTikTok(accountId: string) {
    try {
      await api.syncTikTokCreatorInfo(accountId);
      await onReload();
      onNotify?.('success', 'ซิงก์ข้อมูล TikTok แล้ว');
    } catch (error) {
      onNotify?.(
        'error',
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  async function handleRefreshAccountToken(accountId: string) {
    setRefreshingAccountId(accountId);
    try {
      await api.refreshAccountToken(accountId);
      await onReload();
      onNotify?.('success', 'รีเฟรช Token แล้ว');
    } catch (error) {
      await onReload().catch(() => {});
      onNotify?.(
        'error',
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      setRefreshingAccountId(null);
    }
  }

  async function handleAddAccount(platform: Platform) {
    await api.createAccount({
      channelId: activeChannel.id,
      platform,
      accountName: `${platform} (${activeChannel.name})`,
      connectionMode: 'SIMULATION',
    });
    await onReload();
    onNotify?.('success', `เพิ่มบัญชี ${platform} แล้ว`);
  }

  function renderAccountStatus(acc: SocialAccount) {
    if (acc.connectionMode === 'SIMULATION') {
      return (
        <span className="rounded-full bg-apple-grouped px-2 py-0.5 text-[11px] font-medium text-apple-tertiary">
          โหมดทดสอบ
        </span>
      );
    }
    if (acc.status === 'NEEDS_REAUTH') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-apple-red">
          <AlertTriangle className="h-3 w-3" />
          ต้องเชื่อมใหม่
        </span>
      );
    }
    if (acc.hasAccessToken) {
      const expiredWithoutRefresh =
        acc.tokenExpiresAt &&
        new Date(acc.tokenExpiresAt).getTime() <= Date.now() &&
        !acc.hasRefreshToken;
      if (expiredWithoutRefresh) {
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-apple-orange">
            <AlertTriangle className="h-3 w-3" />
            Token หมดอายุ
          </span>
        );
      }
      return (
        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-apple-green">
          เชื่อมต่อแล้ว
        </span>
      );
    }
    return (
      <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-apple-orange">
        ยังไม่เชื่อมต่อ
      </span>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="apple-title text-[22px] text-apple-label">
          ช่องและบัญชี
        </h2>

        {channels.length < maxChannels && (
          <button
            type="button"
            onClick={() => setShowCreateChannel((v) => !v)}
            className="apple-btn-secondary"
          >
            {showCreateChannel ? (
              <X className="h-3.5 w-3.5" />
            ) : (
              <Plus className="h-3.5 w-3.5 text-apple-blue" />
            )}
            เพิ่มช่อง ({channels.length}/{maxChannels})
          </button>
        )}
      </div>

      {/* Channels Cards */}
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {channels.map((ch) => {
            const selected = ch.id === activeChannel.id;
            return (
              <div
                key={ch.id}
                onClick={() => onSelectChannel(ch.id)}
                className="apple-card cursor-pointer p-4 transition"
                style={{
                  borderColor: selected
                    ? 'var(--apple-blue)'
                    : 'var(--separator)',
                  boxShadow: selected
                    ? '0 0 0 2px rgba(0, 122, 255, 0.18)'
                    : undefined,
                }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: ch.color }}
                    />
                    <span className="text-[14px] font-semibold text-apple-label">
                      {ch.name}
                    </span>
                  </div>
                  {channels.length > 1 && (
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await api.deleteChannel(ch.id);
                        await onReload();
                        onNotify?.('success', `ลบช่อง "${ch.name}" แล้ว`);
                      }}
                      className="rounded-full p-1 text-apple-tertiary transition hover:text-apple-red"
                      title="ลบช่อง"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-[12px] text-apple-secondary">
                  {ch.accounts.length} แพลตฟอร์ม
                </p>
              </div>
            );
          })}
        </div>

        {showCreateChannel && channels.length < maxChannels && (
          <form
            onSubmit={(e) => void handleCreateChannel(e)}
            className="apple-card flex flex-wrap items-end gap-3 p-4"
          >
            <div className="min-w-[200px] flex-1 space-y-1">
              <label className="text-[11.5px] font-medium text-apple-secondary">
                ชื่อช่องใหม่
              </label>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="เช่น ช่องที่ 2"
                className="apple-input"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11.5px] font-medium text-apple-secondary">
                สี
              </label>
              <input
                type="color"
                value={newColor}
                onChange={(e) => setNewColor(e.target.value)}
                className="h-[34px] w-12 cursor-pointer rounded-[10px] border bg-apple-window p-0.5"
                style={{ borderColor: 'var(--separator-strong)' }}
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11.5px] font-medium text-apple-secondary">
                โทนคำอธิบาย
              </label>
              <select
                value={newTone}
                onChange={(e) => setNewTone(e.target.value as ToneStyle)}
                className="apple-input w-auto"
              >
                <option value="FRIENDLY">เป็นกันเอง</option>
                <option value="EDUCATIONAL">ให้ความรู้</option>
                <option value="ENTERTAINING">สนุกสนาน</option>
                <option value="PROFESSIONAL">ทางการ</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-[11.5px] font-medium text-apple-secondary">
                ภาษาชื่อ/คำอธิบาย
              </label>
              <select
                value={newLanguage}
                onChange={(e) =>
                  setNewLanguage(e.target.value as MetadataLanguage)
                }
                className="apple-input w-auto"
              >
                <option value="th">ไทย</option>
                <option value="en">English</option>
                <option value="bilingual">ไทย + EN</option>
              </select>
            </div>
            <button type="submit" className="apple-btn-primary">
              <Plus className="h-4 w-4" />
              สร้างช่อง
            </button>
          </form>
        )}
      </div>

      {/* Connected Social Accounts */}
      <InsetGroup
        title={`บัญชีของ "${activeChannel.name}"`}
        action={
          <div className="flex flex-wrap gap-1.5">
            {(['YOUTUBE', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK'] as Platform[]).map(
              (p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => void handleAddAccount(p)}
                  className="apple-btn-secondary px-2.5 py-1 text-[11px]"
                >
                  + {p}
                </button>
              )
            )}
          </div>
        }
      >
        <InsetRow className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[12.5px] font-medium text-apple-secondary">
            ภาษาเริ่มต้นของชื่อคลิปและคำอธิบาย
          </span>
          <SegmentedControl<MetadataLanguage>
            size="sm"
            value={activeChannel.defaultLanguage ?? 'th'}
            onChange={async (val) => {
              try {
                await api.updateChannel(activeChannel.id, {
                  defaultLanguage: val,
                });
                await onReload();
                onNotify?.(
                  'success',
                  `ตั้งค่าภาษาเริ่มต้นเป็น ${val === 'en' ? 'English' : val === 'bilingual' ? 'ไทย + EN' : 'ไทย'} แล้ว`
                );
              } catch (error) {
                onNotify?.(
                  'error',
                  error instanceof Error ? error.message : String(error)
                );
              }
            }}
            options={[
              { value: 'th', label: 'ไทย' },
              { value: 'en', label: 'English' },
              { value: 'bilingual', label: 'ไทย + EN' },
            ]}
          />
        </InsetRow>
        {activeChannel.accounts.map((acc) => {
          const isExpanded = expandedAccountId === acc.id;
          return (
            <InsetRow key={acc.id} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <PlatformPill platform={acc.platform} />
                  <input
                    defaultValue={acc.accountName}
                    onBlur={async (e) => {
                      if (e.target.value !== acc.accountName) {
                        await api.updateAccount(acc.id, {
                          accountName: e.target.value,
                        });
                        await onReload();
                      }
                    }}
                    className="rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-[13.5px] font-semibold text-apple-label transition hover:border-[var(--separator)] focus:border-apple-blue focus:outline-none"
                  />
                  {renderAccountStatus(acc)}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConnectModalAccount(acc)}
                    className="apple-btn-secondary px-3 py-1.5 text-[12px]"
                  >
                    <Link2 className="h-3.5 w-3.5 text-apple-blue" />
                    {acc.status === 'NEEDS_REAUTH'
                      ? 'เชื่อมต่อใหม่'
                      : 'เชื่อมต่อ'}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedAccountId(isExpanded ? null : acc.id)
                    }
                    className={`rounded-full p-1.5 transition ${
                      isExpanded
                        ? 'bg-apple-blue/10 text-apple-blue'
                        : 'text-apple-tertiary hover:bg-apple-hover hover:text-apple-label'
                    }`}
                    title="ตั้งค่าบัญชี"
                  >
                    <Settings2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {isExpanded && (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border bg-apple-grouped/50 p-3 text-[12px]"
                  style={{ borderColor: 'var(--separator)' }}
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-apple-secondary">
                      <span>Account ID:</span>
                      <input
                        defaultValue={acc.externalAccountId}
                        onBlur={async (e) => {
                          if (e.target.value !== acc.externalAccountId) {
                            await api.updateAccount(acc.id, {
                              externalAccountId: e.target.value,
                            });
                            await onReload();
                          }
                        }}
                        className="apple-input w-36 px-2 py-1 text-[11.5px]"
                      />
                    </label>

                    <label className="flex items-center gap-1.5 text-apple-secondary">
                      <span>โหมด:</span>
                      <select
                        value={acc.connectionMode}
                        onChange={async (e) => {
                          await api.updateAccount(acc.id, {
                            connectionMode: e.target.value as ConnectionMode,
                          });
                          await onReload();
                        }}
                        className="apple-input w-auto py-1 text-[11.5px]"
                      >
                        <option value="SIMULATION">ทดสอบ (Simulation)</option>
                        <option value="LIVE_OFFICIAL">Official API</option>
                        <option value="UNIFIED_API">Unified API</option>
                      </select>
                    </label>

                    {acc.platform === 'TIKTOK' && (
                      <select
                        value={acc.config.tiktokMode ?? 'DIRECT_POST'}
                        onChange={async (e) => {
                          await api.updateAccount(acc.id, {
                            config: {
                              ...acc.config,
                              tiktokMode: e.target.value,
                            },
                          });
                          await onReload();
                        }}
                        className="apple-input w-auto py-1 text-[11.5px]"
                      >
                        <option value="DIRECT_POST">Direct Post</option>
                        <option value="INBOX_DRAFT">Inbox Draft</option>
                      </select>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {acc.connectionMode === 'LIVE_OFFICIAL' &&
                      acc.hasRefreshToken && (
                        <button
                          type="button"
                          disabled={refreshingAccountId === acc.id}
                          onClick={() => void handleRefreshAccountToken(acc.id)}
                          className="apple-btn-secondary px-2.5 py-1 text-[11.5px]"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${
                              refreshingAccountId === acc.id
                                ? 'animate-spin'
                                : ''
                            }`}
                          />
                          รีเฟรช Token
                        </button>
                      )}

                    {acc.platform === 'TIKTOK' && (
                      <button
                        type="button"
                        onClick={() => void handleSyncTikTok(acc.id)}
                        className="apple-btn-secondary px-2.5 py-1 text-[11.5px]"
                      >
                        <RefreshCw className="h-3 w-3" />
                        ซิงก์ TikTok
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteAccount(acc.id);
                        await onReload();
                      }}
                      className="apple-btn-destructive px-2.5 py-1 text-[11.5px]"
                    >
                      <Trash2 className="h-3 w-3" />
                      ลบบัญชี
                    </button>
                  </div>
                </div>
              )}
            </InsetRow>
          );
        })}
      </InsetGroup>

      {connectModalAccount && (
        <ConnectAccountModal
          account={connectModalAccount}
          onClose={() => setConnectModalAccount(null)}
          onSuccess={onReload}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
