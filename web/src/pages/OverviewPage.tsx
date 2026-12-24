import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  Check,
  Copy,
  Cpu,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCw,
  Server,
  Settings,
  Square,
  Users,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  MetricPoint,
  MetricsRange,
  NetworkDiagnosticReport,
  PortRole,
  PortSummaryItem,
  ProxyLine,
  RoutingState,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import { listenersApi } from '../lib/listeners-api';
import { QuickForwardWizard } from '../components/QuickForwardWizard';
import { NetworkDiagnosticsModal } from '../components/NetworkDiagnosticsPanel';
import {
  cn,
  copyToClipboard,
  formatBandwidth,
  formatTimeShort,
  formatUptime,
} from '../lib/cn';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import {
  Badge,
  Button,
  ConfirmModal,
  DataTable,
  EmptyState,
  InlineAlert,
  KeyValueGrid,
  MonoText,
  PageHeader,
  Panel,
  PanelHeader,
  PingBars,
  SectionHeader,
  StatusDot,
  Td,
  Th,
  type StatusTone,
} from '../components/ui/Primitives';

const RANGES: MetricsRange[] = ['15m', '1h', '6h', '24h'];

export const OverviewPage: React.FC = () => {
  const { locale, t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const {
    status,
    runtimeBusy,
    runRuntimeAction,
    subscribeMetrics,
    subscribeServerHealth,
    subscribeListenersChanged,
    refreshStatus,
  } = useAppState();

  const [range, setRange] = useState<MetricsRange>('1h');
  const [metrics, setMetrics] = useState<MetricPoint[]>([]);
  const [metricsLoading, setMetricsLoading] = useState(true);
  const [routing, setRouting] = useState<RoutingState | null>(null);
  const [ports, setPorts] = useState<PortSummaryItem[]>([]);
  const [portsLoaded, setPortsLoaded] = useState(false);
  const [listeners, setListeners] = useState<ProxyLine[]>([]);
  const [togglingLineId, setTogglingLineId] = useState<string | null>(null);
  const [diagLine, setDiagLine] = useState<ProxyLine | null>(null);
  const [diagReport, setDiagReport] = useState<NetworkDiagnosticReport | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagClientRttMs, setDiagClientRttMs] = useState<number | null>(null);

  const openLineDiagnostics = useCallback(async (line: ProxyLine) => {
    setDiagLine(line);
    setDiagReport(null);
    setDiagError(null);
    setDiagLoading(true);
    try {
      const t0 = performance.now();
      await fetch('/api/v1/health').catch(() => undefined);
      setDiagClientRttMs(Math.round(performance.now() - t0));
      const report = await listenersApi.runLineDiagnostics(line.id, 4);
      setDiagReport(report);
    } catch (err) {
      setDiagError(err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setDiagLoading(false);
    }
  }, []);
  const [pingingKey, setPingingKey] = useState<string | null>(null);
  const [copiedConnect, setCopiedConnect] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'stop' | 'restart' | null>(null);
  const [quickWizardOpen, setQuickWizardOpen] = useState(false);
  const isZh = locale === 'zh-CN';

  const loadMetrics = useCallback(async (selectedRange: MetricsRange) => {
    setMetricsLoading(true);
    try {
      const res = await api.getMetrics(selectedRange);
      setMetrics(res.points);
    } catch {
      // ignore initial failure
    } finally {
      setMetricsLoading(false);
    }
  }, []);

  const loadRouting = useCallback(async () => {
    try {
      const data = await api.getRouting();
      setRouting(data);
    } catch {
      // ignore
    }
  }, []);

  const loadPorts = useCallback(async () => {
    try {
      const list = await api.getPorts();
      setPorts(list);
      setPortsLoaded(true);
    } catch {
      setPortsLoaded(true);
    }
  }, []);

  const loadListeners = useCallback(async () => {
    try {
      const res = await listenersApi.getListeners(false);
      setListeners(res.lines ?? []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadMetrics(range);
  }, [range, loadMetrics]);

  useEffect(() => {
    void loadRouting();
    void loadPorts();
    void loadListeners();
  }, [loadRouting, loadPorts, loadListeners]);

  useEffect(() => {
    return subscribeListenersChanged((payload) => {
      if (payload.lines) {
        setListeners(payload.lines);
      } else {
        void loadListeners();
      }
      void loadPorts();
    });
  }, [subscribeListenersChanged, loadPorts, loadListeners]);

  // Append real-time metric points from WebSocket
  useEffect(() => {
    return subscribeMetrics((pt) => {
      setMetrics((prev) => {
        if (prev.length === 0) return [pt];
        const next = [...prev, pt];
        const cap = range === '15m' ? 90 : range === '1h' ? 140 : 200;
        return next.length > cap ? next.slice(-cap) : next;
      });
    });
  }, [range, subscribeMetrics]);

  // Live backend health updates from WebSocket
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
          lite: {
            ...prev.lite,
            routes: prev.lite.routes.map((route) => ({
              ...route,
              backendHealth: route.backendHealth?.map((bh) =>
                bh.address === address
                  ? {
                      ...bh,
                      status: health.status,
                      latencyMs: health.latencyMs,
                      checkedAt: health.checkedAt,
                      error: health.error,
                    }
                  : bh,
              ),
            })),
          },
        };
      });
    });
  }, [subscribeServerHealth]);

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
        toast.warn(t('toast.pingFailed', { error: res.error || res.status }), address);
      }
      await loadRouting();
      await refreshStatus();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : String(err);
      toast.error(t('toast.pingFailed', { error: msg }));
    } finally {
      setPingingKey(null);
    }
  };

  const handleCopyConnect = async () => {
    if (!status?.connect.endpoint) return;
    const ok = await copyToClipboard(status.connect.endpoint);
    if (ok) {
      setCopiedConnect(true);
      toast.success(t('action.copied'), status.connect.endpoint);
      window.setTimeout(() => setCopiedConnect(false), 1800);
    }
  };

  const chartData = useMemo(
    () =>
      metrics.map((pt) => ({
        time: formatTimeShort(pt.timestamp).slice(0, 5),
        fullTime: formatTimeShort(pt.timestamp),
        onlinePlayers: pt.onlinePlayers,
        activeConnections: pt.activeConnections,
        ingressKB:
          pt.ingressBytesPerSec !== null
            ? Number((pt.ingressBytesPerSec / 1024).toFixed(1))
            : null,
        egressKB:
          pt.egressBytesPerSec !== null
            ? Number((pt.egressBytesPerSec / 1024).toFixed(1))
            : null,
        cpuPercent: pt.cpuPercent !== null ? Number(pt.cpuPercent.toFixed(1)) : null,
        memoryMB: pt.memoryMB !== null ? Number(pt.memoryMB.toFixed(1)) : null,
      })),
    [metrics],
  );

  const tooltipStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-surface)',
    border: '1px solid var(--border-default)',
    borderRadius: '6px',
    boxShadow: 'var(--shadow-popover)',
    fontSize: '12px',
    fontFamily: 'var(--font-mono)',
    color: 'var(--text-primary)',
  };

  // Single source of truth derived from AppState.status
  const runtimeState = status?.runtimeState ?? 'stopped';
  const isRunning = runtimeState === 'running';
  const isTransitioning =
    runtimeState === 'starting' || runtimeState === 'reloading' || runtimeState === 'stopping';
  const isExternal = status?.runtimeMode === 'external';
  const isBinaryMissing =
    runtimeState === 'binary_not_found' ||
    (status?.runtimeMode === 'managed' && Boolean(status.binary) && !status.binary.found);
  const canControlProcess = status?.capabilities?.canControlProcess ?? !isExternal;
  const apiEnabled = Boolean(status?.gateApi.enabled);
  const apiConnected = Boolean(status?.gateApi.connected);
  const isDegradedRunning = isRunning && apiEnabled && !apiConnected;
  const canReload = isRunning || apiConnected;
  const isLite = status?.proxyMode === 'lite';
  const summary = status?.summary;
  const serversTotal = summary?.serversTotal ?? 0;
  const serversOnline = summary?.serversOnline ?? 0;
  const unhealthyCount = Math.max(0, serversTotal - serversOnline);
  const gateDisplayVersion = status?.gateVersion ?? status?.binary?.version ?? null;

  const runtimeTone: StatusTone =
    runtimeState === 'running'
      ? isDegradedRunning
        ? 'warn'
        : 'ok'
      : runtimeState === 'error'
        ? 'danger'
        : runtimeState === 'binary_not_found' || isTransitioning
          ? 'warn'
          : 'neutral';

  const runtimeLabel =
    runtimeState === 'running'
      ? t('status.running')
      : runtimeState === 'starting'
        ? t('status.starting')
        : runtimeState === 'stopping'
          ? t('status.stopping')
          : runtimeState === 'reloading'
            ? t('status.reloading')
            : runtimeState === 'binary_not_found'
              ? t('status.binaryNotFound')
              : runtimeState === 'error'
                ? t('status.error')
                : t('status.stopped');

  const apiTone: StatusTone = apiConnected
    ? 'ok'
    : apiEnabled && isRunning
      ? 'danger'
      : 'neutral';

  const apiLabel = apiConnected
    ? t('status.apiConnected')
    : apiEnabled
      ? t('status.apiDisconnected')
      : t('gateApi.disabled');

  const hasThroughputSummary =
    Boolean(status?.capabilities?.hasThroughputMetrics) ||
    (summary?.ingressBytesPerSec !== null && summary?.ingressBytesPerSec !== undefined) ||
    (summary?.egressBytesPerSec !== null && summary?.egressBytesPerSec !== undefined);

  const showThroughputChart =
    Boolean(status?.capabilities?.hasThroughputMetrics) ||
    chartData.some((d) => d.ingressKB !== null || d.egressKB !== null);
  const hasPlayerSeriesData = chartData.some(
    (d) => d.onlinePlayers !== null || d.activeConnections !== null,
  );
  const hasResourceSeriesData = chartData.some(
    (d) => d.cpuPercent !== null || d.memoryMB !== null,
  );

  const primaryPlayerCount = isLite ? summary?.activeConnections : summary?.onlinePlayers;

  const portRoleLabel = (role: PortRole, owner?: string): string => {
    if (role === 'gate_api' && owner === 'Gate Health Service') {
      return t('listeners.portRole.health');
    }
    switch (role) {
      case 'web_panel':
        return t('listeners.portRole.webPanel');
      case 'gate_api':
        return t('listeners.portRole.gateApi');
      case 'mc_proxy':
        return t('listeners.portRole.mcProxy');
      case 'target_server':
        return t('listeners.portRole.targetServer');
    }
  };

  const formatPortOwner = (owner?: string): string | null => {
    if (!owner) return null;
    if (owner === 'Gate Manager' || owner === 'Web Panel' || owner === 'Gate Manager Web Panel') {
      return t('listeners.owner.webPanel');
    }
    if (owner === 'Gate Admin API' || owner === 'Gate Management API') {
      return t('listeners.owner.gateApi');
    }
    if (owner === 'Gate Health Service') {
      return t('listeners.owner.healthService');
    }
    if (owner === 'Gate Proxy' || owner === 'Gate Primary Proxy') {
      return t('listeners.owner.primaryProxy');
    }
    if (owner.endsWith(' target')) {
      return t('listeners.owner.targetSuffix', { name: owner.slice(0, -' target'.length) });
    }
    if (owner.startsWith('Classic server: ')) {
      return t('listeners.owner.classicServer', { name: owner.slice('Classic server: '.length) });
    }
    return owner;
  };

  // Show real port rows from /api/v1/ports; if not yet available, fall back to truthful status binds (never fake values)
  const displayPorts = useMemo<
    Array<{
      key: string;
      role: PortRole;
      bind: string;
      publicExposed: boolean | null;
      inUse: boolean | null;
      owner?: string;
    }>
  >(() => {
    if (ports.length > 0) {
      return ports.map((p, idx) => ({
        key: `${p.role}-${p.bind}-${idx}`,
        role: p.role,
        bind: p.bind || (p.port ? `:${p.port}` : '—'),
        publicExposed: p.publicExposed,
        inUse: p.inUse,
        owner: p.owner,
      }));
    }
    if (!portsLoaded || !status) return [];
    const targetAddrs =
      routing && !isLite
        ? routing.servers.map((s) => s.address)
        : routing && isLite
          ? routing.lite.routes.flatMap((r) => r.backend)
          : [];
    return [
      {
        key: 'web_panel',
        role: 'web_panel',
        bind: window.location.host || '—',
        publicExposed: null,
        inUse: true,
      },
      {
        key: 'gate_api',
        role: 'gate_api',
        bind: status.gateApi.bind || '—',
        publicExposed: status.gateApi.bind
          ? !status.gateApi.bind.startsWith('127.0.0.1:') &&
            !status.gateApi.bind.startsWith('localhost:') &&
            !status.gateApi.bind.startsWith('[::1]:')
          : null,
        inUse: status.gateApi.connected,
      },
      {
        key: 'mc_proxy',
        role: 'mc_proxy',
        bind: status.bind || '—',
        publicExposed: null,
        inUse: isRunning,
      },
      {
        key: 'target_server',
        role: 'target_server',
        bind: targetAddrs.length > 0 ? targetAddrs.join(', ') : '—',
        publicExposed: null,
        inUse: null,
      },
    ];
  }, [ports, portsLoaded, status, routing, isLite, isRunning]);

  const healthTone = (st: string): StatusTone => {
    if (st === 'online') return 'ok';
    if (st === 'degraded') return 'warn';
    if (st === 'offline') return 'danger';
    return 'neutral';
  };

  const healthLabel = (st: string): string => {
    if (st === 'online') return t('status.online');
    if (st === 'degraded') return t('status.degraded');
    if (st === 'offline') return t('status.offline');
    return t('status.unknown');
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('overview.title')}
        meta={
          <span className="inline-flex flex-wrap items-center gap-2">
            <MonoText muted size="sm">
              {gateDisplayVersion ? `Gate ${gateDisplayVersion}` : t('overview.versionUnknown')}
            </MonoText>
            <span>·</span>
            <span>{isLite ? t('mode.lite') : t('mode.proxy')}</span>
            <span>/</span>
            <span>{isExternal ? t('runtime.external') : t('runtime.managed')}</span>
          </span>
        }
        actions={
          <>
            <Button
              size="sm"
              variant="primary"
              onClick={() => setQuickWizardOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" />
              {isZh ? '快速创建转发' : 'Quick Forward'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void refreshStatus();
                void loadMetrics(range);
                void loadRouting();
                void loadPorts();
                void loadListeners();
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('action.refresh')}
            </Button>
            {canControlProcess && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={runtimeBusy === 'restart'}
                  disabled={runtimeBusy !== null || isTransitioning || isBinaryMissing}
                  onClick={() => setConfirmAction('restart')}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  {t('action.restart')}
                </Button>
                {!isRunning ? (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={runtimeBusy === 'start'}
                    disabled={runtimeBusy !== null || isTransitioning || isBinaryMissing}
                    onClick={() => void runRuntimeAction('start')}
                  >
                    <Play className="h-3 w-3 fill-current" />
                    {t('action.start')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="danger"
                    loading={runtimeBusy === 'stop'}
                    disabled={runtimeBusy !== null || isTransitioning}
                    onClick={() => setConfirmAction('stop')}
                  >
                    <Square className="h-3 w-3 fill-current" />
                    {t('action.stop')}
                  </Button>
                )}
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              loading={runtimeBusy === 'reload'}
              disabled={runtimeBusy !== null || !canReload}
              onClick={() => void runRuntimeAction('reload')}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('action.reload')}
            </Button>
          </>
        }
      />

      {/* Contextual Alerts */}
      {isBinaryMissing && (
        <InlineAlert
          variant="warn"
          title={t('overview.binaryMissingTitle')}
          action={
            <Button
              size="sm"
              variant="primary"
              onClick={() => navigate('/settings?tab=manager')}
            >
              <Settings className="h-3.5 w-3.5" />
              {t('overview.goToInstall')}
            </Button>
          }
        >
          {t('overview.binaryMissingDesc')}
        </InlineAlert>
      )}

      {status && !isBinaryMissing && runtimeState === 'stopped' && (
        <InlineAlert
          variant={isExternal ? 'warn' : 'info'}
          title={t('overview.stoppedTitle')}
          action={
            canControlProcess ? (
              <Button
                size="sm"
                variant="primary"
                loading={runtimeBusy === 'start'}
                disabled={runtimeBusy !== null}
                onClick={() => void runRuntimeAction('start')}
              >
                <Play className="h-3 w-3 fill-current" />
                {t('action.start')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate('/settings?tab=manager')}
              >
                <Settings className="h-3.5 w-3.5" />
                {t('overview.goToInstall')}
              </Button>
            )
          }
        >
          {isExternal
            ? t('overview.stoppedDescExternal', { bind: status.gateApi.bind || '—' })
            : t('overview.stoppedDescManaged')}
        </InlineAlert>
      )}

      {isDegradedRunning && (
        <InlineAlert variant="warn" compact>
          {t('overview.apiNotConnectedWarn')}
        </InlineAlert>
      )}

      {/* Compact Key-Value Summary Strip (No Hero Card, No KPI Icon Boxes) */}
      <KeyValueGrid
        columns={4}
        items={[
          {
            label: t('overview.runtimeState'),
            value: (
              <span className="inline-flex flex-wrap items-center gap-2">
                <StatusDot tone={runtimeTone} pulse={isTransitioning} label={runtimeLabel} />
                <StatusDot size="sm" tone={apiTone} label={apiLabel} />
              </span>
            ),
            hint: (
              <MonoText muted size="xs">
                {isRunning && status && status.uptimeSeconds !== null
                  ? formatUptime(status.uptimeSeconds, locale)
                  : '—'}
                {' · '}
                {status?.pid !== null && status?.pid !== undefined
                  ? `PID ${status.pid}`
                  : isExternal
                    ? t('runtime.external')
                    : 'PID —'}
              </MonoText>
            ),
          },
          {
            label: isLite ? t('overview.kpi.sessions') : t('overview.kpi.players'),
            value:
              primaryPlayerCount !== null && primaryPlayerCount !== undefined ? (
                <span>
                  {primaryPlayerCount}
                  {!isLite && (
                    <span className="font-normal text-[var(--text-muted)]">
                      {' '}
                      / {summary ? summary.maxPlayers : '—'}
                    </span>
                  )}
                </span>
              ) : (
                '—'
              ),
            mono: true,
            hint: summary
              ? t('overview.kpi.peak24h', {
                  peak: summary.peakPlayers24h,
                  max: summary.maxPlayers,
                })
              : '—',
          },
          {
            label: isZh ? '转发规则' : 'Forwarding Rules',
            value: (
              <span className="inline-flex items-center gap-2">
                <MonoText size="md">
                  {listeners.filter((l) => l.runtimeStatus === 'active').length} / {listeners.length}
                </MonoText>
                <StatusDot
                  size="sm"
                  tone={
                    listeners.some((l) => l.runtimeStatus === 'error')
                      ? 'danger'
                      : listeners.some((l) => l.runtimeStatus === 'active')
                        ? 'ok'
                        : 'neutral'
                  }
                  label={
                    listeners.length === 0
                      ? isZh
                        ? '未配置'
                        : 'None'
                      : listeners.some((l) => l.runtimeStatus === 'error')
                        ? isZh
                          ? '存在异常'
                          : 'Error'
                        : isZh
                          ? '运行正常'
                          : 'Active'
                  }
                />
              </span>
            ),
            hint: (
              <Link
                to="/listeners"
                className="text-[11px] text-[var(--accent-fg)] hover:underline"
              >
                {isZh ? '管理转发规则 →' : 'Manage forwarding →'}
              </Link>
            ),
          },
          {
            label: t('overview.kpi.resources'),
            value:
              summary?.cpuPercent !== null && summary?.cpuPercent !== undefined
                ? `${summary.cpuPercent.toFixed(1)}% CPU`
                : '—',
            mono: true,
            hint:
              summary?.memoryMB !== null && summary?.memoryMB !== undefined
                ? `${t('overview.kpi.memoryOnly', { mem: summary.memoryMB.toFixed(1) })}${
                    hasThroughputSummary &&
                    summary.ingressBytesPerSec !== null &&
                    summary.egressBytesPerSec !== null
                      ? ` · ${formatBandwidth(summary.ingressBytesPerSec + summary.egressBytesPerSec)}`
                      : ''
                  }`
                : isExternal
                  ? t('overview.kpi.resourcesExternal')
                  : t('overview.kpi.resourcesStopped'),
          },
        ]}
      />

      {/* Primary Forwarding Rules Panel (front-and-center for everyday users) */}
      <Panel padding="none">
        <PanelHeader
          title={isZh ? '转发规则' : 'Forwarding Rules'}
          meta={
            <MonoText muted size="xs">
              {isZh ? `共 ${listeners.length} 条` : `${listeners.length} total`}
            </MonoText>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" onClick={() => setQuickWizardOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                {isZh ? '创建转发' : 'Create Forward'}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => navigate('/listeners')}>
                {isZh ? '全部规则' : 'Manage All'}
              </Button>
            </div>
          }
        />
        {listeners.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 px-4 py-8 text-center">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {isZh ? '尚未创建任何服务器转发规则' : 'No forwarding rules configured yet'}
            </div>
            <div className="max-w-md text-[12px] text-[var(--text-secondary)]">
              {isZh
                ? '只需填写源服务器地址、源端口和对外转发端口，即可快速代理 Minecraft 服务器。'
                : 'Enter a source server host, source port, and forward port to start proxying immediately.'}
            </div>
            <Button size="sm" variant="primary" onClick={() => setQuickWizardOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              {isZh ? '立即创建转发' : 'Create First Forward'}
            </Button>
          </div>
        ) : (
          <DataTable>
            <thead>
              <tr>
                <Th>{isZh ? '状态' : 'Status'}</Th>
                <Th>{isZh ? '名称' : 'Name'}</Th>
                <Th>{isZh ? '玩家连接端口' : 'Listen'}</Th>
                <Th>{isZh ? '源服务器' : 'Target'}</Th>
                <Th>{isZh ? '源站延迟' : 'Latency'}</Th>
                <Th align="right">{isZh ? '操作' : 'Action'}</Th>
              </tr>
            </thead>
            <tbody>
              {listeners.map((line) => {
                const isWildcard = line.listenHost === '0.0.0.0' || line.listenHost === '::';
                const domain = line.hosts.find((h) => h && h !== '*');
                const connectText = domain
                  ? line.listenPort === 25565
                    ? domain
                    : `${domain}:${line.listenPort}`
                  : isWildcard
                    ? `:${line.listenPort}`
                    : `${line.listenHost}:${line.listenPort}`;
                const stTone: StatusTone =
                  !line.enabled || line.runtimeStatus === 'disabled'
                    ? 'neutral'
                    : line.runtimeStatus === 'active'
                      ? 'ok'
                      : line.runtimeStatus === 'error'
                        ? 'danger'
                        : 'warn';
                const stLabel =
                  !line.enabled || line.runtimeStatus === 'disabled'
                    ? isZh
                      ? '已停用'
                      : 'Disabled'
                    : line.runtimeStatus === 'active'
                      ? isZh
                        ? '运行中'
                        : 'Running'
                      : line.runtimeStatus === 'error'
                        ? isZh
                          ? '配置异常'
                          : 'Error'
                        : isZh
                          ? '已保存（未启动）'
                          : 'Saved (Stopped)';

                return (
                  <tr key={line.id}>
                    <Td>
                      <StatusDot size="sm" tone={stTone} label={stLabel} />
                    </Td>
                    <Td>
                      <span className="font-medium text-[var(--text-primary)]">{line.name}</span>
                      {line.hypixelOptimization && (
                        <Badge variant="info" className="ml-1.5">
                          Hypixel
                        </Badge>
                      )}
                    </Td>
                    <Td>
                      <span className="inline-flex items-center gap-1.5">
                        <MonoText size="xs">{connectText}</MonoText>
                        <button
                          type="button"
                          title={isZh ? '复制连接地址' : 'Copy'}
                          onClick={async () => {
                            const ok = await copyToClipboard(connectText);
                            if (ok) toast.success(t('action.copied'), connectText);
                          }}
                          className="inline-flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                      </span>
                    </Td>
                    <Td>
                      <MonoText size="xs" muted>
                        {line.targetHost}:{line.targetPort}
                      </MonoText>
                    </Td>
                    <Td>
                      <PingBars
                        latencyMs={line.targetHealth?.latencyMs ?? null}
                        status={line.targetHealth?.status ?? 'unknown'}
                      />
                    </Td>
                    <Td align="right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void openLineDiagnostics(line)}
                        >
                          {isZh ? '网络诊断' : 'Diagnose'}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={togglingLineId === line.id}
                          onClick={async () => {
                            setTogglingLineId(line.id);
                            try {
                              if (line.enabled) {
                                await listenersApi.disableListener(line.id);
                              } else {
                                await listenersApi.enableListener(line.id);
                              }
                              await loadListeners();
                            } catch (err) {
                              toast.error(
                                t('toast.error'),
                                err instanceof ApiClientError ? err.message : String(err),
                              );
                            } finally {
                              setTogglingLineId(null);
                            }
                          }}
                        >
                          {line.enabled ? (isZh ? '停用' : 'Disable') : isZh ? '启用' : 'Enable'}
                        </Button>
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        )}
      </Panel>

      {/* 2 Flat Telemetry Charts */}
      <div className="space-y-3">
        <SectionHeader
          title={t('overview.charts.playersTitle')}
          actions={
            <div className="inline-flex rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-0.5">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={cn(
                    'rounded-[3px] px-2 py-0.5 font-mono text-[11px] font-medium transition-colors',
                    range === r
                      ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {r}
                </button>
              ))}
            </div>
          }
        />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Chart 1: Players & Connections */}
          <Panel padding="none">
            <PanelHeader
              title={t('overview.charts.playersTitle')}
              actions={
                <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[var(--chart-series-1)]" />
                    {t('overview.charts.playersSeries')}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[var(--chart-series-2)]" />
                    {t('overview.charts.connectionsSeries')}
                  </span>
                </div>
              }
            />
            <div className="h-52 px-3 py-3">
              {metricsLoading && chartData.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                  {t('action.loading')}
                </div>
              ) : !hasPlayerSeriesData ? (
                <div className="flex h-full items-center justify-center">
                  <EmptyState
                    compact
                    icon={<Users className="h-4 w-4" />}
                    title={t('overview.charts.emptyStopped')}
                  />
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 4, right: 12, left: -16, bottom: 0 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="var(--chart-grid)"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="time"
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={28}
                    />
                    <YAxis
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      allowDecimals={false}
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelFormatter={(_, payload) =>
                        payload?.[0]?.payload?.fullTime || ''
                      }
                    />
                    <Area
                      type="monotone"
                      dataKey="activeConnections"
                      name={t('overview.charts.connectionsSeries')}
                      stroke="var(--chart-series-2)"
                      strokeWidth={1.5}
                      fill="var(--chart-series-2)"
                      fillOpacity={0.08}
                      dot={false}
                      activeDot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="onlinePlayers"
                      name={t('overview.charts.playersSeries')}
                      stroke="var(--chart-series-1)"
                      strokeWidth={1.5}
                      fill="var(--chart-series-1)"
                      fillOpacity={0.1}
                      dot={false}
                      activeDot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </Panel>

          {/* Chart 2: Network Throughput OR Real OS Process Resources */}
          <Panel padding="none">
            <PanelHeader
              title={
                showThroughputChart
                  ? t('overview.charts.throughputTitle')
                  : t('overview.charts.resourcesTitle')
              }
              actions={
                showThroughputChart ? (
                  <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[var(--chart-series-1)]" />
                      {t('overview.charts.ingressSeries')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[var(--chart-series-3)]" />
                      {t('overview.charts.egressSeries')}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[var(--chart-series-1)]" />
                      {t('overview.charts.cpuSeries')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[var(--chart-series-2)]" />
                      {t('overview.charts.memorySeries')}
                    </span>
                  </div>
                )
              }
            />
            <div className="h-52 px-3 py-3">
              {metricsLoading && chartData.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                  {t('action.loading')}
                </div>
              ) : showThroughputChart ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 4, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="var(--chart-grid)"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="time"
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={28}
                    />
                    <YAxis
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelFormatter={(_, payload) =>
                        payload?.[0]?.payload?.fullTime || ''
                      }
                      formatter={(val: number) => `${val} KB/s`}
                    />
                    <Area
                      type="monotone"
                      dataKey="egressKB"
                      name={t('overview.charts.egressSeries')}
                      stroke="var(--chart-series-3)"
                      strokeWidth={1.5}
                      fill="var(--chart-series-3)"
                      fillOpacity={0.08}
                      dot={false}
                      activeDot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="ingressKB"
                      name={t('overview.charts.ingressSeries')}
                      stroke="var(--chart-series-1)"
                      strokeWidth={1.5}
                      fill="var(--chart-series-1)"
                      fillOpacity={0.1}
                      dot={false}
                      activeDot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : !hasResourceSeriesData ? (
                <div className="flex h-full items-center justify-center">
                  <EmptyState
                    compact
                    icon={<Cpu className="h-4 w-4" />}
                    title={
                      isExternal
                        ? t('overview.charts.resourcesExternalEmpty')
                        : t('overview.charts.emptyStopped')
                    }
                  />
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="var(--chart-grid)"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="time"
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={28}
                    />
                    <YAxis
                      yAxisId="cpu"
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      unit="%"
                    />
                    <YAxis
                      yAxisId="mem"
                      orientation="right"
                      tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      unit=" MB"
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelFormatter={(_, payload) =>
                        payload?.[0]?.payload?.fullTime || ''
                      }
                      formatter={(val: number, name: string) =>
                        name === t('overview.charts.cpuSeries') ? `${val}%` : `${val} MB`
                      }
                    />
                    <Area
                      yAxisId="mem"
                      type="monotone"
                      dataKey="memoryMB"
                      name={t('overview.charts.memorySeries')}
                      stroke="var(--chart-series-2)"
                      strokeWidth={1.5}
                      fill="var(--chart-series-2)"
                      fillOpacity={0.08}
                      dot={false}
                      activeDot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    <Area
                      yAxisId="cpu"
                      type="monotone"
                      dataKey="cpuPercent"
                      name={t('overview.charts.cpuSeries')}
                      stroke="var(--chart-series-1)"
                      strokeWidth={1.5}
                      fill="var(--chart-series-1)"
                      fillOpacity={0.1}
                      dot={false}
                      activeDot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </Panel>
        </div>
      </div>

      {/* Compact Ports Section (4 distinct port roles from /api/v1/ports) */}
      <Panel padding="none">
        <PanelHeader
          title={t('overview.ports.title')}
          actions={
            <Link
              to="/listeners"
              className="text-[12px] font-medium text-[var(--accent-fg)] hover:underline"
            >
              {t('overview.listeners.manage')}
            </Link>
          }
        />
        <DataTable>
          <thead>
            <tr>
              <Th>{t('listeners.colPortRole')}</Th>
              <Th>{t('listeners.colPortAddress')}</Th>
              <Th>{t('listeners.colPortExposure')}</Th>
              <Th align="right">{t('setup.envTableStatus')}</Th>
            </tr>
          </thead>
          <tbody>
            {displayPorts.map((item) => {
              const ownerText = formatPortOwner(item.owner);
              return (
                <tr key={item.key}>
                  <Td nowrap>
                    <span className="font-medium text-[var(--text-primary)]">
                      {portRoleLabel(item.role, item.owner)}
                    </span>
                    {ownerText && (
                      <span className="ml-2 text-[12px] text-[var(--text-muted)]">
                        {ownerText}
                      </span>
                    )}
                  </Td>
                  <Td mono>{item.bind}</Td>
                  <Td nowrap>
                    {item.publicExposed === null ? (
                      <span className="text-[var(--text-muted)]">—</span>
                    ) : item.publicExposed ? (
                      <span
                        className={cn(
                          'text-[12px]',
                          item.role === 'gate_api'
                            ? 'font-medium text-[var(--status-warn)]'
                            : 'text-[var(--text-secondary)]',
                        )}
                      >
                        {t('listeners.exposurePublic')}
                      </span>
                    ) : (
                      <span className="text-[12px] text-[var(--text-secondary)]">
                        {t('listeners.exposureLoopback')}
                      </span>
                    )}
                  </Td>
                  <Td align="right" nowrap>
                    {item.inUse === null ? (
                      <span className="text-[var(--text-muted)]">—</span>
                    ) : (
                      <StatusDot
                        size="sm"
                        tone={item.inUse ? 'ok' : 'neutral'}
                        label={
                          item.inUse
                            ? t('listeners.portStatusActive')
                            : t('listeners.portStatusIdle')
                        }
                      />
                    )}
                  </Td>
                </tr>
              );
            })}
            {displayPorts.length === 0 && (
              <tr>
                <Td colSpan={4} muted align="center">
                  —
                </Td>
              </tr>
            )}
          </tbody>
        </DataTable>
      </Panel>

      {/* Bottom Split: Backend Table & Recent Events List */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Backend Server / Lite Route Table */}
        <Panel padding="none" className="xl:col-span-7">
          <PanelHeader
            title={isLite ? t('overview.backends.liteTitle') : t('overview.backends.title')}
            actions={
              <Link
                to="/routing"
                className="text-[12px] font-medium text-[var(--accent-fg)] hover:underline"
              >
                {t('overview.backends.manage')}
              </Link>
            }
          />
          {!isLite ? (
            routing && routing.servers.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t('routing.colStatus')}</Th>
                    <Th>{t('routing.colName')}</Th>
                    <Th>{t('routing.colAddress')}</Th>
                    <Th>{t('routing.colHealth')}</Th>
                    <Th align="right">{t('routing.colPlayers')}</Th>
                    <Th align="right">{t('routing.colActions')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {routing.servers.map((srv) => {
                    const st = srv.health.status;
                    return (
                      <tr key={srv.name}>
                        <Td nowrap>
                          <StatusDot size="sm" tone={healthTone(st)} label={healthLabel(st)} />
                        </Td>
                        <Td nowrap>
                          <span className="font-medium text-[var(--text-primary)]">
                            {srv.name}
                          </span>
                          {srv.tryIndex >= 0 && (
                            <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                              {t('overview.backends.fallbackPos', { pos: srv.tryIndex + 1 })}
                            </span>
                          )}
                        </Td>
                        <Td mono nowrap muted>
                          {srv.address}
                        </Td>
                        <Td nowrap>
                          <PingBars
                            latencyMs={
                              st === 'online' || st === 'degraded' ? srv.health.latencyMs : null
                            }
                          />
                        </Td>
                        <Td mono align="right" nowrap>
                          {typeof srv.health.onlinePlayers === 'number'
                            ? `${srv.health.onlinePlayers}/${srv.health.maxPlayers ?? '—'}`
                            : '—'}
                        </Td>
                        <Td align="right" nowrap>
                          <Button
                            size="xs"
                            variant="ghost"
                            loading={pingingKey === srv.name}
                            onClick={() => void handleQuickPing(srv.address, srv.name)}
                            title={t('action.ping')}
                          >
                            <Radio className="h-3 w-3" />
                            {t('action.ping')}
                          </Button>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState
                compact
                icon={<Server className="h-4 w-4" />}
                title={t('overview.backends.empty')}
              />
            )
          ) : routing && routing.lite.routes.length > 0 ? (
            <DataTable>
              <thead>
                <tr>
                  <Th>{t('listeners.field.domains')}</Th>
                  <Th>{t('listeners.field.targetEndpoint')}</Th>
                  <Th align="right">{t('routing.colActions')}</Th>
                </tr>
              </thead>
              <tbody>
                {routing.lite.routes.map((route, idx) => (
                  <tr key={idx}>
                    <Td mono>
                      {route.host.join(', ')}
                    </Td>
                    <Td>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {route.backend.map((addr) => {
                          const bh = route.backendHealth?.find((x) => x.address === addr);
                          const st = bh?.status ?? 'unknown';
                          return (
                            <span
                              key={addr}
                              className="inline-flex items-center gap-1.5"
                            >
                              <StatusDot size="sm" tone={healthTone(st)} />
                              <MonoText size="xs">{addr}</MonoText>
                              {bh &&
                              (bh.status === 'online' || bh.status === 'degraded') &&
                              bh.latencyMs !== null ? (
                                <MonoText muted size="xs">
                                  {Math.round(bh.latencyMs)}ms
                                </MonoText>
                              ) : (
                                <MonoText muted size="xs">
                                  —
                                </MonoText>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </Td>
                    <Td align="right" nowrap>
                      {route.backend[0] && (
                        <Button
                          size="xs"
                          variant="ghost"
                          loading={pingingKey === `lite_${idx}_${route.backend[0]}`}
                          onClick={() =>
                            void handleQuickPing(
                              route.backend[0],
                              `lite_${idx}_${route.backend[0]}`,
                            )
                          }
                        >
                          <Radio className="h-3 w-3" />
                          {t('action.ping')}
                        </Button>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          ) : (
            <EmptyState
              compact
              icon={<Server className="h-4 w-4" />}
              title={t('routing.noLiteRoutes')}
            />
          )}
        </Panel>

        {/* Recent Events List (flat 1px dividers) */}
        <Panel padding="none" className="xl:col-span-5">
          <PanelHeader
            title={t('overview.events.title')}
            actions={
              <Link
                to="/console"
                className="text-[12px] font-medium text-[var(--accent-fg)] hover:underline"
              >
                {t('overview.events.openConsole')}
              </Link>
            }
          />
          <div className="divide-y divide-[var(--border-muted)]">
            {status?.recentEvents && status.recentEvents.length > 0 ? (
              status.recentEvents.slice(0, 8).map((ev) => {
                const tone: StatusTone =
                  ev.severity === 'error'
                    ? 'danger'
                    : ev.severity === 'warn'
                      ? 'warn'
                      : 'accent';

                return (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-3 px-3.5 py-2 text-[12px] transition-colors hover:bg-[var(--state-hover-bg)]"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <StatusDot size="sm" tone={tone} className="mt-1 shrink-0" />
                      <div className="min-w-0">
                        <p className="m-0 break-words leading-5 text-[var(--text-primary)]">
                          {ev.message}
                        </p>
                        <MonoText muted size="xs">
                          {ev.type}
                        </MonoText>
                      </div>
                    </div>
                    <MonoText muted size="xs" className="shrink-0 pt-0.5">
                      {formatTimeShort(ev.timestamp)}
                    </MonoText>
                  </div>
                );
              })
            ) : (
              <EmptyState
                compact
                icon={<Activity className="h-4 w-4" />}
                title={t('overview.events.empty')}
              />
            )}
          </div>
        </Panel>
      </div>

      <ConfirmModal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        onConfirm={async () => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action) await runRuntimeAction(action);
        }}
        danger={confirmAction === 'stop'}
        loading={runtimeBusy !== null}
        title={
          confirmAction === 'stop' ? t('confirm.stopTitle') : t('confirm.restartTitle')
        }
        description={
          confirmAction === 'stop'
            ? (summary?.onlinePlayers ?? 0) > 0
              ? t('confirm.stopDesc', { count: summary?.onlinePlayers ?? 0 })
              : t('confirm.stopDescZero')
            : (summary?.onlinePlayers ?? 0) > 0
              ? t('confirm.restartDesc', { count: summary?.onlinePlayers ?? 0 })
              : t('confirm.restartDescZero')
        }
        confirmLabel={confirmAction === 'stop' ? t('action.stop') : t('action.restart')}
        cancelLabel={t('action.cancel')}
      />

      <QuickForwardWizard
        open={quickWizardOpen}
        onClose={() => setQuickWizardOpen(false)}
        onCreated={() => {
          void refreshStatus();
          void loadRouting();
          void loadPorts();
          void loadListeners();
        }}
      />

      <NetworkDiagnosticsModal
        open={diagLine !== null}
        onClose={() => setDiagLine(null)}
        title={
          diagLine
            ? isZh
              ? `网络诊断 — ${diagLine.name}`
              : `Network Diagnostics — ${diagLine.name}`
            : undefined
        }
        report={diagReport}
        loading={diagLoading}
        error={diagError}
        clientRttMs={diagClientRttMs}
        onRerun={() => {
          if (diagLine) void openLineDiagnostics(diagLine);
        }}
      />
    </div>
  );
};
