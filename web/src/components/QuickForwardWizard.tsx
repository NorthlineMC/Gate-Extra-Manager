import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Radio,
} from 'lucide-react';
import type {
  ListenerValidationResult,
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
 * Returns null if the input does not contain a valid trailing port.
 */
function parsePastedHostPort(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Bracketed IPv6: [::1]:25565
  const ipv6Match = /^\[([^\]]+)\]:(\d{1,5})$/.exec(trimmed);
  if (ipv6Match) {
    const port = Number(ipv6Match[2]);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { host: ipv6Match[1].trim(), port };
    }
    return null;
  }

  // Standard IPv4 or domain:port (must have exactly one colon)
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

  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Source server
  const [name, setName] = useState('');
  const [targetHost, setTargetHost] = useState('');
  const [targetPort, setTargetPort] = useState('25565');
  const [testingTarget, setTestingTarget] = useState(false);
  const [targetPing, setTargetPing] = useState<PingResult | null>(null);

  // Step 2: Forwarding config
  const [listenHost, setListenHost] = useState('0.0.0.0');
  const [listenPort, setListenPort] = useState('25565');
  const [matchDomain, setMatchDomain] = useState('');
  const [hypixelOptimization, setHypixelOptimization] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [modifyVirtualHost, setModifyVirtualHost] = useState(false);
  const [proxyProtocol, setProxyProtocol] = useState(false);
  const [cachePingTTL, setCachePingTTL] = useState('10s');

  // Validation
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ListenerValidationResult | null>(null);

  // Step 3: Apply & result
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [result, setResult] = useState<QuickForwardResponse | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  // Reset wizard when opened
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setName('');
    setTargetHost('');
    setTargetPort('25565');
    setTargetPing(null);
    setListenHost('0.0.0.0');
    setListenPort('25565');
    setMatchDomain('');
    setHypixelOptimization(false);
    setAdvancedOpen(false);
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

  const step1Valid =
    targetHost.trim().length > 0 &&
    Number.isInteger(parsedTargetPort) &&
    parsedTargetPort >= 1 &&
    parsedTargetPort <= 65535;

  const candidateLine = useMemo<ProxyLineInput | null>(() => {
    if (
      !step1Valid ||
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
    step1Valid,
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

  // Live pre-save port & conflict validation in Step 2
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
    if (!open || step !== 2) return;
    const timer = window.setTimeout(() => {
      void runValidation();
    }, 280);
    return () => window.clearTimeout(timer);
  }, [open, step, runValidation]);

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
    if (!step1Valid) return;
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
          isZh ? '源服务器连接失败' : 'Source server unreachable',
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

  const canProceedStep2 =
    candidateLine !== null && !validating && validation !== null && validationErrors.length === 0;

  const handleApply = async () => {
    if (!candidateLine) return;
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
      await refreshStatus();
      toast.success(
        isZh ? '转发规则已生效' : 'Forwarding rule active',
        res.connectAddress,
      );
      onCreated?.(res);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : String(err);
      setApplyError(msg);
      toast.error(isZh ? '创建转发失败（已回滚变更）' : 'Apply failed (rolled back)', msg);
    } finally {
      setApplying(false);
    }
  };

  const handleCopyAddress = async (addr: string) => {
    const ok = await copyToClipboard(addr);
    if (ok) {
      setCopiedAddr(true);
      toast.success(isZh ? '已复制玩家连接地址' : 'Copied connect address', addr);
      window.setTimeout(() => setCopiedAddr(false), 1800);
    }
  };

  const gateApiBind = status?.gateApi.bind || '127.0.0.1:9090';
  const webPanelPort = window.location.port || (window.location.protocol === 'https:' ? '443' : '80');

  const steps = [
    { num: 1 as const, label: isZh ? '源服务器' : 'Source Server' },
    { num: 2 as const, label: isZh ? '转发配置' : 'Forwarding' },
    { num: 3 as const, label: isZh ? '确认并应用' : 'Confirm & Apply' },
  ];

  return (
    <Modal
      open={open}
      onClose={applying ? () => undefined : onClose}
      title={isZh ? '快速创建转发' : 'Quick Create Forward'}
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
            <div>
              {step > 1 && (
                <Button
                  variant="secondary"
                  disabled={applying}
                  onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  {isZh ? '上一步' : 'Back'}
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" disabled={applying} onClick={onClose}>
                {isZh ? '取消' : 'Cancel'}
              </Button>
              {step === 1 && (
                <Button variant="primary" disabled={!step1Valid} onClick={() => setStep(2)}>
                  {isZh ? '下一步' : 'Next'}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
              {step === 2 && (
                <Button
                  variant="primary"
                  disabled={!canProceedStep2}
                  onClick={() => {
                    setApplyError(null);
                    setStep(3);
                  }}
                >
                  {isZh ? '下一步' : 'Next'}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
              {step === 3 && (
                <Button variant="primary" disabled={applying} onClick={() => void handleApply()}>
                  {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {applying
                    ? isZh
                      ? '正在应用并验证…'
                      : 'Applying & verifying…'
                    : isZh
                      ? '确认并应用'
                      : 'Confirm & Apply'}
                </Button>
              )}
            </div>
          </div>
        )
      }
    >
      {/* Compact step bar */}
      <div className="mb-4 grid grid-cols-3 border border-[var(--border-default)] rounded-[6px] overflow-hidden bg-[var(--bg-subtle)]">
        {steps.map((s, idx) => {
          const isCurrent = step === s.num && !result;
          const isDone = step > s.num || Boolean(result);
          return (
            <div
              key={s.num}
              className={`flex items-center gap-2 px-3 py-2 text-[12px] ${
                idx > 0 ? 'border-l border-[var(--border-default)]' : ''
              } ${isCurrent ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium' : 'text-[var(--text-secondary)]'}`}
            >
              <span
                className={`inline-flex h-5 w-5 items-center justify-center rounded-[4px] text-[11px] font-mono ${
                  isDone
                    ? 'bg-[var(--status-ok)] text-white'
                    : isCurrent
                      ? 'bg-[var(--accent)] text-white'
                      : 'border border-[var(--border-default)] text-[var(--text-muted)]'
                }`}
              >
                {isDone ? <Check className="h-3 w-3" /> : s.num}
              </span>
              <span>{s.label}</span>
            </div>
          );
        })}
      </div>

      {/* Step 1: Source server */}
      {step === 1 && (
        <div className="space-y-3">
          <FormRow
            label={isZh ? '服务器名称' : 'Server Name'}
            hint={isZh ? '可选，留空自动使用目标地址或域名' : 'Optional; defaults to target address or domain'}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isZh ? '例如：生存服、Hypixel 加速线路' : 'e.g. Survival, Hypixel Route'}
            />
          </FormRow>

          <FormRow
            label={isZh ? '源服务器地址' : 'Source Server Host'}
            hint={
              isZh
                ? '支持直接粘贴 IP:端口 或 域名:端口（如 play.example.com:62308）自动拆分'
                : 'Paste host:port (e.g. play.example.com:62308) to auto-parse'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <Input
                  value={targetHost}
                  onChange={(e) => handleTargetHostChange(e.target.value)}
                  placeholder="127.0.0.1 或 mc.example.com:62308"
                  className="font-mono"
                />
              </div>
              <Input
                type="number"
                min={1}
                max={65535}
                value={targetPort}
                onChange={(e) => {
                  setTargetPort(e.target.value);
                  setTargetPing(null);
                }}
                placeholder="25565"
                className="font-mono"
              />
            </div>
          </FormRow>

          <div className="flex items-center justify-between border-t border-[var(--border-muted)] pt-3">
            <span className="text-[12px] text-[var(--text-secondary)]">
              {isZh
                ? '检测目标服务器 TCP 连通性与 Minecraft 列表状态 (SLP)'
                : 'Test TCP connectivity and Minecraft Server List Ping (SLP)'}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={!step1Valid || testingTarget}
              onClick={() => void handleTestTarget()}
            >
              {testingTarget ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radio className="h-3.5 w-3.5" />
              )}
              {isZh ? '测试连接' : 'Test Connection'}
            </Button>
          </div>

          {targetPing && (
            <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 space-y-2 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <StatusDot
                  tone={targetPing.status === 'online' ? 'ok' : targetPing.status === 'degraded' ? 'warn' : 'danger'}
                  label={
                    targetPing.status === 'online'
                      ? isZh
                        ? '源服务器在线'
                        : 'Source online'
                      : targetPing.status === 'degraded'
                        ? isZh
                          ? 'TCP 可达（SLP 异常）'
                          : 'TCP reachable (SLP degraded)'
                        : isZh
                          ? '无法连接源服务器'
                          : 'Source unreachable'
                  }
                />
                <div className="flex items-center gap-3 text-[var(--text-secondary)]">
                  <span>
                    {isZh ? '延迟' : 'Latency'}:{' '}
                    <MonoText>
                      {targetPing.latencyMs !== null ? `${Math.round(targetPing.latencyMs)} ms` : '—'}
                    </MonoText>
                  </span>
                  {targetPing.versionName && (
                    <span>
                      {isZh ? '版本' : 'Version'}: <MonoText>{targetPing.versionName}</MonoText>
                    </span>
                  )}
                  {targetPing.onlinePlayers !== null && targetPing.maxPlayers !== null && (
                    <span>
                      {isZh ? '在线' : 'Players'}:{' '}
                      <MonoText>
                        {targetPing.onlinePlayers}/{targetPing.maxPlayers}
                      </MonoText>
                    </span>
                  )}
                </div>
              </div>
              {targetPing.motd && (
                <div className="rounded-[4px] border border-[var(--border-muted)] bg-[var(--bg-inset)] px-2.5 py-1.5">
                  <MinecraftText text={targetPing.motd} />
                </div>
              )}
              {targetPing.error && (
                <div className="text-[var(--status-danger)] font-mono text-[11px]">
                  {targetPing.error}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Step 2: Forwarding config */}
      {step === 2 && (
        <div className="space-y-3">
          <FormRow
            label={isZh ? '代理监听地址与端口' : 'Proxy Listen Address & Port'}
            hint={
              isZh
                ? '面向玩家开放的 Minecraft 代理监听端口（默认 0.0.0.0:25565）'
                : 'Minecraft proxy listener port exposed to players (default 0.0.0.0:25565)'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <Input
                  value={listenHost}
                  onChange={(e) => setListenHost(e.target.value)}
                  placeholder="0.0.0.0"
                  className="font-mono"
                />
              </div>
              <Input
                type="number"
                min={1}
                max={65535}
                value={listenPort}
                onChange={(e) => setListenPort(e.target.value)}
                placeholder="25565"
                className="font-mono"
              />
            </div>
          </FormRow>

          <FormRow
            label={isZh ? '匹配域名（可选）' : 'Match Domain (Optional)'}
            hint={
              isZh
                ? '留空则该端口所有流量直接转发；填写域名（如 play.example.com）则启用单端口多域名分流'
                : 'Leave empty for full-port forwarding, or specify a domain for single-port multi-domain routing'
            }
          >
            <Input
              value={matchDomain}
              onChange={(e) => setMatchDomain(e.target.value)}
              placeholder={isZh ? '留空表示不限域名 (*)，或输入 play.example.com' : 'Empty for *, or play.example.com'}
              className="font-mono"
            />
          </FormRow>

          <div className="flex items-start justify-between gap-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2.5">
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-[var(--text-primary)]">
                {isZh ? 'Hypixel 优化' : 'Hypixel Optimization'}
              </div>
              <div className="text-[12px] text-[var(--text-secondary)]">
                {isZh
                  ? '重写握手域名与目标端口（保留 FML 标记）、自动解析 _minecraft._tcp SRV 记录并关闭 PROXY Protocol。默认关闭，不影响普通服务器。'
                  : 'Rewrites handshake host & port (preserving FML tags), resolves _minecraft._tcp SRV records, and disables PROXY Protocol. Off by default.'}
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

          {/* 4-port role distinction summary */}
          <div className="rounded-[6px] border border-[var(--border-muted)] bg-[var(--bg-surface)] px-3 py-2 text-[12px]">
            <div className="mb-1.5 font-medium text-[var(--text-secondary)]">
              {isZh ? '端口角色区分' : 'Port Role Summary'}
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{isZh ? '代理监听端口' : 'Proxy Listen'}</span>
                <MonoText>{`${listenHost.trim() || '0.0.0.0'}:${listenPort || '25565'}`}</MonoText>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{isZh ? '源服务器端口' : 'Source Target'}</span>
                <MonoText>{`${targetHost.trim()}:${targetPort}`}</MonoText>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{isZh ? 'Web 管理端口' : 'Web Panel'}</span>
                <MonoText>{`:${webPanelPort}`}</MonoText>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{isZh ? 'Gate 管理 API' : 'Gate Admin API'}</span>
                <MonoText>{gateApiBind}</MonoText>
              </div>
            </div>
          </div>

          {/* Collapsible Advanced Options */}
          <div className="border-t border-[var(--border-muted)] pt-2">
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
              {isZh ? '高级配置（默认透明 Lite 转发）' : 'Advanced Options (Lite transparent forwarding)'}
            </button>
            {advancedOpen && (
              <div className="mt-2.5 space-y-2.5 rounded-[6px] border border-[var(--border-muted)] bg-[var(--bg-subtle)] p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-[var(--text-primary)]">
                    {isZh ? '修改虚拟主机名 (modifyVirtualHost)' : 'Rewrite Virtual Host (modifyVirtualHost)'}
                  </span>
                  <Switch
                    checked={hypixelOptimization ? true : modifyVirtualHost}
                    disabled={hypixelOptimization}
                    onChange={setModifyVirtualHost}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-[var(--text-primary)]">
                    {isZh ? '向源服务器发送 PROXY Protocol' : 'Send PROXY Protocol to Source'}
                  </span>
                  <Switch
                    checked={hypixelOptimization ? false : proxyProtocol}
                    disabled={hypixelOptimization}
                    onChange={setProxyProtocol}
                  />
                </div>
                <FormRow label={isZh ? 'Ping 缓存时间' : 'Ping Cache TTL'}>
                  <Input
                    value={cachePingTTL}
                    onChange={(e) => setCachePingTTL(e.target.value)}
                    placeholder="10s"
                    className="font-mono"
                  />
                </FormRow>
              </div>
            )}
          </div>

          {/* Live Validation Feedback */}
          <div className="space-y-1.5">
            {validating && (
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {isZh ? '正在检测端口占用与配置冲突…' : 'Checking port availability and conflicts…'}
              </div>
            )}
            {!validating && validation && validationErrors.length === 0 && (
              <InlineAlert variant="success">
                {isZh
                  ? '端口与配置校验通过，无端口占用或保留端口冲突。'
                  : 'Port and conflict checks passed.'}
              </InlineAlert>
            )}
            {validationErrors.map((issue, i) => (
              <InlineAlert key={`err-${i}`} variant="danger">
                <span className="font-mono text-[11px] mr-1.5">[{issue.code}]</span>
                {issue.message}
              </InlineAlert>
            ))}
            {validationWarnings.map((issue, i) => (
              <InlineAlert key={`warn-${i}`} variant="warning">
                <span className="font-mono text-[11px] mr-1.5">[{issue.code}]</span>
                {issue.message}
              </InlineAlert>
            ))}
          </div>
        </div>
      )}

      {/* Step 3: Confirm & Apply / Result */}
      {step === 3 && !result && (
        <div className="space-y-3">
          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5">
            <div className="text-[12px] text-[var(--text-secondary)] mb-2">
              {isZh ? '即将生效的转发链路' : 'Forwarding Chain Preview'}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-mono text-[var(--text-primary)]">
              <span>{isZh ? '玩家' : 'Player'}</span>
              {matchDomain.trim() && matchDomain.trim() !== '*' && (
                <Badge variant="default">{matchDomain.trim()}</Badge>
              )}
              <span className="text-[var(--text-muted)]">→</span>
              <span className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5">
                {isZh ? '代理服务器' : 'Proxy'}:{parsedListenPort}
              </span>
              <span className="text-[var(--text-muted)]">→</span>
              <span className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5">
                {targetHost.trim()}:{parsedTargetPort}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[12px]">
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '转发模式' : 'Mode'}</div>
              <div className="mt-0.5 text-[var(--text-primary)]">
                {matchDomain.trim() && matchDomain.trim() !== '*'
                  ? isZh
                    ? '单端口多域名分流 (Lite)'
                    : 'Single-port Multi-domain (Lite)'
                  : isZh
                    ? '多端口独立转发 (Lite)'
                    : 'Multi-port Forwarding (Lite)'}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? 'Hypixel 优化' : 'Hypixel Optimization'}</div>
              <div className="mt-0.5 text-[var(--text-primary)]">
                {hypixelOptimization ? (isZh ? '已启用' : 'Enabled') : isZh ? '未启用' : 'Disabled'}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '监听绑定' : 'Listen Bind'}</div>
              <MonoText className="mt-0.5 block">{`${listenHost.trim()}:${parsedListenPort}`}</MonoText>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '应用方式' : 'Apply Strategy'}</div>
              <div className="mt-0.5 text-[var(--text-primary)]">
                {status?.runtimeState === 'running'
                  ? isZh
                    ? '增量热重载（不影响其他线路）'
                    : 'Incremental hot-reload (other listeners unaffected)'
                  : isZh
                    ? '自动启动 Gate Extra 并应用'
                    : 'Auto-start Gate Extra & apply'}
              </div>
            </div>
          </div>

          {applyError && (
            <InlineAlert variant="danger">
              <div className="font-medium mb-0.5">
                {isZh ? '应用失败，已自动回滚配置变更' : 'Apply failed — configuration rolled back'}
              </div>
              <div className="font-mono text-[11px]">{applyError}</div>
            </InlineAlert>
          )}
        </div>
      )}

      {/* Success Result */}
      {result && (
        <div className="space-y-3">
          <InlineAlert variant="success">
            {isZh
              ? '转发规则已创建并应用到 Gate Extra。'
              : 'Forwarding rule created and applied to Gate Extra.'}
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
              <div className="text-[var(--text-muted)]">{isZh ? '端口监听状态' : 'Listener Status'}</div>
              <div className="mt-1">
                <StatusDot
                  tone={result.listenerActive ? 'ok' : 'warn'}
                  label={
                    result.listenerActive
                      ? isZh
                        ? '监听中'
                        : 'Listening'
                      : isZh
                        ? '等待就绪'
                        : 'Pending'
                  }
                />
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '协议连通性验证' : 'Minecraft Protocol Check'}</div>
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
              <div className="text-[var(--text-muted)]">{isZh ? '热重载结果' : 'Reload Result'}</div>
              <div className="mt-0.5 text-[var(--text-primary)]">
                {result.gateAutoStarted
                  ? isZh
                    ? '已自动启动 Gate Extra'
                    : 'Auto-started Gate Extra'
                  : result.hotReloaded
                    ? isZh
                      ? `增量热重载（${result.unaffectedListeners.length} 个其他监听未受影响）`
                      : `Hot-reloaded (${result.unaffectedListeners.length} unaffected)`
                    : result.message}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">{isZh ? '转发目标' : 'Forward Target'}</div>
              <MonoText className="mt-0.5 block">
                {result.line.targetHost}:{result.line.targetPort}
              </MonoText>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};
