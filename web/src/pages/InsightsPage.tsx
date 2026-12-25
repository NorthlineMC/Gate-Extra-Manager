import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  Gauge,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Stethoscope,
} from 'lucide-react';
import {
  INSIGHTS_RANGES,
  type ActiveConnectionInsight,
  type DrainStateResponse,
  type ExtraBackendsHealthResponse,
  type InsightsConnectionsResponse,
  type InsightsHistoryPoint,
  type InsightsHistoryResponse,
  type InsightsOverviewResponse,
  type InsightsRange,
  type NetworkDiagnosticReport,
  type NodeSummary,
  type RouteBenchmarkResponse,
  type TcpSegmentMetrics,
} from '@gate-manager/shared';
import { ApiClientError } from '../lib/api';
import { insightsApi } from '../lib/insights-api';
import { formatBandwidth, formatBytes, formatDateTime, formatTimeShort, formatUptime } from '../lib/cn';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { NetworkDiagnosticsPanel } from '../components/NetworkDiagnosticsPanel';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  FormRow,
  InlineAlert,
  Input,
  KeyValueGrid,
  Modal,
  MonoText,
  PageHeader,
  Panel,
  PanelHeader,
  Select,
  Skeleton,
  StatusDot,
  Switch,
  Td,
  Th,
  UnderlineTabs,
  cn,
  type StatusTone,
} from '../components/ui/Primitives';

type InsightsTab = 'overview' | 'connections' | 'doctor';

function formatMs(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val < 10 ? val.toFixed(1) : Math.round(val)} ms`;
}

function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)}%`;
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function healthTone(status: string): StatusTone {
  if (status === 'online') return 'ok';
  if (status === 'degraded') return 'warn';
  if (status === 'offline') return 'danger';
  return 'neutral';
}

interface SvgSeries {
  label: string;
  color: string;
  values: Array<number | null>;
}

const FlatTrendChart: React.FC<{
  title: string;
  points: InsightsHistoryPoint[];
  series: SvgSeries[];
  formatY: (val: number) => string;
  emptyText: string;
}> = ({ title, points, series, formatY, emptyText }) => {
  const width = 560;
  const height = 164;
  const padLeft = 56;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 24;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const allVals = series.flatMap((s) =>
    s.values.filter((v): v is number => v !== null && Number.isFinite(v)),
  );
  const maxVal = allVals.length > 0 ? Math.max(...allVals, 1) : 1;

  const yTicks = [0, 0.5, 1];
  const xLabelIndices =
    points.length >= 3
      ? [0, Math.floor((points.length - 1) / 2), points.length - 1]
      : points.length === 2
        ? [0, 1]
        : [];

  return (
    <Panel padding="none">
      <PanelHeader
        title={title}
        actions={
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
            {series.map((s) => (
              <span key={s.label} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-2 rounded-[2px]"
                  style={{ backgroundColor: s.color }}
                />
                <span>{s.label}</span>
              </span>
            ))}
          </div>
        }
      />
      {points.length < 2 || allVals.length === 0 ? (
        <div className="flex h-[164px] items-center justify-center px-4 text-[12px] text-[var(--text-muted)]">
          {emptyText}
        </div>
      ) : (
        <div className="p-2">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="block h-[164px] w-full"
            role="img"
            aria-label={title}
          >
            {/* Grid lines & Y-axis labels */}
            {yTicks.map((ratio) => {
              const y = padTop + plotH * (1 - ratio);
              const val = maxVal * ratio;
              return (
                <g key={ratio}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="var(--chart-grid)"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="var(--chart-axis)"
                    fontSize="10"
                    fontFamily="var(--font-mono)"
                  >
                    {formatY(val)}
                  </text>
                </g>
              );
            })}

            {/* X-axis time labels */}
            {xLabelIndices.map((idx) => {
              const x = padLeft + (plotW * idx) / Math.max(points.length - 1, 1);
              return (
                <text
                  key={idx}
                  x={x}
                  y={height - 6}
                  textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
                  fill="var(--chart-axis)"
                  fontSize="10"
                  fontFamily="var(--font-mono)"
                >
                  {formatTimeShort(points[idx]?.timestamp)}
                </text>
              );
            })}

            {/* Series lines */}
            {series.map((s) => {
              const segments: string[] = [];
              let current: string[] = [];
              s.values.forEach((v, idx) => {
                if (v === null || !Number.isFinite(v)) {
                  if (current.length > 0) {
                    segments.push(current.join(' '));
                    current = [];
                  }
                  return;
                }
                const x = padLeft + (plotW * idx) / Math.max(points.length - 1, 1);
                const y = padTop + plotH * (1 - Math.min(Math.max(v, 0), maxVal) / maxVal);
                current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
              });
              if (current.length > 0) segments.push(current.join(' '));

              return (
                <g key={s.label}>
                  {segments.map((pts, i) => (
                    <polyline
                      key={i}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="1.6"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      points={pts}
                    />
                  ))}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </Panel>
  );
};

const TcpMetricsCard: React.FC<{
  title: string;
  metrics: TcpSegmentMetrics;
  isZh: boolean;
}> = ({ title, metrics, isZh }) => (
  <Panel padding="none">
    <PanelHeader
      title={title}
      actions={
        <Badge variant={metrics.kernelSupported ? 'ok' : 'neutral'}>
          {metrics.kernelSupported
            ? 'TCP_INFO'
            : isZh
              ? '系统不支持'
              : 'OS Unsupported'}
        </Badge>
      }
    />
    <KeyValueGrid
      bordered={false}
      dense
      columns={2}
      items={[
        { label: 'RTT', value: formatMs(metrics.rttMs), mono: true },
        { label: isZh ? '抖动 (RTTVar)' : 'Jitter (RTTVar)', value: formatMs(metrics.rttVarMs), mono: true },
        {
          label: isZh ? '重传率' : 'Retransmit Rate',
          value: formatPct(metrics.retransmitRatePct),
          mono: true,
        },
        {
          label: isZh ? '重传次数 / 累计' : 'Retrans / Total',
          value:
            metrics.retransmits !== null || metrics.totalRetrans !== null
              ? `${metrics.retransmits ?? '—'} / ${metrics.totalRetrans ?? '—'}`
              : '—',
          mono: true,
        },
        {
          label: isZh ? '发送队列' : 'Send Queue',
          value:
            metrics.sendQueueBytes !== null && metrics.sendQueueBytes !== undefined
              ? formatBytes(metrics.sendQueueBytes)
              : '—',
          mono: true,
        },
        {
          label: isZh ? '接收队列' : 'Recv Queue',
          value:
            metrics.recvQueueBytes !== null && metrics.recvQueueBytes !== undefined
              ? formatBytes(metrics.recvQueueBytes)
              : '—',
          mono: true,
        },
        {
          label: isZh ? '拥塞窗口 (cwnd)' : 'Congestion Window',
          value: metrics.sndCwnd !== null && metrics.sndCwnd !== undefined ? String(metrics.sndCwnd) : '—',
          mono: true,
        },
      ]}
    />
  </Panel>
);

export const InsightsPage: React.FC = () => {
  const { locale, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab = (searchParams.get('tab') as InsightsTab | null) || 'overview';
  const [activeTab, setActiveTab] = useState<InsightsTab>(
    initialTab === 'connections' || initialTab === 'doctor' ? initialTab : 'overview',
  );
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>(searchParams.get('nodeId') || '');
  const [range, setRange] = useState<InsightsRange>('1h');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [overview, setOverview] = useState<InsightsOverviewResponse | null>(null);
  const [history, setHistory] = useState<InsightsHistoryResponse | null>(null);
  const [connections, setConnections] = useState<InsightsConnectionsResponse | null>(null);
  const [backendsHealth, setBackendsHealth] = useState<ExtraBackendsHealthResponse | null>(null);
  const [draining, setDraining] = useState<DrainStateResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Draining controls
  const [drainTimeout, setDrainTimeout] = useState('30');
  const [drainReason, setDrainReason] = useState('');
  const [updatingDrain, setUpdatingDrain] = useState(false);

  // Connections filter & detail modal
  const [connSearch, setConnSearch] = useState('');
  const [inspectConn, setInspectConn] = useState<ActiveConnectionInsight | null>(null);

  // Network Doctor state
  const [docTarget, setDocTarget] = useState('');
  const [docListen, setDocListen] = useState('');
  const [docVirtualHost, setDocVirtualHost] = useState('');
  const [docSamples, setDocSamples] = useState('4');
  const [docHypixel, setDocHypixel] = useState(false);
  const [docReport, setDocReport] = useState<NetworkDiagnosticReport | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [docClientRttMs, setDocClientRttMs] = useState<number | null>(null);

  // Route Benchmark state
  const [benchTarget, setBenchTarget] = useState('');
  const [benchOutbounds, setBenchOutbounds] = useState('');
  const [benchSamples, setBenchSamples] = useState('4');
  const [benchVirtualHost, setBenchVirtualHost] = useState('');
  const [benchResolveSrv, setBenchResolveSrv] = useState(false);
  const [benchResult, setBenchResult] = useState<RouteBenchmarkResponse | null>(null);
  const [benchLoading, setBenchLoading] = useState(false);
  const [benchError, setBenchError] = useState<string | null>(null);

  const nodeParam = selectedNodeId || undefined;

  const loadNodes = useCallback(async () => {
    try {
      const res = await insightsApi.listNodes();
      setNodes(res.nodes ?? []);
    } catch {
      // Optional multi-node list; fall back to local node
    }
  }, []);

  const loadTelemetry = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setRefreshing(true);
      try {
        const [ovRes, histRes, connRes, healthRes, drainRes] = await Promise.all([
          insightsApi.getOverview(nodeParam),
          insightsApi.getHistory(range, nodeParam),
          insightsApi.getConnections(nodeParam),
          insightsApi.getBackendsHealth(nodeParam).catch(() => null),
          insightsApi.getDraining(nodeParam).catch(() => null),
        ]);
        setOverview(ovRes);
        setHistory(histRes);
        setConnections(connRes);
        setBackendsHealth(healthRes);
        setDraining(drainRes);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof ApiClientError ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [nodeParam, range],
  );

  useEffect(() => {
    void loadNodes();
  }, [loadNodes]);

  useEffect(() => {
    void loadTelemetry(false);
  }, [loadTelemetry]);

  useEffect(() => {
    if (!autoRefresh || activeTab === 'doctor') return;
    const id = window.setInterval(() => {
      void loadTelemetry(false);
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoRefresh, activeTab, loadTelemetry]);

  const handleNodeChange = (nextNodeId: string) => {
    setSelectedNodeId(nextNodeId);
    const next = new URLSearchParams(searchParams);
    if (nextNodeId) next.set('nodeId', nextNodeId);
    else next.delete('nodeId');
    setSearchParams(next, { replace: true });
  };

  const handleTabChange = (nextTab: InsightsTab) => {
    setActiveTab(nextTab);
    const next = new URLSearchParams(searchParams);
    next.set('tab', nextTab);
    setSearchParams(next, { replace: true });
  };

  const handleToggleDrain = async (enable: boolean) => {
    setUpdatingDrain(true);
    try {
      const timeoutSeconds = Number(drainTimeout);
      const res = await insightsApi.setDraining(
        {
          draining: enable,
          timeoutSeconds:
            Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds : 30,
          reason: drainReason.trim() || undefined,
        },
        nodeParam,
      );
      setDraining(res);
      toast.success(
        enable
          ? isZh
            ? '已开启连接排空 (Draining)'
            : 'Connection draining enabled'
          : isZh
            ? '已关闭连接排空'
            : 'Connection draining disabled',
      );
      void loadTelemetry(false);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setUpdatingDrain(false);
    }
  };

  const handleRunDoctor = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!docTarget.trim()) return;
    setDocLoading(true);
    setDocError(null);
    try {
      const t0 = performance.now();
      await fetch('/api/v1/health').catch(() => undefined);
      setDocClientRttMs(Math.round(performance.now() - t0));
      const report = await insightsApi.runDiagnostics(
        {
          target: docTarget.trim(),
          listen: docListen.trim() || undefined,
          virtualHost: docVirtualHost.trim() || undefined,
          hypixelOptimization: docHypixel,
          samples: Math.min(10, Math.max(1, Number(docSamples) || 4)),
        },
        nodeParam,
      );
      setDocReport(report);
    } catch (err) {
      setDocError(err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setDocLoading(false);
    }
  };

  const handleRunBenchmark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!benchTarget.trim()) return;
    setBenchLoading(true);
    setBenchError(null);
    try {
      const outboundsList = benchOutbounds
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await insightsApi.runBenchmark(
        {
          target: benchTarget.trim(),
          outbounds: outboundsList.length > 0 ? outboundsList : undefined,
          samples: Math.min(10, Math.max(1, Number(benchSamples) || 4)),
          virtualHost: benchVirtualHost.trim() || undefined,
          resolveSRV: benchResolveSrv,
        },
        nodeParam,
      );
      setBenchResult(res);
    } catch (err) {
      setBenchError(err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setBenchLoading(false);
    }
  };

  const filteredConnections = useMemo(() => {
    const list = connections?.connections ?? [];
    const q = connSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.clientAddr.toLowerCase().includes(q) ||
        c.listenerId.toLowerCase().includes(q) ||
        c.listenAddr.toLowerCase().includes(q) ||
        c.backendAddr.toLowerCase().includes(q) ||
        c.outbound.toLowerCase().includes(q) ||
        c.virtualHost.toLowerCase().includes(q),
    );
  }, [connections, connSearch]);

  const disconnectReasonEntries = useMemo(() => {
    const raw = overview?.disconnectReasons ?? {};
    return Object.entries(raw).sort((a, b) => b[1] - a[1]);
  }, [overview?.disconnectReasons]);

  const historyPoints = history?.points ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('insights.title')}
        subtitle={t('insights.subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {nodes.length > 1 && (
              <Select
                inputSize="sm"
                value={selectedNodeId}
                onChange={(e) => handleNodeChange(e.target.value)}
                options={[
                  { value: '', label: isZh ? '本地节点 (默认)' : 'Local Node (Default)' },
                  ...nodes
                    .filter((n) => n.kind !== 'local')
                    .map((n) => ({
                      value: n.id,
                      label: `${n.name} (${n.status})`,
                    })),
                ]}
              />
            )}

            <div
              role="group"
              aria-label={t('insights.timeRange')}
              className="inline-flex h-7 items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-0.5 text-[11px] font-mono"
            >
              {INSIGHTS_RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={cn(
                    'h-full rounded-[3px] px-1.5 transition-colors',
                    range === r
                      ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {r}
                </button>
              ))}
            </div>

            <Switch
              checked={autoRefresh}
              onChange={setAutoRefresh}
              label={isZh ? '自动刷新' : 'Auto'}
            />

            <Button
              size="sm"
              variant="secondary"
              loading={refreshing}
              onClick={() => void loadTelemetry(true)}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              {t('action.refresh')}
            </Button>
          </div>
        }
      />

      {loadError && (
        <InlineAlert variant="danger" compact>
          {loadError}
        </InlineAlert>
      )}

      <UnderlineTabs
        activeId={activeTab}
        onChange={(id) => handleTabChange(id as InsightsTab)}
        tabs={[
          {
            id: 'overview',
            label: t('insights.tab.overview'),
            icon: <Activity className="h-3.5 w-3.5" />,
          },
          {
            id: 'connections',
            label: t('insights.tab.connections'),
            count: connections?.total ?? overview?.activeConnections ?? 0,
            icon: <Gauge className="h-3.5 w-3.5" />,
          },
          {
            id: 'doctor',
            label: t('insights.tab.doctor'),
            icon: <Stethoscope className="h-3.5 w-3.5" />,
          },
        ]}
      />

      {/* TAB 1: Overview & Trends */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          {loading && !overview ? (
            <div className="space-y-3">
              <Skeleton height={84} />
              <Skeleton height={180} />
            </div>
          ) : (
            <>
              <KeyValueGrid
                columns={4}
                items={[
                  {
                    label: isZh ? '实时入站 / 出站速率' : 'Live Ingress / Egress',
                    value: overview
                      ? `↓ ${formatBandwidth(overview.ingressBytesPerSec)} · ↑ ${formatBandwidth(overview.egressBytesPerSec)}`
                      : '—',
                    hint: overview
                      ? `${isZh ? '累计' : 'Total'}: ↓ ${formatBytes(overview.totalIngressBytes)} · ↑ ${formatBytes(overview.totalEgressBytes)}`
                      : undefined,
                    mono: true,
                  },
                  {
                    label: isZh ? '活跃连接 / 累计连接' : 'Active / Total Connections',
                    value: overview
                      ? `${overview.activeConnections} / ${overview.totalConnections}`
                      : '—',
                    hint: overview
                      ? `${isZh ? '运行时长' : 'Uptime'}: ${formatUptime(overview.uptimeSeconds, locale)}`
                      : undefined,
                    mono: true,
                  },
                  {
                    label: isZh ? '平均 RTT (客户端 / 后端)' : 'Avg RTT (Client / Backend)',
                    value: overview
                      ? `${formatMs(overview.avgClientRttMs)} / ${formatMs(overview.avgBackendRttMs)}`
                      : '—',
                    hint: overview
                      ? `${isZh ? '平均建连' : 'Dial'}: ${formatMs(overview.avgDialLatencyMs)} · ${isZh ? '抖动' : 'Jitter'}: ${formatMs(overview.avgJitterMs)}`
                      : undefined,
                    mono: true,
                  },
                  {
                    label: isZh ? 'TCP 重传率 / 安全拦截' : 'Retransmit Rate / Blocked',
                    value: overview
                      ? `${formatPct(overview.retransmitRatePct)} · ${overview.securityBlockedTotal}`
                      : '—',
                    hint: overview
                      ? `${isZh ? '异常事件' : 'Anomalies'}: ${overview.anomalyCount}${overview.draining ? (isZh ? ' · 排空中' : ' · Draining') : ''}`
                      : undefined,
                    mono: true,
                  },
                ]}
              />

              {/* Lightweight Flat SVG Trend Charts */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <FlatTrendChart
                  title={isZh ? '流量吞吐趋势' : 'Throughput Trend'}
                  points={historyPoints}
                  series={[
                    {
                      label: isZh ? '入站' : 'Ingress',
                      color: 'var(--chart-series-1)',
                      values: historyPoints.map((p) => p.ingressBytesPerSec),
                    },
                    {
                      label: isZh ? '出站' : 'Egress',
                      color: 'var(--chart-series-3)',
                      values: historyPoints.map((p) => p.egressBytesPerSec),
                    },
                  ]}
                  formatY={(v) => formatBandwidth(v)}
                  emptyText={
                    isZh ? '暂无足够的历史采样点' : 'Not enough history samples yet'
                  }
                />

                <FlatTrendChart
                  title={isZh ? '延迟与建连趋势 (ms)' : 'Latency Trend (ms)'}
                  points={historyPoints}
                  series={[
                    {
                      label: isZh ? '客户端 RTT' : 'Client RTT',
                      color: 'var(--chart-series-1)',
                      values: historyPoints.map((p) => p.avgClientRttMs),
                    },
                    {
                      label: isZh ? '后端 RTT' : 'Backend RTT',
                      color: 'var(--chart-series-warn)',
                      values: historyPoints.map((p) => p.avgBackendRttMs),
                    },
                    {
                      label: isZh ? '建连延迟' : 'Dial Latency',
                      color: 'var(--chart-series-3)',
                      values: historyPoints.map((p) => p.avgDialLatencyMs),
                    },
                  ]}
                  formatY={(v) => `${Math.round(v)}ms`}
                  emptyText={
                    isZh
                      ? '暂无延迟采样数据（或当前系统不支持内核 RTT）'
                      : 'No latency samples yet (or kernel RTT unsupported)'
                  }
                />
              </div>

              {/* Connection Draining Control */}
              <Panel padding="none">
                <PanelHeader
                  title={isZh ? '连接排空控制 (Connection Draining)' : 'Connection Draining'}
                  subtitle={
                    isZh
                      ? '开启后不再接受新连接，等待已有活跃连接优雅断开'
                      : 'Stop accepting new connections while allowing active ones to finish gracefully'
                  }
                  actions={
                    draining ? (
                      <StatusDot
                        tone={draining.draining ? 'warn' : 'ok'}
                        pulse={draining.draining}
                        label={
                          draining.draining
                            ? isZh
                              ? `排空中 · ${draining.activeConnections} 活跃连接`
                              : `Draining · ${draining.activeConnections} active`
                            : isZh
                              ? '正常接流'
                              : 'Accepting Traffic'
                        }
                      />
                    ) : (
                      <span className="text-[12px] text-[var(--text-muted)]">—</span>
                    )
                  }
                />
                <div className="flex flex-wrap items-end gap-3 p-3.5">
                  <FormRow
                    layout="top"
                    label={isZh ? '排空超时 (秒)' : 'Drain Timeout (s)'}
                    className="w-32"
                  >
                    <Input
                      mono
                      inputSize="sm"
                      type="number"
                      min={1}
                      max={3600}
                      value={drainTimeout}
                      onChange={(e) => setDrainTimeout(e.target.value)}
                    />
                  </FormRow>
                  <FormRow
                    layout="top"
                    label={isZh ? '维护说明（可选）' : 'Reason (Optional)'}
                    className="min-w-[200px] flex-1"
                  >
                    <Input
                      inputSize="sm"
                      value={drainReason}
                      onChange={(e) => setDrainReason(e.target.value)}
                      placeholder={isZh ? '例如：节点维护升级' : 'e.g. Scheduled node maintenance'}
                    />
                  </FormRow>
                  <div className="flex items-center gap-2">
                    {draining?.draining ? (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={updatingDrain}
                        onClick={() => void handleToggleDrain(false)}
                      >
                        {isZh ? '恢复接流' : 'Stop Draining'}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="danger"
                        loading={updatingDrain}
                        onClick={() => void handleToggleDrain(true)}
                      >
                        {isZh ? '开启排空' : 'Start Draining'}
                      </Button>
                    )}
                  </div>
                </div>
              </Panel>

              {/* Backend Health Table */}
              <Panel padding="none">
                <PanelHeader
                  title={isZh ? '后端健康状态' : 'Backend Health'}
                  subtitle={
                    backendsHealth
                      ? `${isZh ? '更新于' : 'Updated'} ${formatTimeShort(backendsHealth.timestamp)}`
                      : undefined
                  }
                />
                {backendsHealth && backendsHealth.backends.length > 0 ? (
                  <DataTable>
                    <thead>
                      <tr>
                        <Th>{isZh ? '监听规则' : 'Listener'}</Th>
                        <Th>{isZh ? '后端地址' : 'Backend'}</Th>
                        <Th>{isZh ? '角色' : 'Role'}</Th>
                        <Th align="right">{isZh ? '权重' : 'Weight'}</Th>
                        <Th>{isZh ? '探测模式' : 'Mode'}</Th>
                        <Th>{isZh ? '状态' : 'Status'}</Th>
                        <Th align="right">{isZh ? '延迟' : 'Latency'}</Th>
                        <Th align="right">{isZh ? '连续失败/成功' : 'Fail / Pass'}</Th>
                        <Th>{isZh ? '最近检查' : 'Last Check'}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {backendsHealth.backends.map((item, idx) => (
                        <tr key={`${item.listenerId}_${item.backend}_${idx}`}>
                          <Td mono nowrap>
                            {item.listenerId}
                          </Td>
                          <Td mono nowrap>
                            {item.backend}
                          </Td>
                          <Td nowrap>
                            <Badge variant={item.role === 'primary' ? 'accent' : 'neutral'}>
                              {item.role === 'primary'
                                ? isZh
                                  ? '主后端'
                                  : 'Primary'
                                : isZh
                                  ? '备用'
                                  : 'Backup'}
                            </Badge>
                          </Td>
                          <Td mono align="right" nowrap>
                            {item.weight}
                          </Td>
                          <Td mono muted nowrap>
                            {item.mode.toUpperCase()}
                          </Td>
                          <Td nowrap>
                            <StatusDot
                              size="sm"
                              tone={healthTone(item.status)}
                              label={item.status}
                            />
                            {item.lastError && (
                              <div
                                className="max-w-[180px] truncate text-[11px] text-[var(--status-danger)]"
                                title={item.lastError}
                              >
                                {item.lastError}
                              </div>
                            )}
                          </Td>
                          <Td mono align="right" nowrap>
                            {formatMs(item.latencyMs)}
                          </Td>
                          <Td mono muted align="right" nowrap>
                            {item.consecutiveFailures} / {item.consecutiveSuccesses}
                          </Td>
                          <Td mono muted nowrap>
                            {formatTimeShort(item.lastCheckedAt)}
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                ) : (
                  <EmptyState
                    title={isZh ? '暂无后端健康探测数据' : 'No backend health data'}
                    description={
                      isZh
                        ? '当 Gate Extra 启用主动健康检查后，此处将显示各后端实时状态。'
                        : 'Backend probe statuses will appear here when Gate Extra active health checks are enabled.'
                    }
                  />
                )}
              </Panel>
            </>
          )}
        </div>
      )}

      {/* TAB 2: Active Connections & Disconnect History */}
      {activeTab === 'connections' && (
        <div className="space-y-4">
          <Panel padding="none">
            <PanelHeader
              title={isZh ? '实时活跃连接' : 'Active Connections'}
              subtitle={
                connections
                  ? `${filteredConnections.length} / ${connections.total} · ${formatTimeShort(connections.timestamp)}`
                  : undefined
              }
              actions={
                <div className="relative w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <Input
                    inputSize="sm"
                    value={connSearch}
                    onChange={(e) => setConnSearch(e.target.value)}
                    placeholder={isZh ? '筛选客户端 / 后端 / 出口…' : 'Filter client, backend, outbound…'}
                    className="pl-7"
                  />
                </div>
              }
            />
            {filteredConnections.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th>{isZh ? '客户端' : 'Client'}</Th>
                    <Th>{isZh ? '监听规则' : 'Listener'}</Th>
                    <Th>{isZh ? '后端' : 'Backend'}</Th>
                    <Th>{isZh ? '出口' : 'Outbound'}</Th>
                    <Th align="right">{isZh ? 'RTT (客/后)' : 'RTT (C/B)'}</Th>
                    <Th align="right">{isZh ? '重传' : 'Retrans'}</Th>
                    <Th align="right">{isZh ? '队列 (发/收)' : 'Queue (S/R)'}</Th>
                    <Th align="right">{isZh ? '流量 (↓/↑)' : 'Traffic (↓/↑)'}</Th>
                    <Th align="right">{isZh ? '时长' : 'Duration'}</Th>
                  </tr>
                </thead>
                <tbody>
                  {filteredConnections.map((conn) => (
                    <tr
                      key={conn.id}
                      onClick={() => setInspectConn(conn)}
                      className="cursor-pointer"
                    >
                      <Td mono nowrap>
                        <div>{conn.clientAddr}</div>
                        {conn.virtualHost && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {conn.virtualHost}
                          </div>
                        )}
                      </Td>
                      <Td mono nowrap>
                        <div>{conn.listenerId}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {conn.listenAddr}
                        </div>
                      </Td>
                      <Td mono nowrap>
                        {conn.backendAddr}
                      </Td>
                      <Td nowrap>
                        <Badge variant="neutral" mono>
                          {conn.outbound || 'direct'}
                        </Badge>
                      </Td>
                      <Td mono align="right" nowrap>
                        {formatMs(conn.clientTcp.rttMs)} / {formatMs(conn.backendTcp.rttMs)}
                      </Td>
                      <Td mono align="right" nowrap>
                        {conn.clientTcp.totalRetrans !== null || conn.backendTcp.totalRetrans !== null
                          ? `${conn.clientTcp.totalRetrans ?? '—'} / ${conn.backendTcp.totalRetrans ?? '—'}`
                          : '—'}
                      </Td>
                      <Td mono muted align="right" nowrap>
                        {conn.backendTcp.sendQueueBytes !== null || conn.backendTcp.recvQueueBytes !== null
                          ? `${formatBytes(conn.backendTcp.sendQueueBytes ?? 0)} / ${formatBytes(conn.backendTcp.recvQueueBytes ?? 0)}`
                          : '—'}
                      </Td>
                      <Td mono align="right" nowrap>
                        ↓{formatBytes(conn.ingressBytes)} ↑{formatBytes(conn.egressBytes)}
                      </Td>
                      <Td mono muted align="right" nowrap>
                        {formatDurationMs(conn.durationMs)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState
                title={isZh ? '当前无活跃连接' : 'No active connections'}
                description={
                  isZh
                    ? '点击任意活跃连接行可查看客户端侧与后端侧的详细 TCP 指标。'
                    : 'Click any active connection row to inspect detailed client-side and backend-side TCP metrics.'
                }
              />
            )}
          </Panel>

          {/* Recent Disconnect Reasons */}
          <Panel padding="none">
            <PanelHeader
              title={isZh ? '近期断开原因统计' : 'Recent Disconnect Reasons'}
            />
            {disconnectReasonEntries.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th>{isZh ? '断开原因' : 'Reason'}</Th>
                    <Th align="right">{isZh ? '次数' : 'Count'}</Th>
                  </tr>
                </thead>
                <tbody>
                  {disconnectReasonEntries.map(([reason, count]) => (
                    <tr key={reason}>
                      <Td mono>{reason}</Td>
                      <Td mono align="right">
                        {count}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState
                title={isZh ? '暂无断开记录' : 'No disconnect records yet'}
              />
            )}
          </Panel>
        </div>
      )}

      {/* TAB 3: Network Doctor & Route Benchmark */}
      {activeTab === 'doctor' && (
        <div className="space-y-4">
          {/* Network Doctor */}
          <Panel padding="none">
            <PanelHeader
              title={isZh ? '网络医生 (Network Doctor)' : 'Network Doctor'}
              subtitle={
                isZh
                  ? '区分实测数据 (Facts) 与推断结论 (Conclusions)，分段定位 DNS / 代理 / 源站瓶颈'
                  : 'Separates measured facts from inferred conclusions with 3-node segmented path analysis'
              }
            />
            <form onSubmit={(e) => void handleRunDoctor(e)} className="space-y-3 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <FormRow
                  layout="top"
                  required
                  label={isZh ? '目标源服务器 (host:port)' : 'Target Server (host:port)'}
                  className="sm:col-span-4"
                >
                  <Input
                    mono
                    value={docTarget}
                    onChange={(e) => setDocTarget(e.target.value)}
                    placeholder="mc.hypixel.net:25565"
                    required
                  />
                </FormRow>
                <FormRow
                  layout="top"
                  label={isZh ? '本地监听地址（可选）' : 'Listen Address (Optional)'}
                  className="sm:col-span-3"
                >
                  <Input
                    mono
                    value={docListen}
                    onChange={(e) => setDocListen(e.target.value)}
                    placeholder="0.0.0.0:25565"
                  />
                </FormRow>
                <FormRow
                  layout="top"
                  label={isZh ? '虚拟主机名（可选）' : 'Virtual Host (Optional)'}
                  className="sm:col-span-3"
                >
                  <Input
                    mono
                    value={docVirtualHost}
                    onChange={(e) => setDocVirtualHost(e.target.value)}
                    placeholder="mc.hypixel.net"
                  />
                </FormRow>
                <FormRow
                  layout="top"
                  label={isZh ? '探测次数' : 'Samples'}
                  className="sm:col-span-2"
                >
                  <Input
                    mono
                    type="number"
                    min={1}
                    max={10}
                    value={docSamples}
                    onChange={(e) => setDocSamples(e.target.value)}
                  />
                </FormRow>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Switch
                  checked={docHypixel}
                  onChange={setDocHypixel}
                  label={isZh ? '启用 Hypixel 握手与 SRV 解析' : 'Enable Hypixel Handshake & SRV'}
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  loading={docLoading}
                  leftIcon={<Play className="h-3.5 w-3.5" />}
                >
                  {isZh ? '执行网络诊断' : 'Run Diagnostics'}
                </Button>
              </div>
            </form>

            {(docReport || docLoading || docError) && (
              <div className="border-t border-[var(--border-default)] p-4">
                <NetworkDiagnosticsPanel
                  report={docReport}
                  loading={docLoading}
                  error={docError}
                  clientRttMs={docClientRttMs}
                  onRerun={() => void handleRunDoctor()}
                />
              </div>
            )}
          </Panel>

          {/* Route Benchmark */}
          <Panel padding="none">
            <PanelHeader
              title={isZh ? '多出口路由测速 (Route Benchmark)' : 'Route Benchmark'}
              subtitle={
                isZh
                  ? '并行测试多个候选出口到目标服务器的真实连通性、延迟、抖动与综合评分'
                  : 'Benchmark candidate outbounds against a target for real reachability, latency, jitter, and score'
              }
            />
            <form onSubmit={(e) => void handleRunBenchmark(e)} className="space-y-3 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <FormRow
                  layout="top"
                  required
                  label={isZh ? '目标地址 (host:port)' : 'Target (host:port)'}
                  className="sm:col-span-4"
                >
                  <Input
                    mono
                    value={benchTarget}
                    onChange={(e) => setBenchTarget(e.target.value)}
                    placeholder="play.example.com:25565"
                    required
                  />
                </FormRow>
                <FormRow
                  layout="top"
                  label={isZh ? '候选出口（逗号分隔，留空测全部）' : 'Candidate Outbounds (comma-separated)'}
                  className="sm:col-span-4"
                >
                  <Input
                    mono
                    value={benchOutbounds}
                    onChange={(e) => setBenchOutbounds(e.target.value)}
                    placeholder="direct, hk-socks5, jp-http"
                  />
                </FormRow>
                <FormRow
                  layout="top"
                  label={isZh ? '虚拟主机名（可选）' : 'Virtual Host (Optional)'}
                  className="sm:col-span-2"
                >
                  <Input
                    mono
                    value={benchVirtualHost}
                    onChange={(e) => setBenchVirtualHost(e.target.value)}
                    placeholder="play.example.com"
                  />
                </FormRow>
                <FormRow
                  layout="top"
                  label={isZh ? '采样次数' : 'Samples'}
                  className="sm:col-span-2"
                >
                  <Input
                    mono
                    type="number"
                    min={1}
                    max={10}
                    value={benchSamples}
                    onChange={(e) => setBenchSamples(e.target.value)}
                  />
                </FormRow>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Switch
                  checked={benchResolveSrv}
                  onChange={setBenchResolveSrv}
                  label={isZh ? '解析 Minecraft SRV 记录' : 'Resolve Minecraft SRV'}
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  loading={benchLoading}
                  leftIcon={<Play className="h-3.5 w-3.5" />}
                >
                  {isZh ? '开始路由测速' : 'Run Benchmark'}
                </Button>
              </div>
            </form>

            {benchError && (
              <div className="border-t border-[var(--border-default)] p-4">
                <InlineAlert variant="danger" compact>
                  {benchError}
                </InlineAlert>
              </div>
            )}

            {benchResult && (
              <div className="border-t border-[var(--border-default)]">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-subtle)] px-4 py-2 text-[12px]">
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-secondary)]">
                      {isZh ? '推荐出口' : 'Recommended'}:
                    </span>
                    <MonoText className="font-semibold">
                      {benchResult.recommendedOutbound || '—'}
                    </MonoText>
                  </div>
                  <MonoText muted size="xs">
                    {benchResult.target} · {benchResult.durationMs} ms ·{' '}
                    {formatTimeShort(benchResult.checkedAt)}
                  </MonoText>
                </div>

                {benchResult.candidates.length > 0 ? (
                  <DataTable>
                    <thead>
                      <tr>
                        <Th>#</Th>
                        <Th>{isZh ? '出口' : 'Outbound'}</Th>
                        <Th>{isZh ? '拨号地址' : 'Dialed Addr'}</Th>
                        <Th>{isZh ? '可达性' : 'Status'}</Th>
                        <Th align="right">{isZh ? '丢包率' : 'Loss'}</Th>
                        <Th align="right">{isZh ? 'TCP (最小/平均/最大)' : 'TCP (Min/Avg/Max)'}</Th>
                        <Th align="right">{isZh ? '抖动' : 'Jitter'}</Th>
                        <Th align="right">{isZh ? 'SLP 延迟' : 'SLP'}</Th>
                        <Th align="right">{isZh ? '评分' : 'Score'}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {benchResult.candidates.map((c, idx) => (
                        <tr key={`${c.outbound}_${idx}`}>
                          <Td mono muted>
                            {idx + 1}
                          </Td>
                          <Td nowrap>
                            <div className="flex items-center gap-1.5">
                              <MonoText className="font-medium">{c.outbound}</MonoText>
                              <Badge variant="neutral" mono>
                                {c.outboundType}
                              </Badge>
                              {c.recommended && (
                                <Badge variant="ok">
                                  {isZh ? '推荐' : 'Best'}
                                </Badge>
                              )}
                            </div>
                          </Td>
                          <Td mono muted nowrap>
                            {c.dialedAddr || c.backend}
                          </Td>
                          <Td nowrap>
                            <StatusDot
                              size="sm"
                              tone={c.reachable ? 'ok' : 'danger'}
                              label={
                                c.reachable
                                  ? isZh
                                    ? '可达'
                                    : 'Reachable'
                                  : isZh
                                    ? '不可达'
                                    : 'Failed'
                              }
                            />
                            {c.error && (
                              <div
                                className="max-w-[160px] truncate text-[11px] text-[var(--status-danger)]"
                                title={c.error}
                              >
                                {c.error}
                              </div>
                            )}
                          </Td>
                          <Td mono align="right" nowrap>
                            {c.lossPercent}% ({c.succeeded}/{c.samples})
                          </Td>
                          <Td mono align="right" nowrap>
                            {c.tcpAvgMs !== null
                              ? `${c.tcpMinMs} / ${c.tcpAvgMs} / ${c.tcpMaxMs} ms`
                              : '—'}
                          </Td>
                          <Td mono align="right" nowrap>
                            {formatMs(c.jitterMs)}
                          </Td>
                          <Td mono align="right" nowrap>
                            {formatMs(c.slpAvgMs)}
                          </Td>
                          <Td mono align="right" nowrap>
                            {c.score.toFixed(1)}
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                ) : (
                  <EmptyState
                    title={isZh ? '无候选出口测速结果' : 'No candidate results'}
                  />
                )}
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* Single Connection Detail Modal */}
      <Modal
        open={inspectConn !== null}
        onClose={() => setInspectConn(null)}
        title={
          inspectConn
            ? `${isZh ? '连接详情' : 'Connection Detail'} — ${inspectConn.clientAddr}`
            : ''
        }
        size="lg"
        footer={
          <div className="flex justify-end">
            <Button variant="primary" size="sm" onClick={() => setInspectConn(null)}>
              {t('action.close')}
            </Button>
          </div>
        }
      >
        {inspectConn && (
          <div className="space-y-4">
            <KeyValueGrid
              columns={3}
              dense
              items={[
                { label: isZh ? '连接 ID' : 'Connection ID', value: inspectConn.id, mono: true },
                { label: isZh ? '状态' : 'State', value: inspectConn.state, mono: true },
                {
                  label: isZh ? '协议版本' : 'Protocol',
                  value: inspectConn.protocol > 0 ? String(inspectConn.protocol) : '—',
                  mono: true,
                },
                { label: isZh ? '客户端地址' : 'Client', value: inspectConn.clientAddr, mono: true },
                { label: isZh ? '虚拟主机' : 'Virtual Host', value: inspectConn.virtualHost || '—', mono: true },
                { label: isZh ? '监听规则' : 'Listener', value: `${inspectConn.listenerId} (${inspectConn.listenAddr})`, mono: true },
                { label: isZh ? '后端地址' : 'Backend', value: inspectConn.backendAddr, mono: true },
                { label: isZh ? '出口' : 'Outbound', value: inspectConn.outbound || 'direct', mono: true },
                { label: isZh ? '建连耗时' : 'Dial Latency', value: formatMs(inspectConn.dialLatencyMs), mono: true },
                { label: isZh ? '建立时间' : 'Connected At', value: formatDateTime(inspectConn.connectedAt), mono: true },
                { label: isZh ? '持续时长' : 'Duration', value: formatDurationMs(inspectConn.durationMs), mono: true },
                {
                  label: isZh ? '累计流量' : 'Traffic',
                  value: `↓ ${formatBytes(inspectConn.ingressBytes)} · ↑ ${formatBytes(inspectConn.egressBytes)}`,
                  mono: true,
                },
              ]}
            />

            {inspectConn.disconnectReason && (
              <InlineAlert variant="warn" compact>
                <ShieldAlert className="mr-1.5 inline h-3.5 w-3.5" />
                {inspectConn.disconnectReason}
              </InlineAlert>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <TcpMetricsCard
                title={isZh ? '客户端 → 代理 (Client TCP)' : 'Client → Proxy (TCP)'}
                metrics={inspectConn.clientTcp}
                isZh={isZh}
              />
              <TcpMetricsCard
                title={isZh ? '代理 → 后端 (Backend TCP)' : 'Proxy → Backend (TCP)'}
                metrics={inspectConn.backendTcp}
                isZh={isZh}
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
