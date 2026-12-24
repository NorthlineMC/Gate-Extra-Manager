import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  PORT_ROLES,
  type ListenerSaveResponse,
  type ListenersState,
  type ListenerValidationResult,
  type NetworkDiagnosticReport,
  type PortConflictIssue,
  type PortRole,
  type PortSummaryItem,
  type ProxyLine,
  type ProxyLineInput,
  type ProxyLineMode,
} from '@gate-manager/shared';
import { ApiClientError } from '../lib/api';
import { listenersApi } from '../lib/listeners-api';
import { useI18n, type TranslationKey } from '../i18n';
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
  PanelHeader,
  PingBars,
  Skeleton,
  StatusDot,
  Switch,
  Td,
  Textarea,
  Th,
  UnderlineTabs,
  cn,
  type StatusTone,
} from '../components/ui/Primitives';
import { MinecraftText } from '../components/MinecraftText';
import { QuickForwardWizard } from '../components/QuickForwardWizard';
import { NetworkDiagnosticsModal } from '../components/NetworkDiagnosticsPanel';
import { RoutingPage } from './RoutingPage';

interface LineDraft {
  name: string;
  enabled: boolean;
  mode: ProxyLineMode;
  listenHost: string;
  listenPort: string;
  hosts: string[];
  domainInput: string;
  targetHost: string;
  targetPort: string;
  proxyProtocol: boolean;
  tcpShieldRealIP: boolean;
  modifyVirtualHost: boolean;
  hypixelOptimization: boolean;
  cachePingTTL: string;
  fallbackEnabled: boolean;
  fallbackMotd: string;
  fallbackVersionName: string;
}

function createDraft(line?: ProxyLine | null): LineDraft {
  if (!line) {
    return {
      name: '',
      enabled: true,
      mode: 'multi_port',
      listenHost: '0.0.0.0',
      listenPort: '25566',
      hosts: ['*'],
      domainInput: '',
      targetHost: '127.0.0.1',
      targetPort: '25571',
      proxyProtocol: false,
      tcpShieldRealIP: false,
      modifyVirtualHost: false,
      hypixelOptimization: false,
      cachePingTTL: '10s',
      fallbackEnabled: false,
      fallbackMotd: '§c服务器暂时离线\n§7请稍后重试',
      fallbackVersionName: 'Offline',
    };
  }
  return {
    name: line.name,
    enabled: line.enabled,
    mode: line.mode,
    listenHost: line.listenHost,
    listenPort: String(line.listenPort),
    hosts: line.hosts.length > 0 ? [...line.hosts] : line.mode === 'multi_port' ? ['*'] : [],
    domainInput: '',
    targetHost: line.targetHost,
    targetPort: String(line.targetPort),
    proxyProtocol: Boolean(line.proxyProtocol),
    tcpShieldRealIP: Boolean(line.tcpShieldRealIP),
    modifyVirtualHost: Boolean(line.modifyVirtualHost),
    hypixelOptimization: Boolean(line.hypixelOptimization),
    cachePingTTL: line.cachePingTTL ?? '10s',
    fallbackEnabled: Boolean(line.fallback),
    fallbackMotd: line.fallback?.motd ?? '§c服务器暂时离线\n§7请稍后重试',
    fallbackVersionName: line.fallback?.version?.name ?? 'Offline',
  };
}

function draftToLineInput(draft: LineDraft, id?: string): ProxyLineInput {
  const pendingDomain = draft.domainInput.trim();
  const hostsSet = [...draft.hosts];
  if (pendingDomain && !hostsSet.includes(pendingDomain)) {
    hostsSet.push(pendingDomain);
  }
  const normalizedHosts =
    hostsSet.length > 0 ? hostsSet : draft.mode === 'multi_port' ? ['*'] : [];

  return {
    ...(id ? { id } : {}),
    name: draft.name.trim(),
    enabled: draft.enabled,
    mode: draft.mode,
    listenHost: draft.listenHost.trim(),
    listenPort: Number(draft.listenPort),
    hosts: normalizedHosts,
    targetHost: draft.targetHost.trim(),
    targetPort: Number(draft.targetPort),
    proxyProtocol: draft.hypixelOptimization ? false : draft.proxyProtocol,
    tcpShieldRealIP: draft.hypixelOptimization ? false : draft.tcpShieldRealIP,
    modifyVirtualHost: draft.hypixelOptimization ? true : draft.modifyVirtualHost,
    hypixelOptimization: draft.hypixelOptimization,
    cachePingTTL: draft.cachePingTTL.trim() || '10s',
    fallback: draft.fallbackEnabled
      ? {
          motd: draft.fallbackMotd,
          version: {
            name: draft.fallbackVersionName.trim() || 'Offline',
            protocol: -1,
          },
          players: { online: 0, max: 0 },
        }
      : null,
  };
}

function runtimeStatusTone(status?: ProxyLine['runtimeStatus'], enabled?: boolean): StatusTone {
  if (!enabled || status === 'disabled') return 'neutral';
  if (status === 'active') return 'ok';
  if (status === 'error') return 'danger';
  return 'neutral';
}

function runtimeStatusKey(status?: ProxyLine['runtimeStatus'], enabled?: boolean): TranslationKey {
  if (!enabled || status === 'disabled') return 'listeners.status.disabled';
  if (status === 'active') return 'listeners.status.active';
  if (status === 'error') return 'listeners.status.error';
  return 'listeners.status.stopped';
}

function isHealthServiceItem(item: PortSummaryItem | null): boolean {
  return Boolean(item?.owner && /health\s*service/i.test(item.owner));
}

function localizePortOwner(
  owner: string | undefined,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  if (!owner) return '';
  const trimmed = owner.trim();
  if (trimmed === 'Gate Manager Web Panel') return t('listeners.owner.webPanel');
  if (trimmed === 'Gate Management API') return t('listeners.owner.gateApi');
  if (trimmed === 'Gate Health Service') return t('listeners.owner.healthService');
  if (trimmed === 'Gate Primary Proxy') return t('listeners.owner.primaryProxy');
  const classicMatch = /^Classic server:\s*(.+)$/i.exec(trimmed);
  if (classicMatch) {
    return t('listeners.owner.classicServer', { name: classicMatch[1].trim() });
  }
  const targetMatch = /^(.+)\s+target$/i.exec(trimmed);
  if (targetMatch) {
    return t('listeners.owner.targetSuffix', { name: targetMatch[1].trim() });
  }
  return trimmed;
}

function portRoleLabelKey(role: PortRole, item: PortSummaryItem | null = null): TranslationKey {
  if (isHealthServiceItem(item)) return 'listeners.portRole.health';
  switch (role) {
    case 'web_panel':
      return 'listeners.portRole.webPanel';
    case 'gate_api':
      return 'listeners.portRole.gateApi';
    case 'mc_proxy':
      return 'listeners.portRole.mcProxy';
    case 'target_server':
      return 'listeners.portRole.targetServer';
  }
}

function portRoleDescKey(role: PortRole, item: PortSummaryItem | null = null): TranslationKey {
  if (isHealthServiceItem(item)) return 'listeners.portRole.healthServiceDesc';
  switch (role) {
    case 'web_panel':
      return 'listeners.portRole.webPanelDesc';
    case 'gate_api':
      return 'listeners.portRole.gateApiDesc';
    case 'mc_proxy':
      return 'listeners.portRole.mcProxyDesc';
    case 'target_server':
      return 'listeners.portRole.targetServerDesc';
  }
}

const KNOWN_FORM_FIELDS = new Set([
  'name',
  'mode',
  'listenHost',
  'listenPort',
  'listen',
  'hosts',
  'domains',
  'targetHost',
  'targetPort',
  'target',
  'cachePingTTL',
]);

export function ListenersPage({ initialTab = 'forwarding' }: { initialTab?: 'forwarding' | 'advanced' } = {}) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const toast = useToast();
  const { refreshStatus, subscribeListenersChanged, subscribeServerHealth } = useAppState();
  const [sectionTab, setSectionTab] = useState<'forwarding' | 'advanced'>(initialTab);
  const [quickWizardOpen, setQuickWizardOpen] = useState(false);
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

  const [state, setState] = useState<ListenersState | null>(null);
  const [ports, setPorts] = useState<PortSummaryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Page-level validation & save result feedback
  const [validatingAll, setValidatingAll] = useState(false);
  const [pageValidation, setPageValidation] = useState<ListenerValidationResult | null>(null);
  const [saveResult, setSaveResult] = useState<ListenerSaveResponse | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Edit/Create modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingLine, setEditingLine] = useState<ProxyLine | null>(null);
  const [draft, setDraft] = useState<LineDraft>(() => createDraft());
  const [draftValidation, setDraftValidation] = useState<ListenerValidationResult | null>(null);
  const [validatingDraft, setValidatingDraft] = useState(false);
  const [savingLine, setSavingLine] = useState(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<ProxyLine | null>(null);
  const [deleting, setDeleting] = useState(false);

  const validateSeqRef = useRef(0);

  const loadData = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setRefreshing(true);
      try {
        const [listenersRes, portsRes] = await Promise.all([
          listenersApi.getListeners(showSpinner),
          listenersApi.getPorts().catch(() => null),
        ]);
        setState(listenersRes);
        setPorts(portsRes ?? listenersRes.portInventory ?? []);
      } catch (err) {
        toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t, toast],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    return subscribeListenersChanged((payload) => {
      if (payload.lines) {
        setState((prev) =>
          prev
            ? {
                ...prev,
                engine: payload.engine ?? prev.engine,
                lines: payload.lines ?? prev.lines,
              }
            : prev,
        );
      } else {
        void loadData(false);
      }
    });
  }, [subscribeListenersChanged, loadData]);

  useEffect(() => {
    return subscribeServerHealth(({ address, health }) => {
      setState((prev) => {
        if (!prev) return prev;
        let changed = false;
        const nextLines = prev.lines.map((line) => {
          const targetAddr = `${line.targetHost}:${line.targetPort}`;
          if (targetAddr === address) {
            changed = true;
            return { ...line, targetHealth: health };
          }
          return line;
        });
        return changed ? { ...prev, lines: nextLines } : prev;
      });
    });
  }, [subscribeServerHealth]);

  // Group lines sharing the same listen host:port adjacently while preserving order within groups
  const { sortedLines, listenKeyCounts } = useMemo(() => {
    const raw = state?.lines ?? [];
    const counts = new Map<string, number>();
    for (const line of raw) {
      const k = `${line.listenHost.toLowerCase()}:${line.listenPort}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const orderedKeys: string[] = [];
    const grouped = new Map<string, ProxyLine[]>();
    for (const line of raw) {
      const k = `${line.listenHost.toLowerCase()}:${line.listenPort}`;
      if (!grouped.has(k)) {
        orderedKeys.push(k);
        grouped.set(k, []);
      }
      grouped.get(k)!.push(line);
    }
    const flattened: ProxyLine[] = [];
    for (const k of orderedKeys) {
      flattened.push(...(grouped.get(k) ?? []));
    }
    return { sortedLines: flattened, listenKeyCounts: counts };
  }, [state?.lines]);

  // Validate draft live (debounced when modal open)
  const runDraftValidation = useCallback(
    async (currentDraft: LineDraft, excludeId?: string): Promise<ListenerValidationResult | null> => {
      const seq = ++validateSeqRef.current;
      setValidatingDraft(true);
      try {
        const input = draftToLineInput(currentDraft, excludeId);
        const res = await listenersApi.validateListeners({
          line: input,
          ...(excludeId ? { excludeLineId: excludeId } : {}),
        });
        if (seq === validateSeqRef.current) {
          setDraftValidation(res);
          if (res.portInventory?.length) {
            setPorts(res.portInventory);
          }
        }
        return res;
      } catch (err) {
        if (seq === validateSeqRef.current && err instanceof ApiClientError) {
          setDraftValidation({
            valid: false,
            issues: [
              {
                severity: 'error',
                code: err.code,
                field: 'general',
                message: err.message,
              },
            ],
            portInventory: ports,
          });
        }
        return null;
      } finally {
        if (seq === validateSeqRef.current) {
          setValidatingDraft(false);
        }
      }
    },
    [ports],
  );

  useEffect(() => {
    if (!modalOpen) return;
    // Skip noisy auto-validation before the user enters a name on a fresh create modal
    if (!editingLine && !draft.name.trim() && draft.listenPort === '25566') {
      return;
    }
    const timer = window.setTimeout(() => {
      void runDraftValidation(draft, editingLine?.id);
    }, 360);
    return () => window.clearTimeout(timer);
  }, [modalOpen, draft, editingLine, runDraftValidation]);

  const openAddModal = () => {
    setEditingLine(null);
    setDraft(createDraft(null));
    setDraftValidation(null);
    setModalOpen(true);
  };

  const openEditModal = (line: ProxyLine) => {
    setEditingLine(line);
    setDraft(createDraft(line));
    setDraftValidation(null);
    setModalOpen(true);
  };

  const handleValidateAll = async () => {
    setValidatingAll(true);
    try {
      const res = await listenersApi.validateListeners({
        lines: (state?.lines ?? []).map((l) => ({
          id: l.id,
          name: l.name,
          enabled: l.enabled,
          mode: l.mode,
          listenHost: l.listenHost,
          listenPort: l.listenPort,
          hosts: l.hosts,
          targetHost: l.targetHost,
          targetPort: l.targetPort,
          strategy: l.strategy,
          proxyProtocol: l.proxyProtocol,
          tcpShieldRealIP: l.tcpShieldRealIP,
          modifyVirtualHost: l.modifyVirtualHost,
          cachePingTTL: l.cachePingTTL,
          fallback: l.fallback,
        })),
      });
      setPageValidation(res);
      if (res.portInventory?.length) setPorts(res.portInventory);
      const errCount = res.issues.filter((i) => i.severity === 'error').length;
      if (res.valid && errCount === 0) {
        toast.success(t('listeners.validation.passed'));
      } else {
        toast.warn(t('listeners.validation.failed', { count: errCount }));
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setValidatingAll(false);
    }
  };

  const handleAddDomainTag = (rawValue?: string) => {
    const raw = (rawValue ?? draft.domainInput).trim();
    if (!raw) return;
    const parts = raw
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    setDraft((prev) => {
      const next = [...prev.hosts];
      for (const p of parts) {
        if (!next.includes(p)) next.push(p);
      }
      return { ...prev, hosts: next, domainInput: '' };
    });
  };

  const handleRemoveDomainTag = (tag: string) => {
    setDraft((prev) => ({
      ...prev,
      hosts: prev.hosts.filter((h) => h !== tag),
    }));
  };

  const handleSaveLine = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = await runDraftValidation(draft, editingLine?.id);
    if (validation && !validation.valid) {
      const errCount = validation.issues.filter((i) => i.severity === 'error').length;
      toast.warn(t('listeners.validation.failed', { count: errCount || 1 }));
      return;
    }

    setSavingLine(true);
    try {
      const input = draftToLineInput(draft, editingLine?.id);
      const res = editingLine
        ? await listenersApi.updateListener(editingLine.id, input)
        : await listenersApi.createListener(input);

      setModalOpen(false);
      setSaveResult(res);
      setPageValidation(null);

      if (res.restartRequired) {
        toast.warn(t('listeners.result.restartRequired'));
      } else if (res.hotReloaded) {
        toast.success(t('listeners.result.hotReloaded'));
      } else {
        toast.success(t('toast.saved'));
      }

      await Promise.all([loadData(false), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSavingLine(false);
    }
  };

  const handleToggleLine = async (line: ProxyLine, nextEnabled: boolean) => {
    setTogglingId(line.id);
    try {
      const res = nextEnabled
        ? await listenersApi.enableListener(line.id)
        : await listenersApi.disableListener(line.id);
      setSaveResult(res);
      if (res.restartRequired) {
        toast.warn(t('listeners.result.restartRequired'));
      } else if (res.hotReloaded) {
        toast.success(t('listeners.result.hotReloaded'));
      } else {
        toast.success(t('listeners.result.toggled'));
      }
      await Promise.all([loadData(false), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteLine = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await listenersApi.deleteListener(deleteTarget.id);
      setDeleteTarget(null);
      setSaveResult(res);
      toast.success(
        res.hotReloaded ? t('listeners.result.hotReloaded') : t('listeners.result.deleted'),
      );
      await Promise.all([loadData(false), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  // Helpers to pull inline field issues from live validation
  const draftIssues = draftValidation?.issues ?? [];
  const getFieldIssues = (fields: string[]): PortConflictIssue[] =>
    draftIssues.filter((i) => fields.includes(i.field));

  const getFieldError = (fields: string[]): string | undefined => {
    const errs = getFieldIssues(fields).filter((i) => i.severity === 'error');
    return errs.length > 0 ? errs.map((i) => i.message).join('；') : undefined;
  };

  const getFieldWarnings = (fields: string[]): PortConflictIssue[] =>
    getFieldIssues(fields).filter((i) => i.severity === 'warn');

  const unmappedIssues = draftIssues.filter((i) => !KNOWN_FORM_FIELDS.has(i.field));
  const draftErrorCount = draftIssues.filter((i) => i.severity === 'error').length;
  const draftWarnCount = draftIssues.filter((i) => i.severity === 'warn').length;

  const engineLabel = useMemo(() => {
    if (!state) return '—';
    if (state.engine === 'gate_extra') return t('listeners.engine.gateExtra');
    if (state.engine === 'multi_instance') return t('listeners.engine.multiInstance');
    return state.engineDetail || state.engine;
  }, [state, t]);

  // Build Port Inventory rows ensuring all 4 port roles are clearly represented
  const portTableRows = useMemo(() => {
    const byRole = new Map<PortRole, PortSummaryItem[]>();
    for (const role of PORT_ROLES) {
      byRole.set(role, []);
    }
    for (const item of ports) {
      const list = byRole.get(item.role);
      if (list) list.push(item);
    }

    const rows: Array<{ role: PortRole; item: PortSummaryItem | null }> = [];
    for (const role of PORT_ROLES) {
      const items = byRole.get(role) ?? [];
      if (items.length === 0) {
        rows.push({ role, item: null });
      } else {
        for (const item of items) {
          rows.push({ role, item });
        }
      }
    }
    return rows;
  }, [ports]);

  return (
    <div className="space-y-4">
      <UnderlineTabs
        activeId={sectionTab}
        onChange={(id) => setSectionTab(id as 'forwarding' | 'advanced')}
        tabs={[
          {
            id: 'forwarding',
            label: isZh ? '端口转发' : 'Port Forwarding',
            count: state?.lines.length,
          },
          {
            id: 'advanced',
            label: isZh ? '高级路由（经典 / 轻量）' : 'Advanced Routing',
          },
        ]}
      />

      {sectionTab === 'advanced' ? (
        <RoutingPage />
      ) : (
        <>
          {/* Header with engine as plain text & consistent right-aligned toolbar actions */}
          <PageHeader
            title={isZh ? '端口转发' : 'Port Forwarding'}
            meta={
              state ? (
                <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>
                    {t('listeners.engineLabel')}:{' '}
                    <strong className="font-medium text-[var(--text-primary)]">
                      {engineLabel}
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {state.hotReloadSupported
                      ? t('listeners.hotReloadSupported')
                      : t('listeners.hotReloadUnsupported')}
                  </span>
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
                  {isZh ? '创建转发' : 'Create Forward'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={refreshing}
                  onClick={() => void loadData(true)}
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              {t('action.refresh')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              loading={validatingAll}
              onClick={() => void handleValidateAll()}
              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
            >
              {validatingAll ? t('listeners.action.validating') : t('listeners.action.validate')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={openAddModal}
              leftIcon={<Plus className="h-3.5 w-3.5" />}
            >
              {t('listeners.action.add')}
            </Button>
          </>
        }
      />

      {/* Post-save Hot Reload Result */}
      {saveResult && (
        <InlineAlert
          compact
          variant={saveResult.restartRequired ? 'warn' : 'ok'}
          onDismiss={() => setSaveResult(null)}
          title={
            saveResult.restartRequired
              ? t('listeners.result.restartRequired')
              : saveResult.hotReloaded
                ? t('listeners.result.hotReloaded')
                : saveResult.message || t('toast.saved')
          }
        >
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
            {saveResult.affectedListeners.length > 0 && (
              <span>
                {t('listeners.result.affected', {
                  list: saveResult.affectedListeners.join(', '),
                })}
              </span>
            )}
            <span>
              {t('listeners.result.unaffected', {
                count: saveResult.unaffectedListeners.length,
              })}
            </span>
            {saveResult.unaffectedListeners.length > 0 && (
              <MonoText muted size="xs">
                ({saveResult.unaffectedListeners.join(', ')})
              </MonoText>
            )}
          </div>
        </InlineAlert>
      )}

      {/* Toolbar Validation Result */}
      {pageValidation && (
        <InlineAlert
          compact
          variant={
            !pageValidation.valid
              ? 'danger'
              : pageValidation.issues.length > 0
                ? 'warn'
                : 'ok'
          }
          onDismiss={() => setPageValidation(null)}
          title={
            !pageValidation.valid
              ? t('listeners.validation.failed', {
                  count: pageValidation.issues.filter((i) => i.severity === 'error').length,
                })
              : pageValidation.issues.length > 0
                ? t('listeners.validation.warnings', {
                    count: pageValidation.issues.length,
                  })
                : t('listeners.validation.passed')
          }
        >
          {pageValidation.issues.length > 0 && (
            <ul className="m-0 mt-1 list-disc space-y-0.5 pl-4 text-[12px]">
              {pageValidation.issues.map((issue, idx) => (
                <li
                  key={`${issue.code}_${issue.field}_${idx}`}
                  className={
                    issue.severity === 'error'
                      ? 'text-[var(--status-danger)]'
                      : 'text-[var(--status-warn)]'
                  }
                >
                  <MonoText size="xs" muted className="mr-1.5">
                    [{issue.field}]
                  </MonoText>
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </InlineAlert>
      )}

      {/* Lines Table */}
      <Panel padding="none">
        {loading ? (
          <div className="space-y-2.5 p-4">
            <Skeleton height={28} />
            <Skeleton height={28} />
            <Skeleton height={28} />
          </div>
        ) : sortedLines.length > 0 ? (
          <DataTable>
            <thead>
              <tr>
                <Th>{t('routing.colStatus')}</Th>
                <Th>{t('listeners.field.name')}</Th>
                <Th>{t('listeners.field.mode')}</Th>
                <Th>{t('listeners.field.listenEndpoint')}</Th>
                <Th>{t('listeners.field.domains')}</Th>
                <Th>{t('listeners.field.targetEndpoint')}</Th>
                <Th>{t('listeners.field.targetHealth')}</Th>
                <Th align="center">{t('listeners.field.enabled')}</Th>
                <Th align="right">{t('routing.colActions')}</Th>
              </tr>
            </thead>
            <tbody>
              {sortedLines.map((line) => {
                const listenKey = `${line.listenHost.toLowerCase()}:${line.listenPort}`;
                const sharedCount = listenKeyCounts.get(listenKey) ?? 1;
                const isShared = sharedCount > 1;
                const health = line.targetHealth;

                return (
                  <tr key={line.id}>
                    <Td
                      nowrap
                      className={cn(isShared && 'border-l-2 border-l-[var(--accent)]')}
                    >
                      <div className="flex flex-col gap-0.5">
                        <StatusDot
                          tone={runtimeStatusTone(line.runtimeStatus, line.enabled)}
                          label={t(runtimeStatusKey(line.runtimeStatus, line.enabled))}
                        />
                        {line.runtimeError && (
                          <span
                            className="max-w-[160px] truncate text-[11px] text-[var(--status-danger)]"
                            title={line.runtimeError}
                          >
                            {line.runtimeError}
                          </span>
                        )}
                      </div>
                    </Td>
                    <Td nowrap>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--text-primary)]">
                          {line.name}
                        </span>
                        {isShared && (
                          <Badge variant="accent" mono>
                            {t('listeners.sharedPortBadge', { port: line.listenPort })}
                          </Badge>
                        )}
                      </div>
                    </Td>
                    <Td muted nowrap>
                      {line.mode === 'multi_domain'
                        ? t('listeners.mode.multiDomain')
                        : t('listeners.mode.multiPort')}
                    </Td>
                    <Td mono nowrap>
                      {line.listenHost}:{line.listenPort}
                    </Td>
                    <Td mono>
                      <div className="flex flex-wrap gap-1">
                        {(line.hosts.length > 0 ? line.hosts : ['*']).map((h) => (
                          <span
                            key={h}
                            className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[12px]"
                          >
                            {h}
                          </span>
                        ))}
                      </div>
                    </Td>
                    <Td mono muted nowrap>
                      {line.targetHost}:{line.targetPort}
                    </Td>
                    <Td nowrap>
                      <div className="flex items-center gap-2">
                        <PingBars
                          status={health?.status}
                          latencyMs={
                            health && (health.status === 'online' || health.status === 'degraded')
                              ? health.latencyMs
                              : null
                          }
                        />
                        {typeof line.activeConnections === 'number' && (
                          <MonoText muted size="xs" title={t('listeners.colConnections')}>
                            · {line.activeConnections}
                          </MonoText>
                        )}
                      </div>
                    </Td>
                    <Td align="center" nowrap>
                      <Switch
                        checked={line.enabled}
                        disabled={togglingId === line.id}
                        onChange={(next) => void handleToggleLine(line, next)}
                      />
                    </Td>
                    <Td align="right" nowrap>
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => void openLineDiagnostics(line)}
                        >
                          {isZh ? '诊断' : 'Diagnose'}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => openEditModal(line)}
                          title={t('listeners.action.edit')}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                          onClick={() => setDeleteTarget(line)}
                          title={t('listeners.action.delete')}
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
            title={t('listeners.empty')}
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={openAddModal}
                leftIcon={<Plus className="h-3.5 w-3.5" />}
              >
                {t('listeners.action.add')}
              </Button>
            }
          />
        )}
      </Panel>

      {/* Port Inventory / 端口说明 Table distinguishing all 4 port roles */}
      <Panel padding="none">
        <PanelHeader title={t('listeners.portInventoryTitle')} />
        <DataTable>
          <thead>
            <tr>
              <Th>{t('listeners.colPortRole')}</Th>
              <Th>{t('listeners.colPortAddress')}</Th>
              <Th>{t('listeners.colPortStatus')}</Th>
              <Th>{t('listeners.colPortExposure')}</Th>
              <Th>{t('listeners.colPortNote')}</Th>
            </tr>
          </thead>
          <tbody>
            {portTableRows.map(({ role, item }, idx) => {
              const isHealth = isHealthServiceItem(item);
              const ownerLabel = localizePortOwner(item?.owner, t);
              return (
                <tr key={`${role}_${item?.bind ?? 'empty'}_${idx}`}>
                  <Td nowrap>
                    <Badge variant={role === 'gate_api' && !isHealth ? 'accent' : 'neutral'}>
                      {t(portRoleLabelKey(role, item))}
                    </Badge>
                  </Td>
                  <Td mono nowrap>
                    {item ? item.bind : <span className="text-[var(--text-muted)]">—</span>}
                  </Td>
                  <Td nowrap>
                    {item ? (
                      <StatusDot
                        size="sm"
                        tone={item.inUse ? 'ok' : 'neutral'}
                        label={
                          item.inUse
                            ? t('listeners.portStatusActive')
                            : t('listeners.portStatusIdle')
                        }
                      />
                    ) : (
                      <span className="text-[var(--text-muted)]">—</span>
                    )}
                  </Td>
                  <Td nowrap>
                    {item ? (
                      item.publicExposed ? (
                        <span
                          className={cn(
                            'text-[12px]',
                            role === 'gate_api'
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
                      )
                    ) : (
                      <span className="text-[var(--text-muted)]">—</span>
                    )}
                  </Td>
                  <Td muted>
                    <div className="flex flex-wrap items-center gap-x-2 text-[12px]">
                      <span>
                        {ownerLabel ? `${ownerLabel} · ` : ''}
                        {t(portRoleDescKey(role, item))}
                      </span>
                      {role === 'gate_api' && !isHealth && item?.publicExposed && (
                        <span className="text-[var(--status-warn)]">
                          ({t('listeners.validation.gateApiPublicWarn')})
                        </span>
                      )}
                    </div>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      </Panel>

      {/* Add / Edit Listener Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingLine ? t('listeners.action.edit') : t('listeners.action.add')}
        size="lg"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-[12px]">
              {validatingDraft ? (
                <StatusDot tone="accent" pulse label={t('listeners.action.validating')} />
              ) : draftValidation ? (
                draftErrorCount > 0 ? (
                  <StatusDot
                    tone="danger"
                    label={t('listeners.validation.failed', { count: draftErrorCount })}
                  />
                ) : draftWarnCount > 0 ? (
                  <StatusDot
                    tone="warn"
                    label={t('listeners.validation.warnings', { count: draftWarnCount })}
                  />
                ) : (
                  <StatusDot tone="ok" label={t('listeners.validation.passed')} />
                )
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={() => setModalOpen(false)}>
                {t('action.cancel')}
              </Button>
              <Button
                variant="secondary"
                loading={validatingDraft}
                onClick={() => void runDraftValidation(draft, editingLine?.id)}
              >
                {t('listeners.action.validate')}
              </Button>
              <Button
                variant="primary"
                loading={savingLine}
                disabled={savingLine || draftErrorCount > 0}
                onClick={(e) => void handleSaveLine(e)}
              >
                {savingLine ? t('listeners.action.saving') : t('listeners.action.save')}
              </Button>
            </div>
          </div>
        }
      >
        <form onSubmit={handleSaveLine} className="space-y-3">
          {/* General / unmapped validation issues */}
          {unmappedIssues.length > 0 && (
            <InlineAlert
              compact
              variant={unmappedIssues.some((i) => i.severity === 'error') ? 'danger' : 'warn'}
            >
              <ul className="m-0 list-disc space-y-0.5 pl-4 text-[12px]">
                {unmappedIssues.map((issue, idx) => (
                  <li key={`${issue.code}_${idx}`}>{issue.message}</li>
                ))}
              </ul>
            </InlineAlert>
          )}

          {/* Name & Enabled */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <FormRow
              layout="top"
              required
              label={t('listeners.field.name')}
              error={getFieldError(['name'])}
              className="sm:col-span-9"
            >
              <Input
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder={t('listeners.field.namePlaceholder')}
                required
              />
            </FormRow>
            <FormRow
              layout="top"
              label={t('listeners.field.enabled')}
              className="sm:col-span-3"
            >
              <div className="flex h-8 items-center">
                <Switch
                  checked={draft.enabled}
                  onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))}
                />
              </div>
            </FormRow>
          </div>

          {/* Forwarding Mode */}
          <FormRow
            layout="top"
            required
            label={t('listeners.field.mode')}
            error={getFieldError(['mode'])}
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(['multi_port', 'multi_domain'] as const).map((m) => {
                const selected = draft.mode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        mode: m,
                        hosts:
                          m === 'multi_port'
                            ? d.hosts.length === 0
                              ? ['*']
                              : d.hosts
                            : d.hosts.filter((h) => h !== '*'),
                      }))
                    }
                    className={cn(
                      'rounded-[4px] border px-3 py-2 text-left transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      selected
                        ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-inset)] hover:border-[var(--border-strong)]',
                    )}
                  >
                    <div
                      className={cn(
                        'text-[13px] font-medium',
                        selected ? 'text-[var(--accent-fg)]' : 'text-[var(--text-primary)]',
                      )}
                    >
                      {m === 'multi_port'
                        ? t('listeners.mode.multiPort')
                        : t('listeners.mode.multiDomain')}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      {m === 'multi_port'
                        ? t('listeners.mode.multiPortDesc')
                        : t('listeners.mode.multiDomainDesc')}
                    </div>
                  </button>
                );
              })}
            </div>
          </FormRow>

          {/* Listen Host & Port */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <FormRow
              layout="top"
              required
              label={t('listeners.field.listenAddress')}
              error={getFieldError(['listenHost', 'listen'])}
              className="sm:col-span-8"
            >
              <Input
                mono
                value={draft.listenHost}
                onChange={(e) => setDraft((d) => ({ ...d, listenHost: e.target.value }))}
                placeholder="0.0.0.0"
                required
              />
              {getFieldWarnings(['listenHost', 'listen']).map((w, i) => (
                <p key={i} className="m-0 mt-1 text-[12px] text-[var(--status-warn)]">
                  {w.message}
                </p>
              ))}
            </FormRow>
            <FormRow
              layout="top"
              required
              label={t('listeners.field.listenPort')}
              error={getFieldError(['listenPort'])}
              className="sm:col-span-4"
            >
              <Input
                mono
                type="number"
                min={1}
                max={65535}
                value={draft.listenPort}
                onChange={(e) => setDraft((d) => ({ ...d, listenPort: e.target.value }))}
                placeholder="25566"
                required
              />
              {getFieldWarnings(['listenPort']).map((w, i) => (
                <p key={i} className="m-0 mt-1 text-[12px] text-[var(--status-warn)]">
                  {w.message}
                </p>
              ))}
            </FormRow>
          </div>

          {/* Domains Tags Input */}
          <FormRow
            layout="top"
            required={draft.mode === 'multi_domain'}
            label={t('listeners.field.domains')}
            hint={t('listeners.field.domainsHint')}
            error={getFieldError(['hosts', 'domains'])}
          >
            <div className="space-y-2">
              {draft.hosts.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {draft.hosts.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[12px] text-[var(--text-primary)]"
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveDomainTag(tag)}
                        aria-label={`Remove ${tag}`}
                        className="inline-flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex gap-2">
                <Input
                  mono
                  value={draft.domainInput}
                  onChange={(e) => setDraft((d) => ({ ...d, domainInput: e.target.value }))}
                  placeholder={t('listeners.field.domainsPlaceholder')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      handleAddDomainTag();
                    }
                  }}
                />
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => handleAddDomainTag()}
                >
                  {t('listeners.field.domainAdd')}
                </Button>
                {!draft.hosts.includes('*') && (
                  <Button
                    variant="outline"
                    size="md"
                    onClick={() => handleAddDomainTag('*')}
                    title="*"
                  >
                    *
                  </Button>
                )}
              </div>
              {getFieldWarnings(['hosts', 'domains']).map((w, i) => (
                <p key={i} className="m-0 text-[12px] text-[var(--status-warn)]">
                  {w.message}
                </p>
              ))}
            </div>
          </FormRow>

          {/* Target Host & Port */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <FormRow
              layout="top"
              required
              label={t('listeners.field.targetAddress')}
              error={getFieldError(['targetHost', 'target'])}
              className="sm:col-span-8"
            >
              <Input
                mono
                value={draft.targetHost}
                onChange={(e) => setDraft((d) => ({ ...d, targetHost: e.target.value }))}
                placeholder="127.0.0.1"
                required
              />
            </FormRow>
            <FormRow
              layout="top"
              required
              label={t('listeners.field.targetPort')}
              error={getFieldError(['targetPort'])}
              className="sm:col-span-4"
            >
              <Input
                mono
                type="number"
                min={1}
                max={65535}
                value={draft.targetPort}
                onChange={(e) => setDraft((d) => ({ ...d, targetPort: e.target.value }))}
                placeholder="25571"
                required
              />
            </FormRow>
          </div>

          {/* Advanced Protocol Options */}
          <div className="space-y-3 border-t border-[var(--border-muted)] pt-3">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              {t('listeners.field.advanced')}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Switch
                checked={draft.hypixelOptimization}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    hypixelOptimization: v,
                    ...(v
                      ? {
                          modifyVirtualHost: true,
                          proxyProtocol: false,
                          tcpShieldRealIP: false,
                        }
                      : {}),
                  }))
                }
                label={isZh ? 'Hypixel 优化 (重写握手与 SRV)' : 'Hypixel Optimization (Handshake + SRV)'}
              />
              <Switch
                checked={draft.hypixelOptimization ? false : draft.proxyProtocol}
                disabled={draft.hypixelOptimization}
                onChange={(v) => setDraft((d) => ({ ...d, proxyProtocol: v }))}
                label={t('listeners.field.proxyProtocol')}
              />
              <Switch
                checked={draft.hypixelOptimization ? false : draft.tcpShieldRealIP}
                disabled={draft.hypixelOptimization}
                onChange={(v) => setDraft((d) => ({ ...d, tcpShieldRealIP: v }))}
                label={t('listeners.field.tcpShield')}
              />
              <Switch
                checked={draft.hypixelOptimization ? true : draft.modifyVirtualHost}
                disabled={draft.hypixelOptimization}
                onChange={(v) => setDraft((d) => ({ ...d, modifyVirtualHost: v }))}
                label={t('listeners.field.modifyVirtualHost')}
              />
              <FormRow
                layout="left"
                labelWidth="sm"
                label={t('listeners.field.cachePingTTL')}
                error={getFieldError(['cachePingTTL'])}
              >
                <Input
                  mono
                  inputSize="sm"
                  value={draft.cachePingTTL}
                  onChange={(e) => setDraft((d) => ({ ...d, cachePingTTL: e.target.value }))}
                  placeholder="10s"
                />
              </FormRow>
            </div>
          </div>

          {/* Optional Fallback MOTD */}
          <div className="space-y-3 border-t border-[var(--border-muted)] pt-3">
            <Switch
              checked={draft.fallbackEnabled}
              onChange={(v) => setDraft((d) => ({ ...d, fallbackEnabled: v }))}
              label={t('listeners.field.fallbackEnable')}
            />

            {draft.fallbackEnabled && (
              <div className="space-y-3 border-t border-[var(--border-muted)] pt-3">
                <FormRow layout="top" label={t('listeners.field.fallbackMotd')}>
                  <Textarea
                    mono
                    rows={2}
                    value={draft.fallbackMotd}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, fallbackMotd: e.target.value }))
                    }
                  />
                  <div className="mt-2 rounded-[4px] border border-[var(--border-default)] bg-[#141114] p-2">
                    <MinecraftText
                      text={draft.fallbackMotd}
                      maxLines={2}
                      className="text-xs"
                    />
                  </div>
                </FormRow>
                <FormRow layout="top" label={t('listeners.field.fallbackVersion')}>
                  <Input
                    value={draft.fallbackVersionName}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, fallbackVersionName: e.target.value }))
                    }
                    placeholder="Offline"
                  />
                </FormRow>
              </div>
            )}
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteLine}
        danger
        loading={deleting}
        title={t('listeners.confirmDeleteTitle')}
        description={t('listeners.confirmDeleteDesc', {
          name: deleteTarget?.name ?? '',
        })}
        confirmLabel={t('listeners.action.delete')}
        cancelLabel={t('action.cancel')}
      />

      <QuickForwardWizard
        open={quickWizardOpen}
        onClose={() => setQuickWizardOpen(false)}
        onCreated={() => {
          void loadData(true);
          void refreshStatus();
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
        </>
      )}
    </div>
  );
}
