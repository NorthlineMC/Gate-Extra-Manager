import React from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { NetworkDiagnosticReport } from '@gate-manager/shared';
import { useI18n } from '../i18n';
import { formatBandwidth } from '../lib/cn';
import { MinecraftText } from './MinecraftText';
import {
  Badge,
  Button,
  InlineAlert,
  Modal,
  MonoText,
  StatusDot,
  type StatusTone,
} from './ui/Primitives';

interface NetworkDiagnosticsPanelProps {
  report: NetworkDiagnosticReport | null;
  loading?: boolean;
  error?: string | null;
  clientRttMs?: number | null;
  onRerun?: () => void;
  compact?: boolean;
}

function segmentTone(status: string): StatusTone {
  if (status === 'healthy') return 'ok';
  if (status === 'degraded' || status === 'congested') return 'warn';
  if (status === 'unreachable') return 'danger';
  return 'neutral';
}

function segmentLineColor(status: string): string {
  if (status === 'healthy') return 'bg-[var(--status-ok)]';
  if (status === 'degraded' || status === 'congested') return 'bg-[var(--status-warn)]';
  if (status === 'unreachable') return 'bg-[var(--status-danger)]';
  return 'bg-[var(--border-strong)]';
}

function segmentTextColor(status: string): string {
  if (status === 'healthy') return 'text-[var(--status-ok)]';
  if (status === 'degraded' || status === 'congested') return 'text-[var(--status-warn)]';
  if (status === 'unreachable') return 'text-[var(--status-danger)]';
  return 'text-[var(--text-muted)]';
}

function statusText(status: string, isZh: boolean): string {
  switch (status) {
    case 'healthy':
      return isZh ? '正常' : 'Healthy';
    case 'degraded':
      return isZh ? '存在波动' : 'Degraded';
    case 'congested':
      return isZh ? '疑似拥塞' : 'Congested';
    case 'unreachable':
      return isZh ? '不可达' : 'Unreachable';
    case 'stopped':
      return isZh ? '未启动' : 'Stopped';
    default:
      return status;
  }
}

function verdictText(verdict: string, isZh: boolean): string {
  switch (verdict) {
    case 'healthy':
      return isZh ? '链路健康，延迟稳定' : 'Healthy — Low Latency & Stable';
    case 'degraded':
      return isZh ? '链路存在波动或部分异常' : 'Degraded — Latency Variance or Partial Issue';
    case 'congested':
      return isZh ? '疑似链路拥塞或丢包' : 'Suspected Congestion or Packet Loss';
    case 'unreachable':
      return isZh ? '链路不可达' : 'Unreachable';
    default:
      return verdict;
  }
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const NetworkDiagnosticsPanel: React.FC<NetworkDiagnosticsPanelProps> = ({
  report,
  loading = false,
  error = null,
  clientRttMs = null,
  onRerun,
  compact = false,
}) => {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';

  if (loading && !report) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-8 text-[13px] text-[var(--text-secondary)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>
          {isZh
            ? '正在执行分段网络诊断（DNS / SRV / 多轮 TCP / Minecraft SLP）…'
            : 'Running segmented network diagnostics (DNS / SRV / TCP / Minecraft SLP)…'}
        </span>
      </div>
    );
  }

  if (error) {
    return (
      <InlineAlert variant="danger">
        <div className="flex items-center justify-between gap-2">
          <span>{error}</span>
          {onRerun && (
            <Button size="sm" variant="secondary" onClick={onRerun}>
              <RefreshCw className="h-3.5 w-3.5" />
              {isZh ? '重试' : 'Retry'}
            </Button>
          )}
        </div>
      </InlineAlert>
    );
  }

  if (!report) return null;

  const { dns, proxySegment, targetSegment, tcpInfo, traffic, verdict, recommendations } = report;

  // Segment 1 (Client -> Gate Extra): prefer real browser->panel RTT if provided, otherwise proxy listener local RTT
  const leftMs = clientRttMs !== null ? clientRttMs : proxySegment.rttMs;
  const leftStatus =
    proxySegment.status === 'stopped' || proxySegment.status === 'unreachable'
      ? proxySegment.status
      : leftMs !== null && leftMs > 120
        ? 'congested'
        : leftMs !== null && leftMs > 60
          ? 'degraded'
          : proxySegment.status;

  const rightMs = targetSegment.tcpAvgMs;
  const rightStatus = targetSegment.status;

  const targetBrandLabel = targetSegment.serverBrand || targetSegment.serverVersion || '';

  return (
    <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)]">
      {/* Header strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2">
        <div className="flex items-center gap-2 text-[12px]">
          <span className="font-medium text-[var(--text-primary)]">
            {isZh ? '分段连接质量检测' : 'Segmented Network Diagnostics'}
          </span>
          <Badge variant="default">
            {report.source === 'gate_extra'
              ? isZh
                ? 'Gate Extra 内核实测'
                : 'Gate Extra Probe'
              : isZh
                ? '宿主机实测'
                : 'Host Probe'}
          </Badge>
          <MonoText muted size="xs">
            {report.os} · {report.durationMs} ms
          </MonoText>
        </div>
        {onRerun && (
          <Button size="sm" variant="secondary" loading={loading} onClick={onRerun}>
            <RefreshCw className="h-3 w-3" />
            {isZh ? '重新诊断' : 'Re-run'}
          </Button>
        )}
      </div>

      {/* 3-Node Segmented Topology Diagram */}
      <div className={compact ? 'px-4 py-4' : 'px-5 py-6'}>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(72px,0.7fr)_minmax(0,1fr)_minmax(72px,0.7fr)_minmax(0,1fr)] items-center gap-1">
          {/* Node 1: Minecraft Client */}
          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-3 text-center">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {isZh ? 'Minecraft 客户端' : 'Minecraft Client'}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
              {clientRttMs !== null
                ? isZh
                  ? '当前浏览器测距'
                  : 'Browser RTT'
                : isZh
                  ? '本地监听探针'
                  : 'Local Listener'}
            </div>
          </div>

          {/* Link 1: Client <-> Gate Extra */}
          <div className="flex flex-col items-center gap-1 px-1">
            <span className={`font-mono text-[12px] font-medium ${segmentTextColor(leftStatus)}`}>
              {leftMs !== null ? `${Math.round(leftMs)} ms` : '—'}
            </span>
            <div className={`h-[2px] w-full rounded-[1px] ${segmentLineColor(leftStatus)}`} />
            <span className={`text-[11px] ${segmentTextColor(leftStatus)}`}>
              {statusText(leftStatus, isZh)}
            </span>
          </div>

          {/* Node 2: Gate Extra Proxy Node */}
          <div className="rounded-[6px] border border-[var(--accent)] bg-[var(--accent-subtle)] px-3 py-3 text-center">
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
              {isZh ? 'Gate Extra 代理节点' : 'Gate Extra Proxy'}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-secondary)] truncate">
              {proxySegment.listenAddr || '—'}
            </div>
          </div>

          {/* Link 2: Gate Extra <-> Source Server */}
          <div className="flex flex-col items-center gap-1 px-1">
            <span className={`font-mono text-[12px] font-medium ${segmentTextColor(rightStatus)}`}>
              {rightMs !== null ? `${rightMs} ms` : '—'}
            </span>
            <div className={`h-[2px] w-full rounded-[1px] ${segmentLineColor(rightStatus)}`} />
            <span className={`text-[11px] ${segmentTextColor(rightStatus)}`}>
              {statusText(rightStatus, isZh)}
            </span>
          </div>

          {/* Node 3: Source Server */}
          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-3 text-center">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {isZh ? '源服务器' : 'Source Server'}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] truncate">
              {targetBrandLabel || targetSegment.targetAddr}
            </div>
          </div>
        </div>
      </div>

      {/* Detailed Real Metrics Table */}
      <div className="border-t border-[var(--border-default)] divide-y divide-[var(--border-muted)] text-[12px]">
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-muted)]">
          {/* Left column: Latency, Loss, DNS, SLP */}
          <div className="divide-y divide-[var(--border-muted)]">
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">
                {isZh ? '代理 → 源站 TCP 延迟 (最小 / 平均 / 最大)' : 'Proxy → Source TCP RTT (Min / Avg / Max)'}
              </span>
              <MonoText>
                {targetSegment.tcpAvgMs !== null
                  ? `${targetSegment.tcpMinMs} / ${targetSegment.tcpAvgMs} / ${targetSegment.tcpMaxMs} ms`
                  : '—'}
              </MonoText>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">
                {isZh ? '延迟抖动 / 探测丢包率' : 'Jitter / Probe Loss'}
              </span>
              <MonoText>
                {targetSegment.jitterMs !== null ? `${targetSegment.jitterMs} ms` : '—'}
                {' · '}
                {targetSegment.lossPercent}% ({targetSegment.succeeded}/{targetSegment.samples})
              </MonoText>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">
                {isZh ? 'Minecraft SLP 握手响应' : 'Minecraft SLP Response'}
              </span>
              <MonoText>
                {targetSegment.slpAvgMs !== null
                  ? `${targetSegment.slpAvgMs} ms${
                      targetSegment.onlinePlayers !== null && targetSegment.maxPlayers !== null
                        ? ` · ${targetSegment.onlinePlayers}/${targetSegment.maxPlayers}`
                        : ''
                    }`
                  : isZh
                    ? '未响应'
                    : 'No response'}
              </MonoText>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2 gap-2">
              <span className="text-[var(--text-secondary)] shrink-0">
                {isZh ? 'DNS / SRV 解析' : 'DNS / SRV Resolution'}
              </span>
              <MonoText className="truncate text-right">
                {dns.error
                  ? dns.error
                  : `${dns.lookupMs !== null ? `${dns.lookupMs} ms` : '—'}${
                      dns.srvRecord
                        ? ` · SRV ${dns.srvRecord}`
                        : dns.resolvedIps.length > 0
                          ? ` · ${dns.resolvedIps[0]}`
                          : ''
                    }`}
              </MonoText>
            </div>
          </div>

          {/* Right column: Kernel TCP_INFO (Linux), Queue, Connections, Traffic */}
          <div className="divide-y divide-[var(--border-muted)]">
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">
                {isZh ? 'TCP 重传率 (Linux TCP_INFO)' : 'TCP Retransmit Rate (Linux TCP_INFO)'}
              </span>
              <MonoText muted={!tcpInfo.supported}>
                {tcpInfo.supported && tcpInfo.retransmitRatePct !== null && tcpInfo.retransmitRatePct !== undefined
                  ? `${tcpInfo.retransmitRatePct}% (${tcpInfo.totalRetrans ?? 0})`
                  : isZh
                    ? '—（仅 Linux 内核提供）'
                    : '— (Linux kernel only)'}
              </MonoText>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">
                {isZh ? '发送队列 / 拥塞窗口 (cwnd)' : 'Send Queue / Congestion Window'}
              </span>
              <MonoText muted={!tcpInfo.supported}>
                {tcpInfo.supported
                  ? `${formatBytes(tcpInfo.sendQueueBytes ?? 0)} · cwnd ${tcpInfo.sndCwnd ?? '—'}`
                  : isZh
                    ? '—（仅 Linux 内核提供）'
                    : '— (Linux kernel only)'}
              </MonoText>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">
                {isZh ? '代理活跃连接 / 累计转发流量' : 'Active Conns / Cumulative Traffic'}
              </span>
              <MonoText>
                {proxySegment.activeConnections} · ↓{formatBytes(traffic.totalIngressBytes)} ↑
                {formatBytes(traffic.totalEgressBytes)}
              </MonoText>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-[var(--text-secondary)]">{isZh ? '综合诊断结论' : 'Verdict'}</span>
              <StatusDot
                size="sm"
                tone={segmentTone(verdict)}
                label={verdictText(verdict, isZh)}
              />
            </div>
          </div>
        </div>

        {/* MOTD preview if available */}
        {targetSegment.motd && (
          <div className="px-3.5 py-2 bg-[var(--bg-inset)] flex items-center justify-between gap-3">
            <span className="text-[11px] text-[var(--text-muted)] shrink-0">MOTD</span>
            <div className="truncate text-[12px]">
              <MinecraftText text={targetSegment.motd} />
            </div>
          </div>
        )}

        {/* Measured Facts vs Inferred Conclusions */}
        {((report.facts && report.facts.length > 0) ||
          (report.conclusions && report.conclusions.length > 0)) && (
          <div className="grid grid-cols-1 gap-0 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-muted)]">
            {/* Measured Facts */}
            <div className="px-3.5 py-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  {isZh ? '实测数据 (Facts)' : 'Measured Facts'}
                </span>
                <Badge variant="neutral" mono>
                  {report.facts?.length ?? 0}
                </Badge>
              </div>
              {report.facts && report.facts.length > 0 ? (
                <div className="divide-y divide-[var(--border-muted)] rounded-[4px] border border-[var(--border-muted)] bg-[var(--bg-inset)]">
                  {report.facts.map((fact) => (
                    <div
                      key={fact.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[12px]"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Badge variant="default" mono>
                          {fact.category}
                        </Badge>
                        <span className="truncate text-[var(--text-secondary)]">{fact.metric}</span>
                      </div>
                      <MonoText size="xs" className="shrink-0">
                        {fact.value === null || fact.value === undefined
                          ? '—'
                          : typeof fact.value === 'boolean'
                            ? fact.value
                              ? 'true'
                              : 'false'
                            : `${fact.value}${fact.unit ? ` ${fact.unit}` : ''}`}
                      </MonoText>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[12px] text-[var(--text-muted)]">—</div>
              )}
            </div>

            {/* Inferred Conclusions */}
            <div className="px-3.5 py-2.5 space-y-2 bg-[var(--bg-subtle)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  {isZh ? '推断结论 (Conclusions)' : 'Inferred Conclusions'}
                </span>
                <Badge variant="accent" mono>
                  {report.conclusions?.length ?? 0}
                </Badge>
              </div>
              {report.conclusions && report.conclusions.length > 0 ? (
                <div className="space-y-1.5">
                  {report.conclusions.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2 space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <StatusDot
                          size="sm"
                          tone={
                            item.severity === 'error'
                              ? 'danger'
                              : item.severity === 'warn'
                                ? 'warn'
                                : 'ok'
                          }
                          label={item.summary}
                        />
                        <Badge variant="neutral" mono>
                          {isZh ? '置信度' : 'conf'}: {item.confidence}
                        </Badge>
                      </div>
                      {item.recommendation && (
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          {item.recommendation}
                        </div>
                      )}
                      {item.basisFactIds.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <span className="text-[10px] text-[var(--text-muted)]">
                            {isZh ? '依据' : 'Basis'}:
                          </span>
                          {item.basisFactIds.map((fid) => (
                            <MonoText
                              key={fid}
                              size="xs"
                              muted
                              className="rounded-[3px] border border-[var(--border-muted)] bg-[var(--bg-inset)] px-1"
                            >
                              {fid}
                            </MonoText>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[12px] text-[var(--text-muted)]">—</div>
              )}
            </div>
          </div>
        )}

        {/* Actionable recommendations */}
        {recommendations.length > 0 && (
          <div className="px-3.5 py-2.5 bg-[var(--bg-subtle)] space-y-1">
            <div className="text-[11px] font-medium text-[var(--text-secondary)]">
              {isZh ? '诊断建议' : 'Recommendations'}
            </div>
            <ul className="m-0 list-disc pl-4 space-y-0.5 text-[12px] text-[var(--text-primary)]">
              {recommendations.map((rec, i) => (
                <li key={i}>{rec}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};

interface NetworkDiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  report: NetworkDiagnosticReport | null;
  loading: boolean;
  error: string | null;
  clientRttMs?: number | null;
  onRerun: () => void;
}

export const NetworkDiagnosticsModal: React.FC<NetworkDiagnosticsModalProps> = ({
  open,
  onClose,
  title,
  report,
  loading,
  error,
  clientRttMs,
  onRerun,
}) => {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title || (isZh ? '网络诊断' : 'Network Diagnostics')}
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" loading={loading} onClick={onRerun}>
            <RefreshCw className="h-3.5 w-3.5" />
            {isZh ? '重新诊断' : 'Re-run'}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {isZh ? '关闭' : 'Close'}
          </Button>
        </div>
      }
    >
      <NetworkDiagnosticsPanel
        report={report}
        loading={loading}
        error={error}
        clientRttMs={clientRttMs}
      />
    </Modal>
  );
};

export { formatBandwidth };
