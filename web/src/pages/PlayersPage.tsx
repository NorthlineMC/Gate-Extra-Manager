import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRightLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  Megaphone,
  MessageSquare,
  Play,
  RefreshCw,
  Search,
  Settings,
  UserX,
} from 'lucide-react';
import type {
  BackendServer,
  MessageDeliveryType,
  OnlinePlayer,
  PlayersResponse,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import {
  copyToClipboard,
  formatConnectedDuration,
  maskIp,
} from '../lib/cn';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  FormRow,
  InlineAlert,
  Input,
  Modal,
  MonoText,
  PageHeader,
  Panel,
  PingBars,
  PlayerAvatar,
  Select,
  Skeleton,
  Td,
  Textarea,
  Th,
  Toolbar,
  cn,
} from '../components/ui/Primitives';
import { MinecraftText } from '../components/MinecraftText';

export const PlayersPage: React.FC = () => {
  const { t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const { status, runtimeBusy, runRuntimeAction, subscribePlayerEvents } = useAppState();

  const [data, setData] = useState<PlayersResponse | null>(null);
  const [servers, setServers] = useState<BackendServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Filters
  const [search, setSearch] = useState('');
  const [serverFilter, setServerFilter] = useState('');
  const [editionFilter, setEditionFilter] = useState<'all' | 'java' | 'bedrock'>('all');
  const [maskIps, setMaskIps] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedUuid, setCopiedUuid] = useState<string | null>(null);
  const [bedrockPopoverUuid, setBedrockPopoverUuid] = useState<string | null>(null);

  // Action Modals
  const [transferTargets, setTransferTargets] = useState<OnlinePlayer[] | null>(null);
  const [targetServer, setTargetServer] = useState('');
  const [kickTargets, setKickTargets] = useState<OnlinePlayer[] | null>(null);
  const [kickReason, setKickReason] = useState('§cDisconnected by administrator.');
  const [messageTargets, setMessageTargets] = useState<OnlinePlayer[] | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [msgText, setMsgText] = useState('§aHello from Gate Manager!');
  const [msgType, setMsgType] = useState<MessageDeliveryType>('chat');
  const [broadcastServer, setBroadcastServer] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);

  const loadAll = useCallback(async () => {
    try {
      const [playersRes, routingRes] = await Promise.all([
        api.getPlayers(),
        api.getRouting().catch(() => null),
      ]);
      setData(playersRes);
      if (routingRes) setServers(routingRes.servers);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Tick connected duration every second
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Keyboard shortcut `/` to focus search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Real-time WebSocket player updates
  useEffect(() => {
    return subscribePlayerEvents((evt) => {
      setData((prev) => {
        if (!prev) return prev;
        if (evt.type === 'player.snapshot') {
          return {
            ...prev,
            supported: evt.payload.supported,
            players: evt.payload.players,
            total: evt.payload.players.length,
          };
        }
        if (evt.type === 'player.join') {
          const exists = prev.players.some((p) => p.uuid === evt.payload.uuid);
          const next = exists
            ? prev.players.map((p) => (p.uuid === evt.payload.uuid ? evt.payload : p))
            : [evt.payload, ...prev.players];
          return { ...prev, players: next, total: next.length };
        }
        if (evt.type === 'player.leave') {
          const next = prev.players.filter((p) => p.uuid !== evt.payload.uuid);
          return { ...prev, players: next, total: next.length };
        }
        if (evt.type === 'player.switch') {
          const next = prev.players.map((p) =>
            p.uuid === evt.payload.uuid ? { ...p, server: evt.payload.toServer } : p,
          );
          return { ...prev, players: next };
        }
        return prev;
      });
    });
  }, [subscribePlayerEvents]);

  const players = data?.players ?? [];
  const capabilities = data?.capabilities ?? {
    canList: false,
    canTransfer: false,
    canKick: false,
    canSendMessage: false,
    canBroadcast: false,
  };

  const serverOptions = useMemo(() => {
    const names = new Set<string>(servers.map((s) => s.name));
    players.forEach((p) => {
      if (p.server) names.add(p.server);
    });
    return Array.from(names);
  }, [servers, players]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return players.filter((p) => {
      if (serverFilter && p.server !== serverFilter) return false;
      if (editionFilter !== 'all' && p.edition !== editionFilter) return false;
      if (!q) return true;
      return (
        p.username.toLowerCase().includes(q) ||
        p.uuid.toLowerCase().includes(q) ||
        (p.remoteAddr ?? '').toLowerCase().includes(q) ||
        (p.virtualHost ?? '').toLowerCase().includes(q)
      );
    });
  }, [players, search, serverFilter, editionFilter]);

  const selectedPlayers = useMemo(
    () => filtered.filter((p) => selectedIds.has(p.uuid)),
    [filtered, selectedIds],
  );

  const toggleSelect = (uuid: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedPlayers.length === filtered.length && filtered.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((p) => p.uuid)));
    }
  };

  const handleCopyUuid = async (uuid: string) => {
    const ok = await copyToClipboard(uuid);
    if (ok) {
      setCopiedUuid(uuid);
      toast.success(t('action.copied'), uuid);
      window.setTimeout(() => setCopiedUuid(null), 1600);
    }
  };

  const openTransferModal = (targets: OnlinePlayer[]) => {
    setTransferTargets(targets);
    const currentSrv = targets.length === 1 ? targets[0].server : '';
    const candidate = serverOptions.find((s) => s !== currentSrv) ?? serverOptions[0] ?? '';
    setTargetServer(candidate);
  };

  const handleTransfer = async () => {
    if (!transferTargets || !targetServer) return;
    setActionBusy(true);
    try {
      for (const p of transferTargets) {
        await api.transferPlayer(p.uuid, { server: targetServer });
      }
      toast.success(
        t('players.transferSuccess', {
          name:
            transferTargets.length === 1
              ? transferTargets[0].username
              : `${transferTargets.length}`,
          server: targetServer,
        }),
      );
      setTransferTargets(null);
      setSelectedIds(new Set());
      await loadAll();
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleKick = async () => {
    if (!kickTargets) return;
    setActionBusy(true);
    try {
      for (const p of kickTargets) {
        await api.kickPlayer(p.uuid, { reason: kickReason });
      }
      toast.success(
        t('players.kickSuccess', {
          name:
            kickTargets.length === 1
              ? kickTargets[0].username
              : `${kickTargets.length}`,
        }),
      );
      setKickTargets(null);
      setSelectedIds(new Set());
      await loadAll();
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleSendMessage = async () => {
    if (!msgText.trim()) return;
    setActionBusy(true);
    try {
      if (broadcastOpen) {
        const res = await api.broadcastMessage({
          message: msgText,
          type: msgType,
          server: broadcastServer || undefined,
        });
        toast.success(t('players.broadcastSent', { count: res.recipients }));
        setBroadcastOpen(false);
      } else if (messageTargets) {
        for (const p of messageTargets) {
          await api.messagePlayer(p.uuid, { message: msgText, type: msgType });
        }
        toast.success(t('players.messageSent'));
        setMessageTargets(null);
        setSelectedIds(new Set());
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('players.title')}
        meta={
          data?.supported ? (
            <MonoText muted size="sm">
              {filtered.length} / {players.length}
            </MonoText>
          ) : undefined
        }
        actions={
          <>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void loadAll()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              {t('action.refresh')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!capabilities.canBroadcast}
              title={!capabilities.canBroadcast ? t('players.msgUnsupportedTooltip') : undefined}
              onClick={() => {
                setBroadcastServer('');
                setMsgType('chat');
                setMsgText('§e[Notice] §fServer announcement...');
                setBroadcastOpen(true);
              }}
              leftIcon={<Megaphone className="h-3.5 w-3.5" />}
            >
              {t('players.broadcast')}
            </Button>
          </>
        }
      />

      {/* Mode & Capability Alerts */}
      {data && !data.supported && data.unsupportedReason === 'GATE_STOPPED' && (
        <InlineAlert
          variant="info"
          compact
          title={t('players.gateStoppedTitle')}
          action={
            status?.runtimeState === 'binary_not_found' ||
            (status?.runtimeMode === 'managed' && status.binary && !status.binary.found) ? (
              <Button
                size="xs"
                variant="primary"
                onClick={() => navigate('/settings?tab=manager')}
                leftIcon={<Settings className="h-3 w-3" />}
              >
                {t('overview.goToInstall')}
              </Button>
            ) : status?.capabilities?.canControlProcess ? (
              <Button
                size="xs"
                variant="primary"
                loading={runtimeBusy === 'start'}
                disabled={runtimeBusy !== null}
                onClick={async () => {
                  const ok = await runRuntimeAction('start');
                  if (ok) await loadAll();
                }}
                leftIcon={<Play className="h-3 w-3" />}
              >
                {t('action.start')}
              </Button>
            ) : undefined
          }
        >
          {t('players.gateStoppedDesc')}
        </InlineAlert>
      )}

      {data && !data.supported && data.unsupportedReason === 'LITE_MODE_ACTIVE' && (
        <InlineAlert
          variant="info"
          compact
          title={t('players.liteBannerTitle')}
          action={
            <Button size="xs" variant="secondary" onClick={() => navigate('/routing')}>
              {t('players.goToRouting')}
            </Button>
          }
        >
          {t('players.liteBannerDesc')}
        </InlineAlert>
      )}

      {data && !data.supported && data.unsupportedReason === 'GATE_API_DISABLED' && (
        <InlineAlert
          variant="warn"
          compact
          title={t('players.apiDisabledTitle')}
          action={
            <Button
              size="xs"
              variant="primary"
              onClick={() => navigate('/settings?tab=integrations')}
            >
              {t('players.goToApiSettings')}
            </Button>
          }
        >
          {t('players.apiDisabledDesc')}
        </InlineAlert>
      )}

      {data && !data.supported && data.unsupportedReason === 'GATE_API_UNREACHABLE' && (
        <InlineAlert variant="danger" compact title={t('players.apiUnreachableTitle')}>
          {t('players.apiUnreachableDesc')}
        </InlineAlert>
      )}

      {data && data.supported && !capabilities.canSendMessage && (
        <InlineAlert variant="info" compact>
          {t('players.limitedMsgNotice')}
        </InlineAlert>
      )}

      {/* Flat Filter Toolbar */}
      <Toolbar
        left={
          <>
            <div className="relative w-full min-w-[220px] sm:w-64">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <Input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('players.searchPlaceholder')}
                className="pl-8"
              />
            </div>

            <Select
              value={serverFilter}
              onChange={(e) => setServerFilter(e.target.value)}
              className="min-w-[130px]"
            >
              <option value="">{t('players.allServers')}</option>
              {serverOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>

            <Select
              value={editionFilter}
              onChange={(e) =>
                setEditionFilter(e.target.value as 'all' | 'java' | 'bedrock')
              }
            >
              <option value="all">{t('players.allEditions')}</option>
              <option value="java">Java</option>
              <option value="bedrock">Bedrock</option>
            </Select>
          </>
        }
        right={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setMaskIps((m) => !m)}
            title={maskIps ? t('players.showIp') : t('players.maskIp')}
            leftIcon={maskIps ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          >
            {maskIps ? t('players.showIp') : t('players.maskIp')}
          </Button>
        }
      />

      {/* Bulk Selection Strip */}
      {selectedPlayers.length > 0 && (
        <InlineAlert
          compact
          variant="info"
          title={t('players.selectedCount', { count: selectedPlayers.length })}
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="secondary"
                disabled={!capabilities.canTransfer || serverOptions.length === 0}
                onClick={() => openTransferModal(selectedPlayers)}
                leftIcon={<ArrowRightLeft className="h-3.5 w-3.5" />}
              >
                {t('players.transfer')}
              </Button>
              <Button
                size="xs"
                variant="secondary"
                disabled={!capabilities.canSendMessage}
                title={
                  !capabilities.canSendMessage ? t('players.msgUnsupportedTooltip') : undefined
                }
                onClick={() => {
                  setMsgType('chat');
                  setMsgText('§aHello!');
                  setMessageTargets(selectedPlayers);
                }}
                leftIcon={<MessageSquare className="h-3.5 w-3.5" />}
              >
                {t('players.message')}
              </Button>
              <Button
                size="xs"
                variant="danger"
                disabled={!capabilities.canKick}
                onClick={() => setKickTargets(selectedPlayers)}
                leftIcon={<UserX className="h-3.5 w-3.5" />}
              >
                {t('players.kick')}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setSelectedIds(new Set())}
              >
                {t('action.clear')}
              </Button>
            </div>
          }
        />
      )}

      {/* Live Players Table */}
      <Panel padding="none">
        {loading ? (
          <div className="space-y-2.5 p-4">
            <Skeleton height={28} />
            <Skeleton height={28} />
            <Skeleton height={28} />
          </div>
        ) : filtered.length > 0 ? (
          <DataTable>
            <thead>
              <tr>
                <Th className="w-10">
                  <input
                    type="checkbox"
                    checked={
                      filtered.length > 0 && selectedPlayers.length === filtered.length
                    }
                    onChange={toggleSelectAll}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                </Th>
                <Th>{t('players.colPlayer')}</Th>
                <Th>{t('players.colVersion')}</Th>
                <Th>{t('players.colServer')}</Th>
                <Th>{t('players.colVHost')}</Th>
                <Th>{t('players.colPing')}</Th>
                <Th>{t('players.colConnected')}</Th>
                <Th align="right">{t('players.colActions')}</Th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const checked = selectedIds.has(p.uuid);
                const showBedrock = bedrockPopoverUuid === p.uuid && p.bedrock;

                return (
                  <tr
                    key={p.uuid}
                    className={cn(checked && 'bg-[var(--accent-subtle)]')}
                  >
                    <Td>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(p.uuid)}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                    </Td>
                    <Td>
                      <div className="relative flex items-center gap-2">
                        <PlayerAvatar username={p.username} edition={p.edition} size={24} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-[var(--text-primary)]">
                              {p.username}
                            </span>
                            {p.edition === 'bedrock' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setBedrockPopoverUuid((cur) =>
                                    cur === p.uuid ? null : p.uuid,
                                  )
                                }
                                title={t('players.bedrockDetails')}
                              >
                                <Badge variant="accent">Bedrock</Badge>
                              </button>
                            ) : (
                              <span className="text-[11px] text-[var(--text-muted)]">
                                Java
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleCopyUuid(p.uuid)}
                            className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            title={p.uuid}
                          >
                            <span>{p.uuid.slice(0, 13)}…</span>
                            {copiedUuid === p.uuid ? (
                              <Check className="h-3 w-3 text-[var(--status-ok)]" />
                            ) : (
                              <Copy className="h-2.5 w-2.5" />
                            )}
                          </button>

                          {showBedrock && p.bedrock && (
                            <div className="absolute top-11 left-0 z-20 w-60 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[12px] shadow-[var(--shadow-popover)]">
                              <div className="mb-1.5 font-semibold text-[var(--text-primary)]">
                                {t('players.bedrockDetails')}
                              </div>
                              <dl className="m-0 space-y-1 font-mono text-[11px]">
                                <div className="flex justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">XUID</dt>
                                  <dd className="m-0 text-[var(--text-primary)]">
                                    {p.bedrock.xuid}
                                  </dd>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">{t('players.bedrockOs')}</dt>
                                  <dd className="m-0 text-[var(--text-primary)]">
                                    {p.bedrock.deviceOs}
                                  </dd>
                                </div>
                                {p.bedrock.inputMode && (
                                  <div className="flex justify-between gap-2">
                                    <dt className="text-[var(--text-muted)]">{t('players.bedrockInput')}</dt>
                                    <dd className="m-0 text-[var(--text-primary)]">
                                      {p.bedrock.inputMode}
                                    </dd>
                                  </div>
                                )}
                                {p.bedrock.language && (
                                  <div className="flex justify-between gap-2">
                                    <dt className="text-[var(--text-muted)]">{t('players.bedrockLang')}</dt>
                                    <dd className="m-0 text-[var(--text-primary)]">
                                      {p.bedrock.language}
                                    </dd>
                                  </div>
                                )}
                              </dl>
                            </div>
                          )}
                        </div>
                      </div>
                    </Td>
                    <Td nowrap>
                      {p.versionName || p.protocol ? (
                        <div>
                          <MonoText size="sm">
                            {p.versionName ?? '—'}
                            {p.protocol !== null && (
                              <span className="text-[var(--text-muted)]"> (#{p.protocol})</span>
                            )}
                          </MonoText>
                          {p.clientBrand && (
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {p.clientBrand}
                            </div>
                          )}
                        </div>
                      ) : (
                        <MonoText muted>—</MonoText>
                      )}
                    </Td>
                    <Td mono nowrap>
                      {p.server || '—'}
                    </Td>
                    <Td mono muted nowrap>
                      {p.virtualHost || '—'}
                    </Td>
                    <Td nowrap>
                      <PingBars latencyMs={p.pingMs} />
                    </Td>
                    <Td mono nowrap>
                      <div className="text-[12px] text-[var(--text-primary)]">
                        {formatConnectedDuration(p.connectedAt, nowMs)}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {p.remoteAddr
                          ? maskIps
                            ? maskIp(p.remoteAddr)
                            : p.remoteAddr
                          : '—'}
                      </div>
                    </Td>
                    <Td align="right" nowrap>
                      <div className="inline-flex items-center gap-0.5">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!capabilities.canTransfer || serverOptions.length === 0}
                          onClick={() => openTransferModal([p])}
                          title={t('players.transfer')}
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!capabilities.canSendMessage}
                          title={
                            capabilities.canSendMessage
                              ? t('players.message')
                              : t('players.msgUnsupportedTooltip')
                          }
                          onClick={() => {
                            setMsgType('chat');
                            setMsgText('§aHello!');
                            setMessageTargets([p]);
                          }}
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                          disabled={!capabilities.canKick}
                          onClick={() => setKickTargets([p])}
                          title={t('players.kick')}
                        >
                          <UserX className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        ) : (
          <EmptyState title={t('players.empty')} />
        )}
      </Panel>

      {/* Transfer Server Modal */}
      <Modal
        open={transferTargets !== null}
        onClose={() => setTransferTargets(null)}
        title={t('players.transferTitle')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTransferTargets(null)}>
              {t('action.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={actionBusy}
              disabled={!targetServer}
              onClick={() => void handleTransfer()}
            >
              {t('players.transfer')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {transferTargets?.map((p) => (
              <Badge key={p.uuid} variant="neutral" mono>
                {p.username} ({p.server || '—'})
              </Badge>
            ))}
          </div>
          <FormRow layout="top" label={t('players.transferTarget')}>
            <Select
              fullWidth
              value={targetServer}
              onChange={(e) => setTargetServer(e.target.value)}
            >
              {serverOptions.map((name) => {
                const info = servers.find((s) => s.name === name);
                return (
                  <option key={name} value={name}>
                    {name}
                    {info?.health.status === 'online'
                      ? ` (${info.health.onlinePlayers ?? 0}${info.health.latencyMs !== null ? ` · ${Math.round(info.health.latencyMs)}ms` : ''})`
                      : info
                        ? ` (${t(`status.${info.health.status}`)})`
                        : ''}
                  </option>
                );
              })}
            </Select>
          </FormRow>
        </div>
      </Modal>

      {/* Kick Modal */}
      <Modal
        open={kickTargets !== null}
        onClose={() => setKickTargets(null)}
        title={t('players.kickTitle')}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setKickTargets(null)}>
              {t('action.cancel')}
            </Button>
            <Button
              variant="danger-solid"
              loading={actionBusy}
              onClick={() => void handleKick()}
            >
              {t('players.kick')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {kickTargets?.map((p) => (
              <Badge key={p.uuid} variant="danger" mono>
                {p.username}
              </Badge>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="secondary"
              onClick={() =>
                setKickReason(
                  '§eServer is undergoing scheduled maintenance.\n§7Please reconnect shortly.',
                )
              }
            >
              {t('players.kickPresetMaintenance')}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => setKickReason('§cYou were disconnected for a rule violation.')}
            >
              {t('players.kickPresetRule')}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => setKickReason('§7You have been kicked due to inactivity.')}
            >
              {t('players.kickPresetIdle')}
            </Button>
          </div>

          <FormRow layout="top" label={t('players.kickReason')}>
            <Textarea
              mono
              rows={3}
              value={kickReason}
              onChange={(e) => setKickReason(e.target.value)}
            />
          </FormRow>

          <FormRow layout="top" label={t('players.messagePreview')}>
            <div className="rounded-[4px] border border-[var(--border-default)] bg-[#141114] p-2.5">
              <MinecraftText text={kickReason} className="text-xs" />
            </div>
          </FormRow>
        </div>
      </Modal>

      {/* Send Message / Broadcast Modal */}
      <Modal
        open={messageTargets !== null || broadcastOpen}
        onClose={() => {
          setMessageTargets(null);
          setBroadcastOpen(false);
        }}
        title={broadcastOpen ? t('players.broadcastTitle') : t('players.messageTitle')}
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setMessageTargets(null);
                setBroadcastOpen(false);
              }}
            >
              {t('action.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={actionBusy}
              disabled={!msgText.trim()}
              onClick={() => void handleSendMessage()}
            >
              {broadcastOpen ? t('players.broadcast') : t('players.message')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {broadcastOpen ? (
            <FormRow layout="top" label={t('players.broadcastScope')}>
              <Select
                fullWidth
                value={broadcastServer}
                onChange={(e) => setBroadcastServer(e.target.value)}
              >
                <option value="">{t('players.broadcastAll')}</option>
                {serverOptions.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </FormRow>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {messageTargets?.map((p) => (
                <Badge key={p.uuid} variant="neutral" mono>
                  {p.username}
                </Badge>
              ))}
            </div>
          )}

          <FormRow layout="top" label={t('players.deliveryType')}>
            <div className="grid grid-cols-2 gap-2">
              {(['chat', 'actionbar'] as const).map((dt) => (
                <button
                  key={dt}
                  type="button"
                  onClick={() => setMsgType(dt)}
                  className={cn(
                    'h-8 rounded-[4px] border px-3 text-[12px] font-medium transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    msgType === dt
                      ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-fg)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {dt === 'chat'
                    ? t('players.deliveryChat')
                    : t('players.deliveryActionbar')}
                </button>
              ))}
            </div>
          </FormRow>

          <FormRow layout="top" label={t('players.messageContent')}>
            <Textarea
              mono
              rows={2}
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
            />
          </FormRow>

          <FormRow layout="top" label={t('players.messagePreview')}>
            <div className="rounded-[4px] border border-[var(--border-default)] bg-[#141114] p-2.5">
              <MinecraftText text={msgText} className="text-xs" />
            </div>
          </FormRow>
        </div>
      </Modal>
    </div>
  );
};
