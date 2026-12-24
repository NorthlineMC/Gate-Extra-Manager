import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Radio,
} from 'lucide-react';
import type {
  ListenerValidationResult,
  NetworkDiagnosticReport,
  PingResult,
  ProxyLineInput,
  QuickForwardResponse,
} from '@gate-manager/shared';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError } from '../lib/api';
import { listenersApi } from '../lib/listeners-api';
import { copyToClipboard } from '../lib/cn';
import { MinecraftText } from './MinecraftText';
import { NetworkDiagnosticsPanel } from './NetworkDiagnosticsPanel';
import {
  Badge,
  Button,
  FormRow,
  InlineAlert,
  Input,
  Modal,
  MonoText,
  StatusDot,
  Switch,
} from './ui/Primitives';

interface QuickForwardWizardProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (res: QuickForwardResponse) => void;
}

/**
 * Parses pasted "host:port" or "[ipv6]:port" strings into { host, port }.
 */
function parsePastedHostPort(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const ipv6Match = /^\[([^\]]+)\]:(\d{1,5})$/.exec(trimmed);
  if (ipv6Match) {
    const port = Number(ipv6Match[2]);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { host: ipv6Match[1].trim(), port };
    }
    return null;
  }

  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const hostPart = trimmed.slice(0, firstColon).trim();
    const portPart = trimmed.slice(firstColon + 1).trim();
    if (/^\d{1,5}$/.test(portPart) && hostPart.length > 0) {
      const port = Number(portPart);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        return { host: hostPart, port };
      }
    }
  }
  return null;
}

export const QuickForwardWizard: React.FC<QuickForwardWizardProps> = ({
  open,
  onClose,
  onCreated,
}) => {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const toast = useToast();
  const { status, refreshStatus } = useAppState();

  // Essential fields (only 3 required inputs: targetHost, targetPort, listenPort)
  const [targetHost, setTargetHost] = useState('');
  const [targetPort, setTargetPort] = useState('25565');
  const [listenPort, setListenPort] = useState('25565');
  const [testingTarget, setTestingTarget] = useState(false);
  const [targetPing, setTargetPing] = useState<PingResult | null>(null);

  // Collapsible advanced fields (hidden by default for everyday users)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [name, setName] = useState('');
  const [listenHost, setListenHost] = useState('0.0.0.0');
  const [matchDomain, setMatchDomain] = useState('');
  const [hypixelOptimization, setHypixelOptimization] = useState(false);
  const [modifyVirtualHost, setModifyVirtualHost] = useState(false);
  const [proxyProtocol, setProxyProtocol] = useState(false);
  const [cachePingTTL, setCachePingTTL] = useState('10s');

  // Live validation & apply state
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ListenerValidationResult | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [result, setResult] = useState<QuickForwardResponse | null>(null);
  const [diagReport, setDiagReport] = useState<NetworkDiagnosticReport | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagClientRttMs, setDiagClientRttMs] = useState<number | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTargetHost('');
    setTargetPort('25565');
    setListenPort('25565');
    setTargetPing(null);
    setAdvancedOpen(false);
    setName('');
    setListenHost('0.0.0.0');
    setMatchDomain('');
    setHypixelOptimization(false);
    setModifyVirtualHost(false);
    setProxyProtocol(false);
    setCachePingTTL('10s');
    setValidation(null);
    setApplyError(null);
    setResult(null);
    setCopiedAddr(false);
  }, [open]);

  const parsedTargetPort = Number(targetPort);
  const parsedListenPort = Number(listenPort);

  const sourceValid =
    targetHost.trim().length > 0 &&
    Number.isInteger(parsedTargetPort) &&
    parsedTargetPort >= 1 &&
    parsedTargetPort <= 65535;

  const candidateLine = useMemo<ProxyLineInput | null>(() => {
    if (
      !sourceValid ||
      !listenHost.trim() ||
      !Number.isInteger(parsedListenPort) ||
      parsedListenPort < 1 ||
      parsedListenPort > 65535
    ) {
      return null;
    }
    const domain = matchDomain.trim();
    const isDomainMode = domain !== '' && domain !== '*';
    return {
      name: name.trim() || (isDomainMode ? domain : `${targetHost.trim()}:${parsedTargetPort}`),
      enabled: true,
      mode: isDomainMode ? 'multi_domain' : 'multi_port',
      listenHost: listenHost.trim(),
      listenPort: parsedListenPort,
      hosts: isDomainMode ? [domain] : ['*'],
      targetHost: targetHost.trim(),
      targetPort: parsedTargetPort,
      strategy: 'sequential',
      proxyProtocol: hypixelOptimization ? false : proxyProtocol,
      tcpShieldRealIP: false,
      modifyVirtualHost: hypixelOptimization ? true : modifyVirtualHost,
      hypixelOptimization,
      cachePingTTL: cachePingTTL.trim() || '10s',
    };
  }, [
    sourceValid,
    listenHost,
    parsedListenPort,
    matchDomain,
    name,
    targetHost,
    parsedTargetPort,
    hypixelOptimization,
    proxyProtocol,
    modifyVirtualHost,
    cachePingTTL,
  ]);

  const runValidation = useCallback(async () => {
    if (!candidateLine) {
      setValidation(null);
      return;
    }
    setValidating(true);
    try {
      const res = await listenersApi.validateListeners({ line: candidateLine });
      setValidation(res);
    } catch {
      setValidation(null);
    } finally {
      setValidating(false);
    }
  }, [candidateLine]);

  useEffect(() => {
    if (!open || result) return;
    const timer = window.setTimeout(() => {
      void runValidation();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, result, runValidation]);

  const handleTargetHostChange = (val: string) => {
    const parsed = parsePastedHostPort(val);
    if (parsed) {
      setTargetHost(parsed.host);
      setTargetPort(String(parsed.port));
      setTargetPing(null);
      return;
    }
    setTargetHost(val);
    setTargetPing(null);
  };

  const handleTestTarget = async () => {
    if (!sourceValid) return;
    setTestingTarget(true);
    setTargetPing(null);
    try {
      const address = `${targetHost.trim()}:${parsedTargetPort}`;
      const res = await api.pingServer({ address, timeoutMs: 4000 });
      setTargetPing(res);
      if (res.status === 'online' || res.status === 'degraded') {
        toast.success(
          isZh ? '源服务器连接正常' : 'Source server reachable',
          res.latencyMs !== null ? `${Math.round(res.latencyMs)} ms` : undefined,
        );
      } else {
        toast.warn(
          isZh ? '源服务器无法连接' : 'Source server unreachable',
          res.error || res.status,
        );
      }
    } catch (err) {
      toast.error(
        isZh ? '测试连接失败' : 'Connection test failed',
        err instanceof ApiClientError ? err.message : String(err),
      );
    } finally {
      setTestingTarget(false);
    }
  };

  const validationErrors = useMemo(
    () => (validation?.issues ?? []).filter((i) => i.severity === 'error'),
    [validation],
  );
  const validationWarnings = useMemo(
    () => (validation?.issues ?? []).filter((i) => i.severity === 'warn'),
    [validation],
  );

  const canSubmit =
    candidateLine !== null &&
    !validating &&
    !applying &&
    validation !== null &&
    validationErrors.length === 0;

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !candidateLine) return;
    setApplying(true);
    setApplyError(null);
    try {
      const res = await listenersApi.quickForward({
        name: name.trim() || undefined,
        targetHost: targetHost.trim(),
        targetPort: parsedTargetPort,
        listenHost: listenHost.trim(),
        listenPort: parsedListenPort,
        host: matchDomain.trim() || undefined,
        hypixelOptimization,
        modifyVirtualHost: hypixelOptimization ? true : modifyVirtualHost,
        proxyProtocol: hypixelOptimization ? false : proxyProtocol,
        cachePingTTL: cachePingTTL.trim() || '10s',
        autoStartGate: true,
        verifyConnection: true,
      });
      setResult(res);
      setDiagReport(res.diagnostics ?? null);
      // Measure real client -> panel RTT for Segment 1
      const t0 = performance.now();
      fetch('/api/v1/health')
        .then(() => setDiagClientRttMs(Math.round(performance.now() - t0)))
        .catch(() => setDiagClientRttMs(null));
      await refreshStatus();
      toast.success(isZh ? '转发规则已生效' : 'Forwarding rule active', res.connectAddress);
      onCreated?.(res);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : String(err);
      setApplyError(msg);
      toast.error(isZh ? '创建失败（已自动回滚）' : 'Apply failed (rolled back)', msg);
    } finally {
      setApplying(false);
    }
  };

  const handleCopyAddress = async (addr: string) => {
    const ok = await copyToClipboard(addr);
    if (ok) {
      setCopiedAddr(true);
      toast.success(isZh ? '已复制连接地址' : 'Copied connect address', addr);
      window.setTimeout(() => setCopiedAddr(false), 1800);
    }
  };

  const gateApiBind = status?.gateApi.bind || '127.0.0.1:9090';
  const webPanelPort = window.location.port || (window.location.protocol === 'https:' ? '443' : '80');

  return (
    <Modal
      open={open}
      onClose={applying ? () => undefined : onClose}
      title={isZh ? '创建服务器转发' : 'Create Server Forward'}
      size="lg"
      footer={
        result ? (
          <div className="flex items-center justify-end gap-2">
            <Button variant="primary" onClick={onClose}>
              {isZh ? '完成' : 'Done'}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-[var(--text-muted)]">
              {status?.runtimeState === 'running'
                ? isZh
                  ? '保存后将热重载生效，不影响已有线路'
                  : 'Hot-reloads without disrupting existing routes'
                : isZh
                  ? '保存后将自动启动转发服务并生效'
                  : 'Auto-starts Gate Extra and applies immediately'}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="secondary" disabled={applying} onClick={onClose}>
                {isZh ? '取消' : 'Cancel'}
              </Button>
              <Button
                variant="primary"
                disabled={!canSubmit}
                onClick={(e) => void handleApply(e)}
              >
                {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {applying
                  ? isZh
                    ? '正在应用并验证…'
                    : 'Applying…'
                  : isZh
                    ? '创建并启用'
                    : 'Create & Enable'}
              </Button>
            </div>
          </div>
        )
      }
    >
      {!result ? (
        <form onSubmit={(e) => void handleApply(e)} className="space-y-4">
          {/* Primary 3-field setup: Source Host, Source Port, Forward Port */}
          <div className="space-y-3">
            <FormRow
              layout="top"
              required
              label={isZh ? '源服务器地址与端口' : 'Source Server Address & Port'}
              hint={
                isZh
                  ? '支持直接粘贴 IP:端口 或 域名:端口（例如 play.example.com:62308）自动拆分'
                  : 'Paste host:port (e.g. play.example.com:62308) to auto-parse'
              }
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  mono
                  value={targetHost}
                  onChange={(e) => handleTargetHostChange(e.target.value)}
                  placeholder={isZh ? '例如 127.0.0.1 或 play.example.com:62308' : 'e.g. 127.0.0.1 or play.example.com:62308'}
                  className="flex-1"
                  required
                />
                <Input
                  mono
                  type="number"
                  min={1}
                  max={65535}
                  value={targetPort}
                  onChange={(e) => {
                    setTargetPort(e.target.value);
                    setTargetPing(null);
                  }}
                  placeholder="25565"
                  className="w-full sm:w-28"
                  required
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!sourceValid || testingTarget}
                  onClick={() => void handleTestTarget()}
                >
                  {testingTarget ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Radio className="h-3.5 w-3.5" />
                  )}
                  {isZh ? '测试连接' : 'Test'}
                </Button>
              </div>
            </FormRow>

            {targetPing && (
              <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-2.5 space-y-1.5 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <StatusDot
                    tone={
                      targetPing.status === 'online'
                        ? 'ok'
                        : targetPing.status === 'degraded'
                          ? 'warn'
                          : 'danger'
                    }
                    label={
                      targetPing.status === 'online'
                        ? isZh
                          ? '源服务器在线'
                          : 'Source online'
                        : targetPing.status === 'degraded'
                          ? isZh
                            ? 'TCP 可达'
                            : 'TCP reachable'
                          : isZh
                            ? '无法连接源服务器'
                            : 'Source unreachable'
                    }
                  />
                  <div className="flex items-center gap-3 text-[var(--text-secondary)]">
                    <span>
                      {isZh ? '延迟' : 'Ping'}:{' '}
                      <MonoText>
                        {targetPing.latencyMs !== null ? `${Math.round(targetPing.latencyMs)} ms` : '—'}
                      </MonoText>
                    </span>
                    {targetPing.versionName && (
                      <span>
                        <MonoText>{targetPing.versionName}</MonoText>
                      </span>
                    )}
                    {targetPing.onlinePlayers !== null && targetPing.maxPlayers !== null && (
                      <MonoText>
                        {targetPing.onlinePlayers}/{targetPing.maxPlayers}
                      </MonoText>
                    )}
                  </div>
                </div>
                {targetPing.motd && (
                  <div className="rounded-[4px] border border-[var(--border-muted)] bg-[var(--bg-inset)] px-2.5 py-1.5">
                    <MinecraftText text={targetPing.motd} />
                  </div>
                )}
                {targetPing.error && (
                  <div className="font-mono text-[11px] text-[var(--status-danger)]">
                    {targetPing.error}
                  </div>
                )}
              </div>
            )}

            <FormRow
              layout="top"
              required
              label={isZh ? '对外转发端口' : 'Forward Listen Port'}
              hint={
                isZh
                  ? '玩家连接本机时使用的端口（默认 25565）；不同服务器请使用不同端口，或在高级设置中填写不同域名复用同一端口'
                  : 'Port players connect to (default 25565). Use distinct ports or set domains in Advanced to share one port.'
              }
            >
              <Input
                mono
                type="number"
                min={1}
                max={65535}
                value={listenPort}
                onChange={(e) => setListenPort(e.target.value)}
                placeholder="25565"
                className="w-full sm:w-40"
                required
              />
            </FormRow>
          </div>

          {/* Live forwarding relationship preview */}
          {sourceValid && (
            <div className="flex flex-wrap items-center gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2 text-[12px] font-mono text-[var(--text-primary)]">
              <span className="text-[var(--text-secondary)]">{isZh ? '转发链路' : 'Route'}:</span>
              <span>{isZh ? '玩家' : 'Player'}</span>
              {matchDomain.trim() && matchDomain.trim() !== '*' && (
                <Badge variant="default">{matchDomain.trim()}</Badge>
              )}
              <span className="text-[var(--text-muted)]">→</span>
              <span>
                {isZh ? '代理服务器' : 'Proxy'}:{listenPort || '25565'}
              </span>
              <span className="text-[var(--text-muted)]">→</span>
              <span>
                {targetHost.trim()}:{targetPort}
              </span>
              {hypixelOptimization && <Badge variant="info">Hypixel</Badge>}
            </div>
          )}

          {/* Collapsible Advanced Settings */}
          <div className="border-t border-[var(--border-muted)] pt-2.5">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {advancedOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              {isZh
                ? '高级设置（名称、域名分流、Hypixel 优化、监听地址与协议选项）'
                : 'Advanced Settings (Name, Domain Routing, Hypixel, Bind & Protocol)'}
            </button>

            {advancedOpen && (
              <div className="mt-3 space-y-3 rounded-[6px] border border-[var(--border-muted)] bg-[var(--bg-subtle)] p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormRow layout="top" label={isZh ? '规则名称（可选）' : 'Rule Name (Optional)'}>
                    <Input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={isZh ? '留空自动使用目标地址' : 'Defaults to target address'}
                    />
                  </FormRow>
                  <FormRow
                    layout="top"
                    label={isZh ? '匹配域名（可选）' : 'Match Domain (Optional)'}
                    hint={isZh ? '填写域名可在同一端口按域名分流' : 'Share one port by domain'}
                  >
                    <Input
                      mono
                      value={matchDomain}
                      onChange={(e) => setMatchDomain(e.target.value)}
                      placeholder={isZh ? '留空匹配全部 (*)' : 'Empty for *'}
                    />
                  </FormRow>
                </div>

                <div className="flex items-start justify-between gap-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
                  <div className="space-y-0.5">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      {isZh ? '启用 Hypixel 优化' : 'Enable Hypixel Optimization'}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {isZh
                        ? '转发 Hypixel 时开启：自动重写握手域名与目标端口、解析 SRV 记录并关闭 PROXY Protocol；普通服务器无需开启。'
                        : 'For Hypixel targets: rewrites handshake host/port, resolves SRV, disables PROXY Protocol. Off by default.'}
                    </div>
                  </div>
                  <Switch
                    checked={hypixelOptimization}
                    onChange={(v) => {
                      setHypixelOptimization(v);
                      if (v) {
                        setModifyVirtualHost(true);
                        setProxyProtocol(false);
                      }
                    }}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormRow layout="top" label={isZh ? '监听网卡地址' : 'Listen Bind Address'}>
                    <Input
                      mono
                      value={listenHost}
                      onChange={(e) => setListenHost(e.target.value)}
                      placeholder="0.0.0.0"
                    />
                  </FormRow>
                  <FormRow layout="top" label={isZh ? '列表状态缓存时间' : 'Ping Cache TTL'}>
                    <Input
                      mono
                      value={cachePingTTL}
                      onChange={(e) => setCachePingTTL(e.target.value)}
                      placeholder="10s"
                    />
                  </FormRow>
                </div>

                <div className="flex flex-wrap items-center gap-5 pt-1">
                  <Switch
                    checked={hypixelOptimization ? true : modifyVirtualHost}
                    disabled={hypixelOptimization}
                    onChange={setModifyVirtualHost}
                    label={isZh ? '重写虚拟主机名' : 'Rewrite Virtual Host'}
                  />
                  <Switch
                    checked={hypixelOptimization ? false : proxyProtocol}
                    disabled={hypixelOptimization}
                    onChange={setProxyProtocol}
                    label={isZh ? '向后端发送 PROXY Protocol' : 'Send PROXY Protocol'}
                  />
                </div>

                <div className="border-t border-[var(--border-muted)] pt-2 text-[11px] text-[var(--text-muted)] flex flex-wrap gap-x-4 gap-y-1">
                  <span>
                    {isZh ? 'Web 面板' : 'Web Panel'}: <MonoText size="xs">:{webPanelPort}</MonoText>
                  </span>
                  <span>
                    {isZh ? 'Gate 管理 API' : 'Gate API'}: <MonoText size="xs">{gateApiBind}</MonoText>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Live Validation & Error Feedback */}
          <div className="space-y-1.5">
            {validating && (
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {isZh ? '正在校验端口可用性…' : 'Checking port availability…'}
              </div>
            )}
            {!validating && validation && validationErrors.length === 0 && (
              <InlineAlert variant="success">
                {isZh ? '端口校验通过，可以直接创建。' : 'Port check passed.'}
              </InlineAlert>
            )}
            {validationErrors.map((issue, i) => (
              <InlineAlert key={`err-${i}`} variant="danger">
                <span className="mr-1.5 font-mono text-[11px]">[{issue.code}]</span>
                {issue.message}
              </InlineAlert>
            ))}
            {validationWarnings.map((issue, i) => (
              <InlineAlert key={`warn-${i}`} variant="warning">
                <span className="mr-1.5 font-mono text-[11px]">[{issue.code}]</span>
                {issue.message}
              </InlineAlert>
            ))}
            {applyError && (
              <InlineAlert variant="danger">
                <div className="font-medium">
                  {isZh ? '应用失败，已自动回滚配置变更' : 'Apply failed — rolled back'}
                </div>
                <div className="mt-0.5 font-mono text-[11px]">{applyError}</div>
              </InlineAlert>
            )}
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <InlineAlert variant="success">
            {isZh ? '转发规则已保存并实时生效。' : 'Forwarding rule saved and active.'}
          </InlineAlert>

          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5 space-y-2">
            <div className="text-[12px] text-[var(--text-secondary)]">
              {isZh ? '玩家连接地址' : 'Player Connect Address'}
            </div>
            <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
              <MonoText className="text-[14px] font-semibold text-[var(--text-primary)]">
                {result.connectAddress}
              </MonoText>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleCopyAddress(result.connectAddress)}
              >
                {copiedAddr ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedAddr ? (isZh ? '已复制' : 'Copied') : isZh ? '复制地址' : 'Copy'}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[12px]">
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '运行状态' : 'Listener Status'}</div>
              <div className="mt-1">
                <StatusDot
                  tone={result.listenerActive ? 'ok' : 'warn'}
                  label={result.listenerActive ? (isZh ? '运行中' : 'Running') : isZh ? '已保存（等待监听）' : 'Saved (Pending)'}
                />
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '连通性检查' : 'Connectivity'}</div>
              <div className="mt-1">
                {result.verification ? (
                  <StatusDot
                    tone={result.verification.status === 'online' ? 'ok' : 'warn'}
                    label={
                      result.verification.status === 'online'
                        ? `${isZh ? '正常' : 'Online'} (${Math.round(result.verification.latencyMs ?? 0)} ms)`
                        : result.verification.error || result.verification.status
                    }
                  />
                ) : (
                  <span className="text-[var(--text-muted)]">—</span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '生效方式' : 'Apply Mode'}</div>
              <div className="mt-0.5 text-[var(--text-primary)]">
                {result.gateAutoStarted
                  ? isZh
                    ? '已自动启动并应用'
                    : 'Auto-started & applied'
                  : result.hotReloaded
                    ? isZh
                      ? `增量热重载（${result.unaffectedListeners.length} 条其他监听未中断）`
                      : `Hot-reloaded (${result.unaffectedListeners.length} unaffected)`
                    : result.message}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '源服务器' : 'Target'}</div>
              <MonoText className="mt-0.5 block">
                {result.line.targetHost}:{result.line.targetPort}
              </MonoText>
            </div>
          </div>

          {/* Automatic initial Network Diagnostics report with Re-run button */}
          <NetworkDiagnosticsPanel
            compact
            report={diagReport}
            loading={diagLoading}
            clientRttMs={diagClientRttMs}
            onRerun={async () => {
              setDiagLoading(true);
              try {
                const t0 = performance.now();
                await fetch('/api/v1/health').catch(() => undefined);
                setDiagClientRttMs(Math.round(performance.now() - t0));
                const next = await listenersApi.runLineDiagnostics(result.line.id, 4);
                setDiagReport(next);
              } catch (err) {
                toast.error(
                  isZh ? '诊断失败' : 'Diagnostics failed',
                  err instanceof ApiClientError ? err.message : String(err),
                );
              } finally {
                setDiagLoading(false);
              }
            }}
          />
        </div>
      )}
    </Modal>
  );
};
