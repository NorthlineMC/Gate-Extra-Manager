import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Edit3,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import {
  LITE_STRATEGIES,
  type BackendServer,
  type LiteRoute,
  type LiteRouteInput,
  type LiteRouteTestResult,
  type LiteStrategy,
  type PingResult,
  type RoutingState,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import {
  Badge,
  Button,
  ConfirmModal,
  DataTable,
  EmptyState,
  FormRow,
  InlineAlert,
  Input,
  Modal,
  MonoText,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  PingBars,
  Select,
  Skeleton,
  StatusDot,
  Switch,
  Td,
  Textarea,
  Th,
  Toolbar,
  UnderlineTabs,
  cn,
  type StatusTone,
} from '../components/ui/Primitives';
import { MinecraftText } from '../components/MinecraftText';
import { QuickForwardWizard } from '../components/QuickForwardWizard';

function countWildcards(pattern: string): number {
  let c = 0;
  for (const ch of pattern) {
    if (ch === '*' || ch === '?') c += 1;
  }
  return c;
}

function getMaxCaptureRef(backends: string[]): number {
  let max = 0;
  const re = /\$(\d+)/g;
  for (const b of backends) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(b)) !== null) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
  }
  return max;
}

function healthStatusTone(status?: string): StatusTone {
  if (status === 'online') return 'ok';
  if (status === 'degraded') return 'warn';
  if (status === 'offline') return 'danger';
  return 'neutral';
}

interface LiteRouteDraft {
  hostsText: string;
  backendsText: string;
  strategy: LiteStrategy | '';
  cachePingTTL: string;
  disablePingCache: boolean;
  proxyProtocol: boolean;
  tcpShieldRealIP: boolean;
  modifyVirtualHost: boolean;
  fallbackEnabled: boolean;
  fallbackMotd: string;
  fallbackVersionName: string;
  fallbackProtocol: number;
  fallbackOnline: number;
  fallbackMax: number;
  fallbackFavicon: string;
}

function routeToDraft(r?: LiteRoute): LiteRouteDraft {
  const ttl = r?.cachePingTTL ?? '10s';
  const disableCache = ttl.startsWith('-');
  return {
    hostsText: r ? r.host.join('\n') : '',
    backendsText: r ? r.backend.join('\n') : '',
    strategy: r?.strategy ?? 'sequential',
    cachePingTTL: disableCache ? '10s' : ttl || '10s',
    disablePingCache: disableCache,
    proxyProtocol: r?.proxyProtocol ?? false,
    tcpShieldRealIP: r?.tcpShieldRealIP ?? false,
    modifyVirtualHost: r?.modifyVirtualHost ?? false,
    fallbackEnabled: Boolean(r?.fallback),
    fallbackMotd:
      r?.fallback?.motd ?? '§cServer is currently offline\n§7Please check back soon!',
    fallbackVersionName: r?.fallback?.version?.name ?? 'Offline',
    fallbackProtocol: r?.fallback?.version?.protocol ?? -1,
    fallbackOnline: r?.fallback?.players?.online ?? 0,
    fallbackMax: r?.fallback?.players?.max ?? 0,
    fallbackFavicon: r?.fallback?.favicon ?? '',
  };
}

function draftToRouteInput(draft: LiteRouteDraft): LiteRouteInput {
  const host = draft.hostsText
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const backend = draft.backendsText
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    host,
    backend,
    strategy: draft.strategy || 'sequential',
    cachePingTTL: draft.disablePingCache ? '-1s' : draft.cachePingTTL.trim() || '10s',
    proxyProtocol: draft.proxyProtocol,
    tcpShieldRealIP: draft.tcpShieldRealIP,
    modifyVirtualHost: draft.modifyVirtualHost,
    fallback: draft.fallbackEnabled
      ? {
          motd: draft.fallbackMotd,
          version: {
            name: draft.fallbackVersionName || 'Offline',
            protocol: Number.isFinite(draft.fallbackProtocol) ? draft.fallbackProtocol : -1,
          },
          players: {
            online: Math.max(0, Number(draft.fallbackOnline) || 0),
            max: Math.max(0, Number(draft.fallbackMax) || 0),
          },
          favicon: draft.fallbackFavicon || undefined,
        }
      : null,
  };
}

export const RoutingPage: React.FC = () => {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const toast = useToast();
  const { refreshStatus, subscribeServerHealth } = useAppState();
  const [quickWizardOpen, setQuickWizardOpen] = useState(false);

  const [routing, setRouting] = useState<RoutingState | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'proxy' | 'lite'>('proxy');
  const [tabInitialized, setTabInitialized] = useState(false);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [pingingKey, setPingingKey] = useState<string | null>(null);

  // Classic Proxy state
  const [tryOrder, setTryOrder] = useState<string[]>([]);
  const [failoverOnDisconnect, setFailoverOnDisconnect] = useState(true);
  const [tryDirty, setTryDirty] = useState(false);
  const [savingTry, setSavingTry] = useState(false);

  const [forcedHosts, setForcedHosts] = useState<Array<{ host: string; servers: string[] }>>([]);
  const [forcedDirty, setForcedDirty] = useState(false);
  const [savingForced, setSavingForced] = useState(false);
  const [newForcedHost, setNewForcedHost] = useState('');

  // Add/Edit Server modal
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<BackendServer | null>(null);
  const [srvName, setSrvName] = useState('');
  const [srvAddress, setSrvAddress] = useState('');
  const [srvAddToTry, setSrvAddToTry] = useState(true);
  const [srvSaving, setSrvSaving] = useState(false);
  const [srvTestPing, setSrvTestPing] = useState<PingResult | null>(null);
  const [srvTesting, setSrvTesting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  // Lite Routes state
  const [liteRoutes, setLiteRoutes] = useState<LiteRoute[]>([]);
  const [liteDirty, setLiteDirty] = useState(false);
  const [savingLite, setSavingLite] = useState(false);
  const [routeModalOpen, setRouteModalOpen] = useState(false);
  const [editingRouteIdx, setEditingRouteIdx] = useState<number | null>(null);
  const [routeDraft, setRouteDraft] = useState<LiteRouteDraft>(() => routeToDraft());

  // Lite Route Tester
  const [testHost, setTestHost] = useState('');
  const [testingRoute, setTestingRoute] = useState(false);
  const [testResult, setTestResult] = useState<LiteRouteTestResult | null>(null);

  const loadRouting = useCallback(async () => {
    try {
      const data = await api.getRouting();
      setRouting(data);
      setTryOrder(data.try ?? []);
      setFailoverOnDisconnect(data.failoverOnUnexpectedServerDisconnect);
      setTryDirty(false);
      setForcedHosts(
        Object.entries(data.forcedHosts ?? {}).map(([host, servers]) => ({
          host,
          servers: [...servers],
        })),
      );
      setForcedDirty(false);
      setLiteRoutes(data.lite?.routes ?? []);
      setLiteDirty(false);
      if (!tabInitialized) {
        setActiveTab(data.liteEnabled ? 'lite' : 'proxy');
        setTabInitialized(true);
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [tabInitialized, t, toast]);

  useEffect(() => {
    void loadRouting();
  }, [loadRouting]);

  useEffect(() => {
    return subscribeServerHealth(({ serverName, address, health }) => {
      setRouting((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          servers: prev.servers.map((srv) =>
            srv.name === serverName || srv.address === address
              ? { ...srv, health }
              : srv,
          ),
        };
      });
    });
  }, [subscribeServerHealth]);

  const serverNames = useMemo(
    () => (routing?.servers ?? []).map((s) => s.name),
    [routing?.servers],
  );
  const serverNameSet = useMemo(() => new Set(serverNames), [serverNames]);

  const handleModeSwitch = async (liteEnabled: boolean) => {
    if (routing?.liteEnabled === liteEnabled) return;
    setSwitchingMode(true);
    try {
      const res = await api.setRoutingMode({ liteEnabled, reload: true });
      setActiveTab(liteEnabled ? 'lite' : 'proxy');
      if (res.restartRequired) {
        toast.warn(t('toast.savedRestartNeeded'));
      } else {
        toast.success(t('toast.savedAndReloaded'));
      }
      await Promise.all([loadRouting(), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSwitchingMode(false);
    }
  };

  // --- Classic Proxy handlers ---
  const openAddServer = () => {
    setEditingServer(null);
    setSrvName('');
    setSrvAddress('127.0.0.1:25566');
    setSrvAddToTry(false);
    setSrvTestPing(null);
    setServerModalOpen(true);
  };

  const openEditServer = (srv: BackendServer) => {
    setEditingServer(srv);
    setSrvName(srv.name);
    setSrvAddress(srv.address);
    setSrvAddToTry(false);
    setSrvTestPing(null);
    setServerModalOpen(true);
  };

  const handleTestModalSlp = async () => {
    if (!srvAddress.trim()) return;
    setSrvTesting(true);
    setSrvTestPing(null);
    try {
      const res = await api.pingServer({ address: srvAddress.trim() });
      setSrvTestPing(res);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSrvTesting(false);
    }
  };

  const handleSaveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!srvName.trim() || !srvAddress.trim()) return;
    setSrvSaving(true);
    try {
      const res = editingServer
        ? await api.updateServer(editingServer.name, {
            newName: srvName.trim() !== editingServer.name ? srvName.trim() : undefined,
            address: srvAddress.trim(),
            reload: true,
          })
        : await api.createServer({
            name: srvName.trim(),
            address: srvAddress.trim(),
            addToTry: srvAddToTry,
            reload: true,
          });
      setServerModalOpen(false);
      const [, nextStatus] = await Promise.all([loadRouting(), refreshStatus()]);
      if (res.restartRequired || nextStatus?.restartRequired) {
        toast.warn(t('toast.savedRestartNeeded'));
      } else if (
        res.reloaded ||
        res.hotReloadable ||
        (nextStatus?.runtimeState === 'running' && nextStatus.gateApi.connected)
      ) {
        toast.success(t('toast.savedAndReloaded'));
      } else {
        toast.success(t('toast.saved'));
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSrvSaving(false);
    }
  };

  const handleDeleteServer = async () => {
    if (!deleteTarget) return;
    const name = deleteTarget;
    setDeleteTarget(null);
    try {
      const res = await api.deleteServer(name, true, true);
      const [, nextStatus] = await Promise.all([loadRouting(), refreshStatus()]);
      if (res.restartRequired || nextStatus?.restartRequired) {
        toast.warn(t('toast.savedRestartNeeded'));
      } else if (
        res.reloaded ||
        res.hotReloadable ||
        (nextStatus?.runtimeState === 'running' && nextStatus.gateApi.connected)
      ) {
        toast.success(t('toast.savedAndReloaded'));
      } else {
        toast.success(t('toast.saved'));
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    }
  };

  const handleQuickPing = async (address: string, key: string) => {
    setPingingKey(key);
    try {
      const res = await api.pingServer({ address });
      if (res.status === 'online' || res.status === 'degraded') {
        toast.success(
          t('toast.pingSuccess', { ms: res.latencyMs !== null ? Math.round(res.latencyMs) : 0 }),
          res.versionName ?? undefined,
        );
      } else {
        toast.warn(t('toast.pingFailed', { error: res.error || res.status }));
      }
      await loadRouting();
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setPingingKey(null);
    }
  };

  const moveTry = (idx: number, delta: number) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= tryOrder.length) return;
    const copy = [...tryOrder];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    setTryOrder(copy);
    setTryDirty(true);
  };

  const handleSaveTry = async () => {
    setSavingTry(true);
    try {
      const res = await api.updateTryOrder({
        try: tryOrder,
        failoverOnUnexpectedServerDisconnect: failoverOnDisconnect,
        reload: true,
      });
      setTryDirty(false);
      if (res.restartRequired) toast.warn(t('toast.savedRestartNeeded'));
      else toast.success(t('toast.saved'));
      await Promise.all([loadRouting(), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSavingTry(false);
    }
  };

  const handleAddForcedHost = () => {
    const host = newForcedHost.trim().toLowerCase();
    if (!host) return;
    if (forcedHosts.some((f) => f.host.toLowerCase() === host)) return;
    setForcedHosts((prev) => [
      ...prev,
      { host, servers: serverNames.length > 0 ? [serverNames[0]] : [] },
    ]);
    setNewForcedHost('');
    setForcedDirty(true);
  };

  const toggleForcedHostServer = (idx: number, srvNameToToggle: string) => {
    setForcedHosts((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const exists = row.servers.includes(srvNameToToggle);
        return {
          ...row,
          servers: exists
            ? row.servers.filter((s) => s !== srvNameToToggle)
            : [...row.servers, srvNameToToggle],
        };
      }),
    );
    setForcedDirty(true);
  };

  const handleSaveForcedHosts = async () => {
    setSavingForced(true);
    try {
      const map: Record<string, string[]> = {};
      for (const row of forcedHosts) {
        if (row.host.trim() && row.servers.length > 0) {
          map[row.host.trim()] = row.servers;
        }
      }
      const res = await api.updateForcedHosts({ forcedHosts: map, reload: true });
      setForcedDirty(false);
      if (res.restartRequired) toast.warn(t('toast.savedRestartNeeded'));
      else toast.success(t('toast.saved'));
      await Promise.all([loadRouting(), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSavingForced(false);
    }
  };

  // --- Lite Mode handlers ---
  const openAddRoute = () => {
    setEditingRouteIdx(null);
    setRouteDraft(routeToDraft());
    setRouteModalOpen(true);
  };

  const openEditRoute = (idx: number) => {
    setEditingRouteIdx(idx);
    setRouteDraft(routeToDraft(liteRoutes[idx]));
    setRouteModalOpen(true);
  };

  const handleCommitRouteDraft = (e: React.FormEvent) => {
    e.preventDefault();
    const input = draftToRouteInput(routeDraft);
    if (input.host.length === 0 || input.backend.length === 0) return;

    const hydrated: LiteRoute = {
      host: input.host,
      backend: input.backend,
      strategy: input.strategy ?? 'sequential',
      proxyProtocol: Boolean(input.proxyProtocol),
      tcpShieldRealIP: Boolean(input.tcpShieldRealIP),
      modifyVirtualHost: Boolean(input.modifyVirtualHost),
      cachePingTTL: input.cachePingTTL ?? '10s',
      fallback: input.fallback ?? null,
    };

    setLiteRoutes((prev) => {
      if (editingRouteIdx === null) return [...prev, hydrated];
      return prev.map((item, i) => (i === editingRouteIdx ? hydrated : item));
    });
    setLiteDirty(true);
    setRouteModalOpen(false);
  };

  const moveLiteRoute = (idx: number, delta: number) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= liteRoutes.length) return;
    const copy = [...liteRoutes];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    setLiteRoutes(copy);
    setLiteDirty(true);
  };

  const duplicateLiteRoute = (idx: number) => {
    const src = liteRoutes[idx];
    if (!src) return;
    const clone: LiteRoute = JSON.parse(JSON.stringify(src)) as LiteRoute;
    setLiteRoutes((prev) => [...prev.slice(0, idx + 1), clone, ...prev.slice(idx + 1)]);
    setLiteDirty(true);
  };

  const deleteLiteRoute = (idx: number) => {
    setLiteRoutes((prev) => prev.filter((_, i) => i !== idx));
    setLiteDirty(true);
  };

  const handleSaveLiteRoutes = async () => {
    setSavingLite(true);
    try {
      const payload: LiteRouteInput[] = liteRoutes.map((r) => ({
        host: r.host,
        backend: r.backend,
        strategy: r.strategy || 'sequential',
        proxyProtocol: r.proxyProtocol,
        tcpShieldRealIP: r.tcpShieldRealIP,
        modifyVirtualHost: r.modifyVirtualHost,
        cachePingTTL: r.cachePingTTL || '10s',
        fallback: r.fallback,
      }));
      const res = await api.updateLiteRoutes({ routes: payload, reload: true });
      setLiteRoutes(res.routes);
      setLiteDirty(false);
      if (res.restartRequired) {
        toast.warn(t('toast.savedRestartNeeded'));
      } else if (res.reloaded || res.hotReloadable) {
        toast.success(t('toast.savedAndReloaded'));
      } else {
        toast.success(t('toast.saved'));
      }
      await Promise.all([loadRouting(), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSavingLite(false);
    }
  };

  const handleTestLiteRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testHost.trim()) return;
    setTestingRoute(true);
    try {
      const res = await api.testLiteRoute({ host: testHost.trim() });
      setTestResult(res);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setTestingRoute(false);
    }
  };

  const draftCaptureValidation = useMemo(() => {
    const hosts = routeDraft.hostsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const backends = routeDraft.backendsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const maxWildcards = hosts.reduce((acc, h) => Math.max(acc, countWildcards(h)), 0);
    const maxRef = getMaxCaptureRef(backends);
    return { invalid: maxRef > maxWildcards, maxRef, maxWildcards };
  }, [routeDraft.hostsText, routeDraft.backendsText]);

  const liteEnabled = routing?.liteEnabled ?? false;
  const availableToAddToTry = serverNames.filter((n) => !tryOrder.includes(n));

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('routing.title')}
        meta={
          routing ? (
            <span className="inline-flex items-center gap-2">
              <span>{t('routing.modeHeader')}:</span>
              <StatusDot
                tone="ok"
                size="sm"
                label={liteEnabled ? t('mode.lite') : t('mode.proxy')}
              />
            </span>
          ) : undefined
        }
        actions={
          <>
            <Button
              size="sm"
              variant="primary"
              onClick={() => setQuickWizardOpen(true)}
              leftIcon={<Plus className="h-3.5 w-3.5" />}
            >
              {isZh ? '快速创建转发' : 'Quick Forward'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void loadRouting()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              {t('action.refresh')}
            </Button>
            {routing && (
              <Button
                size="sm"
                variant="secondary"
                loading={switchingMode}
                onClick={() => void handleModeSwitch(!liteEnabled)}
              >
                {t('routing.switchMode')}: {liteEnabled ? t('mode.proxy') : t('mode.lite')}
              </Button>
            )}
          </>
        }
      />

      <UnderlineTabs
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as 'proxy' | 'lite')}
        tabs={[
          {
            id: 'proxy',
            label: !liteEnabled
              ? `${t('routing.tabProxy')} · ${t('routing.activeBadge')}`
              : t('routing.tabProxy'),
            count: routing?.servers.length ?? 0,
          },
          {
            id: 'lite',
            label: liteEnabled
              ? `${t('routing.tabLite')} · ${t('routing.activeBadge')}`
              : t('routing.tabLite'),
            count: liteRoutes.length,
          },
        ]}
      />

      {loading ? (
        <Panel padding="md">
          <div className="space-y-2.5">
            <Skeleton height={28} />
            <Skeleton height={28} />
            <Skeleton height={28} />
          </div>
        </Panel>
      ) : activeTab === 'proxy' ? (
        <div className="space-y-4">
          {liteEnabled && (
            <InlineAlert
              variant="info"
              compact
              action={
                <Button
                  size="xs"
                  variant="secondary"
                  loading={switchingMode}
                  onClick={() => void handleModeSwitch(false)}
                >
                  {t('routing.switchMode')}
                </Button>
              }
            >
              {t('routing.proxyInactiveBanner')}
            </InlineAlert>
          )}

          {/* Backend Servers Table */}
          <Panel padding="none">
            <PanelHeader
              title={t('routing.servers')}
              meta={t('routing.proxyCardDesc')}
              actions={
                <Button
                  variant="primary"
                  size="sm"
                  onClick={openAddServer}
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                >
                  {t('routing.addServer')}
                </Button>
              }
            />
            {routing && routing.servers.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t('routing.colStatus')}</Th>
                    <Th>{t('routing.colName')}</Th>
                    <Th>{t('routing.colAddress')}</Th>
                    <Th>{t('routing.colHealth')}</Th>
                    <Th align="right">{t('routing.colPlayers')}</Th>
                    <Th>{t('routing.colFallback')}</Th>
                    <Th align="right">{t('routing.colActions')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {routing.servers.map((srv) => {
                    const st = srv.health.status;
                    return (
                      <tr key={srv.name}>
                        <Td nowrap>
                          <StatusDot
                            tone={healthStatusTone(st)}
                            label={t(`status.${st}`)}
                          />
                        </Td>
                        <Td nowrap className="font-medium">
                          {srv.name}
                        </Td>
                        <Td mono muted nowrap>
                          {srv.address}
                        </Td>
                        <Td nowrap>
                          <div className="flex items-center gap-2">
                            <PingBars
                              status={st}
                              latencyMs={
                                st === 'online' || st === 'degraded'
                                  ? srv.health.latencyMs
                                  : null
                              }
                            />
                            {(st === 'offline' ? srv.health.error : srv.health.versionName) && (
                              <span className="max-w-[180px] truncate text-[12px] text-[var(--text-muted)]">
                                {st === 'offline'
                                  ? srv.health.error
                                  : srv.health.versionName}
                              </span>
                            )}
                          </div>
                        </Td>
                        <Td mono muted align="right" nowrap>
                          {typeof srv.health.onlinePlayers === 'number'
                            ? `${srv.health.onlinePlayers} / ${srv.health.maxPlayers ?? '?'}`
                            : '—'}
                        </Td>
                        <Td mono muted nowrap>
                          {srv.tryIndex >= 0 ? `#${srv.tryIndex + 1}` : '—'}
                        </Td>
                        <Td align="right" nowrap>
                          <div className="inline-flex items-center gap-1">
                            <Button
                              size="xs"
                              variant="ghost"
                              loading={pingingKey === srv.name}
                              onClick={() => void handleQuickPing(srv.address, srv.name)}
                              title={t('action.ping')}
                            >
                              <Radio className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => openEditServer(srv)}
                              title={t('action.edit')}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                              onClick={() => setDeleteTarget(srv.name)}
                              title={t('action.delete')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState
                title={t('overview.backends.empty')}
                action={
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={openAddServer}
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                  >
                    {t('routing.addServer')}
                  </Button>
                }
              />
            )}
          </Panel>

          {/* Try Fallback Order & Forced Hosts */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Try Fallback Order */}
            <Panel padding="none">
              <PanelHeader
                title={t('routing.try')}
                meta={t('routing.tryDesc')}
                actions={
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!tryDirty}
                    loading={savingTry}
                    onClick={() => void handleSaveTry()}
                    leftIcon={<Save className="h-3.5 w-3.5" />}
                  >
                    {t('action.save')}
                  </Button>
                }
              />
              {tryOrder.length > 0 && (
                <div className="divide-y divide-[var(--border-muted)] border-b border-[var(--border-muted)]">
                  {tryOrder.map((name, idx) => {
                    const missing = !serverNameSet.has(name);
                    return (
                      <div
                        key={`${name}_${idx}`}
                        className="flex items-center justify-between gap-2 px-3.5 py-2 hover:bg-[var(--state-hover-bg)]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <MonoText muted size="xs" className="w-5">
                            #{idx + 1}
                          </MonoText>
                          <MonoText size="md">{name}</MonoText>
                          {missing && (
                            <Badge variant="danger">{t('routing.unregisteredServer')}</Badge>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={idx === 0}
                            onClick={() => moveTry(idx, -1)}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={idx === tryOrder.length - 1}
                            onClick={() => moveTry(idx, 1)}
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                            onClick={() => {
                              setTryOrder((prev) => prev.filter((_, i) => i !== idx));
                              setTryDirty(true);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <PanelBody padding="sm" className="space-y-3">
                {availableToAddToTry.length > 0 && (
                  <Select
                    value=""
                    fullWidth
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      setTryOrder((prev) => [...prev, val]);
                      setTryDirty(true);
                    }}
                  >
                    <option value="">{t('routing.addToTry')}</option>
                    {availableToAddToTry.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                )}

                <Switch
                  checked={failoverOnDisconnect}
                  onChange={(v) => {
                    setFailoverOnDisconnect(v);
                    setTryDirty(true);
                  }}
                  label={t('routing.failoverToggle')}
                  description={t('routing.failoverDesc')}
                />
              </PanelBody>
            </Panel>

            {/* Forced Hosts */}
            <Panel padding="none">
              <PanelHeader
                title={t('routing.forcedHosts')}
                meta={t('routing.forcedHostsDesc')}
                actions={
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!forcedDirty}
                    loading={savingForced}
                    onClick={() => void handleSaveForcedHosts()}
                    leftIcon={<Save className="h-3.5 w-3.5" />}
                  >
                    {t('action.save')}
                  </Button>
                }
              />
              <div className="border-b border-[var(--border-muted)] px-3.5 py-2.5">
                <div className="flex gap-2">
                  <Input
                    mono
                    value={newForcedHost}
                    onChange={(e) => setNewForcedHost(e.target.value)}
                    placeholder={t('routing.hostnamePlaceholder')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddForcedHost();
                      }
                    }}
                  />
                  <Button
                    size="md"
                    variant="secondary"
                    onClick={handleAddForcedHost}
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                  >
                    {t('routing.addForcedHost')}
                  </Button>
                </div>
              </div>

              {forcedHosts.length > 0 ? (
                <div className="divide-y divide-[var(--border-muted)]">
                  {forcedHosts.map((row, idx) => (
                    <div key={`${row.host}_${idx}`} className="px-3.5 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <MonoText size="md" className="font-medium">
                          {row.host}
                        </MonoText>
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                          onClick={() => {
                            setForcedHosts((prev) => prev.filter((_, i) => i !== idx));
                            setForcedDirty(true);
                          }}
                          title={t('action.delete')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {serverNames.map((sName) => {
                          const active = row.servers.includes(sName);
                          const orderNum = row.servers.indexOf(sName);
                          return (
                            <button
                              key={sName}
                              type="button"
                              onClick={() => toggleForcedHostServer(idx, sName)}
                              className={cn(
                                'rounded-[4px] border px-2 py-0.5 font-mono text-[12px] transition-colors',
                                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                                active
                                  ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-fg)]'
                                  : 'border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              {active ? `${orderNum + 1}. ` : '+ '}
                              {sName}
                            </button>
                          );
                        })}
                        {row.servers
                          .filter((s) => !serverNameSet.has(s))
                          .map((bad) => (
                            <Badge key={bad} variant="danger" mono>
                              {bad} ({t('routing.unregisteredServer')})
                            </Badge>
                          ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState compact title={t('routing.noForcedHosts')} />
              )}
            </Panel>
          </div>
        </div>
      ) : (
        /* LITE MODE TAB */
        <div className="space-y-4">
          {!liteEnabled && (
            <InlineAlert
              variant="info"
              compact
              action={
                <Button
                  size="xs"
                  variant="secondary"
                  loading={switchingMode}
                  onClick={() => void handleModeSwitch(true)}
                >
                  {t('routing.switchMode')}
                </Button>
              }
            >
              {t('routing.liteInactiveBanner')}
            </InlineAlert>
          )}

          {/* Interactive Route Matcher Tester */}
          <Panel padding="none">
            <PanelHeader title={t('routing.routeTesterTitle')} />
            <PanelBody padding="sm" className="space-y-2.5">
              <form onSubmit={handleTestLiteRoute} className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                  <Search className="pointer-events-none absolute top-2 left-2.5 h-4 w-4 text-[var(--text-muted)]" />
                  <Input
                    mono
                    value={testHost}
                    onChange={(e) => setTestHost(e.target.value)}
                    placeholder={t('routing.routeTesterPlaceholder')}
                    className="pl-8"
                  />
                </div>
                <Button type="submit" size="md" variant="secondary" loading={testingRoute}>
                  {t('routing.routeTesterRun')}
                </Button>
              </form>

              {testResult && (
                <InlineAlert
                  compact
                  variant={testResult.matched ? 'ok' : 'warn'}
                  title={
                    testResult.matched
                      ? t('routing.routeMatched', {
                          index: testResult.routeIndex + 1,
                          pattern: testResult.matchedPattern,
                        })
                      : t('routing.routeNoMatch')
                  }
                >
                  {testResult.matched && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
                      <span>
                        <span className="text-[var(--text-muted)]">{t('routing.strategy')}: </span>
                        <MonoText size="xs">{testResult.strategy || 'sequential'}</MonoText>
                      </span>
                      <span>
                        <span className="text-[var(--text-muted)]">
                          {t('routing.resolvedBackends')}:{' '}
                        </span>
                        <MonoText size="xs">{testResult.resolvedBackends.join(', ')}</MonoText>
                      </span>
                      {testResult.captures.length > 0 && (
                        <span>
                          <span className="text-[var(--text-muted)]">{t('routing.captures')}: </span>
                          <MonoText size="xs">
                            {testResult.captures.map((cap, i) => `$${i + 1}=${cap}`).join('  ')}
                          </MonoText>
                        </span>
                      )}
                    </div>
                  )}
                </InlineAlert>
              )}
            </PanelBody>
          </Panel>

          {/* Ordered Lite Routes Table */}
          <Panel padding="none">
            <PanelHeader
              title={t('routing.liteRoutes')}
              meta={
                liteDirty ? (
                  <StatusDot tone="warn" size="sm" label={t('routing.unsavedChanges')} />
                ) : (
                  t('routing.liteRoutesDesc')
                )
              }
              actions={
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={openAddRoute}
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                  >
                    {t('routing.addLiteRoute')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!liteDirty}
                    loading={savingLite}
                    onClick={() => void handleSaveLiteRoutes()}
                    leftIcon={<Save className="h-3.5 w-3.5" />}
                  >
                    {t('action.saveAndApply')}
                  </Button>
                </>
              }
            />
            {liteRoutes.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th className="w-12">#</Th>
                    <Th>{t('routing.hostPatterns')}</Th>
                    <Th>{t('routing.backends')}</Th>
                    <Th>{t('routing.strategy')}</Th>
                    <Th>{t('listeners.field.advanced')}</Th>
                    <Th align="right">{t('routing.colActions')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {liteRoutes.map((route, idx) => {
                    const isTestMatch = testResult?.matched && testResult.routeIndex === idx;
                    const optionLabels: string[] = [];
                    if (route.proxyProtocol) optionLabels.push('PROXY Protocol');
                    if (route.tcpShieldRealIP) optionLabels.push('TCPShield');
                    if (route.modifyVirtualHost) optionLabels.push(t('routing.modifyVirtualHost'));
                    if (route.fallback) optionLabels.push(t('routing.fallbackSection'));
                    optionLabels.push(`TTL ${route.cachePingTTL || '10s'}`);

                    return (
                      <tr
                        key={idx}
                        className={cn(isTestMatch && 'bg-[var(--accent-subtle)]')}
                      >
                        <Td mono muted nowrap>
                          #{idx + 1}
                        </Td>
                        <Td mono>
                          <div className="flex flex-wrap gap-1">
                            {route.host.map((h) => (
                              <span
                                key={h}
                                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[12px]"
                              >
                                {h}
                              </span>
                            ))}
                          </div>
                        </Td>
                        <Td>
                          <div className="flex flex-col gap-1">
                            {route.backend.map((b) => {
                              const bh = route.backendHealth?.find((x) => x.address === b);
                              return (
                                <div key={b} className="inline-flex items-center gap-2">
                                  <StatusDot
                                    size="sm"
                                    tone={healthStatusTone(bh?.status)}
                                    mono
                                    label={b}
                                  />
                                  {bh &&
                                    (bh.status === 'online' || bh.status === 'degraded') &&
                                    bh.latencyMs !== null && (
                                      <MonoText muted size="xs">
                                        {Math.round(bh.latencyMs)} ms
                                      </MonoText>
                                    )}
                                </div>
                              );
                            })}
                          </div>
                        </Td>
                        <Td muted nowrap>
                          {t(`routing.strategy.${route.strategy || 'sequential'}`)}
                        </Td>
                        <Td muted>
                          <span className="text-[12px]">{optionLabels.join(' · ')}</span>
                        </Td>
                        <Td align="right" nowrap>
                          <div className="inline-flex items-center gap-0.5">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={idx === 0}
                              onClick={() => moveLiteRoute(idx, -1)}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={idx === liteRoutes.length - 1}
                              onClick={() => moveLiteRoute(idx, 1)}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => duplicateLiteRoute(idx)}
                              title={t('action.duplicate')}
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => openEditRoute(idx)}
                              title={t('action.edit')}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                              onClick={() => deleteLiteRoute(idx)}
                              title={t('action.delete')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState
                title={t('routing.noLiteRoutes')}
                action={
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={openAddRoute}
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                  >
                    {t('routing.addLiteRoute')}
                  </Button>
                }
              />
            )}
          </Panel>
        </div>
      )}

      {/* Add/Edit Proxy Server Modal */}
      <Modal
        open={serverModalOpen}
        onClose={() => setServerModalOpen(false)}
        title={editingServer ? t('routing.editServer') : t('routing.addServer')}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setServerModalOpen(false)}>
              {t('action.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={srvSaving}
              onClick={(e) => void handleSaveServer(e)}
            >
              {t('action.save')}
            </Button>
          </>
        }
      >
        <form onSubmit={handleSaveServer} className="space-y-3">
          <FormRow
            layout="top"
            required
            label={t('routing.serverName')}
            hint={t('routing.serverNameHint')}
          >
            <Input
              mono
              value={srvName}
              onChange={(e) => setSrvName(e.target.value)}
              placeholder="lobby"
              required
            />
          </FormRow>

          <FormRow layout="top" required label={t('routing.serverAddress')}>
            <div className="flex gap-2">
              <Input
                mono
                value={srvAddress}
                onChange={(e) => setSrvAddress(e.target.value)}
                placeholder="127.0.0.1:25566"
                required
              />
              <Button
                variant="secondary"
                loading={srvTesting}
                onClick={() => void handleTestModalSlp()}
                leftIcon={<Radio className="h-3.5 w-3.5" />}
              >
                {t('routing.testSlp')}
              </Button>
            </div>
          </FormRow>

          {srvTestPing && (
            <InlineAlert
              compact
              variant={srvTestPing.status === 'online' ? 'ok' : 'danger'}
              title={
                <div className="flex items-center justify-between gap-2">
                  <span>
                    {srvTestPing.status === 'online'
                      ? `${srvTestPing.versionName || t('status.online')} (${srvTestPing.onlinePlayers ?? 0}/${srvTestPing.maxPlayers ?? 0})`
                      : srvTestPing.error || t('status.offline')}
                  </span>
                  <PingBars
                    status={srvTestPing.status}
                    latencyMs={
                      srvTestPing.status === 'online' || srvTestPing.status === 'degraded'
                        ? srvTestPing.latencyMs
                        : null
                    }
                  />
                </div>
              }
            >
              {srvTestPing.motd && (
                <div className="mt-2 rounded-[4px] border border-[var(--border-default)] bg-[#141114] p-2">
                  <MinecraftText text={srvTestPing.motd} maxLines={2} className="text-xs" />
                </div>
              )}
            </InlineAlert>
          )}

          {!editingServer && (
            <div className="border-t border-[var(--border-muted)] pt-3">
              <Switch
                checked={srvAddToTry}
                onChange={setSrvAddToTry}
                label={t('routing.addToTryOnCreate')}
              />
            </div>
          )}
        </form>
      </Modal>

      {/* Add/Edit Lite Route Modal */}
      <Modal
        open={routeModalOpen}
        onClose={() => setRouteModalOpen(false)}
        title={
          editingRouteIdx === null ? t('routing.addLiteRoute') : t('routing.editLiteRoute')
        }
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRouteModalOpen(false)}>
              {t('action.cancel')}
            </Button>
            <Button variant="primary" onClick={(e) => handleCommitRouteDraft(e)}>
              {t('action.confirm')}
            </Button>
          </>
        }
      >
        <form onSubmit={handleCommitRouteDraft} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormRow
              layout="top"
              required
              label={t('routing.hostPatterns')}
              hint={t('routing.hostPatternsHint')}
            >
              <Textarea
                mono
                rows={3}
                value={routeDraft.hostsText}
                onChange={(e) =>
                  setRouteDraft((d) => ({ ...d, hostsText: e.target.value }))
                }
                placeholder={'play.example.com\n*.example.com'}
              />
            </FormRow>
            <FormRow
              layout="top"
              required
              label={t('routing.backends')}
              hint={t('routing.backendsHint')}
            >
              <Textarea
                mono
                rows={3}
                value={routeDraft.backendsText}
                onChange={(e) =>
                  setRouteDraft((d) => ({ ...d, backendsText: e.target.value }))
                }
                placeholder={'127.0.0.1:25566\n$1.internal:25565'}
              />
            </FormRow>
          </div>

          {draftCaptureValidation.invalid && (
            <InlineAlert compact variant="warn">
              {t('routing.captureWarning', {
                n: draftCaptureValidation.maxRef,
                max: draftCaptureValidation.maxWildcards,
              })}
            </InlineAlert>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormRow layout="top" label={t('routing.strategy')}>
              <Select
                fullWidth
                value={routeDraft.strategy || 'sequential'}
                onChange={(e) =>
                  setRouteDraft((d) => ({
                    ...d,
                    strategy: e.target.value as LiteStrategy,
                  }))
                }
              >
                {LITE_STRATEGIES.map((st) => (
                  <option key={st} value={st}>
                    {t(`routing.strategy.${st}`)}
                  </option>
                ))}
              </Select>
            </FormRow>
            <FormRow layout="top" label={t('routing.cachePingTTL')}>
              <Input
                mono
                value={routeDraft.cachePingTTL}
                disabled={routeDraft.disablePingCache}
                onChange={(e) =>
                  setRouteDraft((d) => ({ ...d, cachePingTTL: e.target.value }))
                }
                placeholder="10s"
              />
            </FormRow>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-muted)] pt-3 sm:grid-cols-2">
            <Switch
              checked={routeDraft.disablePingCache}
              onChange={(v) => setRouteDraft((d) => ({ ...d, disablePingCache: v }))}
              label={t('routing.disablePingCache')}
            />
            <Switch
              checked={routeDraft.proxyProtocol}
              onChange={(v) => setRouteDraft((d) => ({ ...d, proxyProtocol: v }))}
              label={t('routing.proxyProtocol')}
            />
            <Switch
              checked={routeDraft.tcpShieldRealIP}
              onChange={(v) => setRouteDraft((d) => ({ ...d, tcpShieldRealIP: v }))}
              label={t('routing.tcpShieldRealIP')}
            />
            <Switch
              checked={routeDraft.modifyVirtualHost}
              onChange={(v) => setRouteDraft((d) => ({ ...d, modifyVirtualHost: v }))}
              label={t('routing.modifyVirtualHost')}
            />
          </div>

          <div className="space-y-3 border-t border-[var(--border-muted)] pt-3">
            <Switch
              checked={routeDraft.fallbackEnabled}
              onChange={(v) => setRouteDraft((d) => ({ ...d, fallbackEnabled: v }))}
              label={t('routing.fallbackSection')}
              description={t('routing.fallbackEnable')}
            />

            {routeDraft.fallbackEnabled && (
              <div className="space-y-3 border-t border-[var(--border-muted)] pt-3">
                <FormRow layout="top" label={t('routing.fallbackMotd')}>
                  <Textarea
                    mono
                    rows={2}
                    value={routeDraft.fallbackMotd}
                    onChange={(e) =>
                      setRouteDraft((d) => ({ ...d, fallbackMotd: e.target.value }))
                    }
                  />
                  <div className="mt-2 rounded-[4px] border border-[var(--border-default)] bg-[#141114] p-2.5">
                    <MinecraftText
                      text={routeDraft.fallbackMotd}
                      maxLines={2}
                      className="text-xs"
                    />
                  </div>
                </FormRow>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <FormRow
                    layout="top"
                    label={t('routing.fallbackVersionName')}
                    className="col-span-2"
                  >
                    <Input
                      value={routeDraft.fallbackVersionName}
                      onChange={(e) =>
                        setRouteDraft((d) => ({
                          ...d,
                          fallbackVersionName: e.target.value,
                        }))
                      }
                    />
                  </FormRow>
                  <FormRow layout="top" label={t('routing.fallbackProtocol')}>
                    <Input
                      mono
                      type="number"
                      value={routeDraft.fallbackProtocol}
                      onChange={(e) =>
                        setRouteDraft((d) => ({
                          ...d,
                          fallbackProtocol: Number(e.target.value),
                        }))
                      }
                    />
                  </FormRow>
                  <div className="grid grid-cols-2 gap-2">
                    <FormRow layout="top" label={t('routing.fallbackOnline')}>
                      <Input
                        mono
                        type="number"
                        value={routeDraft.fallbackOnline}
                        onChange={(e) =>
                          setRouteDraft((d) => ({
                            ...d,
                            fallbackOnline: Number(e.target.value),
                          }))
                        }
                      />
                    </FormRow>
                    <FormRow layout="top" label={t('routing.fallbackMax')}>
                      <Input
                        mono
                        type="number"
                        value={routeDraft.fallbackMax}
                        onChange={(e) =>
                          setRouteDraft((d) => ({
                            ...d,
                            fallbackMax: Number(e.target.value),
                          }))
                        }
                      />
                    </FormRow>
                  </div>
                </div>
              </div>
            )}
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteServer}
        danger
        title={t('routing.deleteServerTitle', { name: deleteTarget ?? '' })}
        description={t('routing.deleteServerDesc')}
        confirmLabel={t('action.delete')}
        cancelLabel={t('action.cancel')}
      />
      <QuickForwardWizard
        open={quickWizardOpen}
        onClose={() => setQuickWizardOpen(false)}
        onCreated={() => {
          void loadRouting();
          void refreshStatus();
        }}
      />
    </div>
  );
};
