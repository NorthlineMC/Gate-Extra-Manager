import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_HEALTH_SERVICE_BIND,
  DEFAULT_MANAGER_PORT,
  DEFAULT_TRUSTED_PROXIES,
  FORWARDING_MODES,
  SECRET_UNCHANGED_SENTINEL,
  isLoopbackHost,
  parseHostPort,
  type BinaryInfo,
  type ForwardingMode,
  type GateSettings,
  type InstallKernelTarget,
  type KernelInventoryResponse,
  type ManagerSettings,
  type ProxyKernelType,
  type RuntimeMode,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import { cn, copyToClipboard, formatDateTime, generateRandomSecret } from '../lib/cn';
import { useI18n, type TranslationKey } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import { useAuth } from '../context/AuthContext';
import {
  Button,
  DataTable,
  FormRow,
  InlineAlert,
  Input,
  KeyValueGrid,
  MonoText,
  Panel,
  PanelHeader,
  SectionHeader,
  Select,
  StatusDot,
  Switch,
  Td,
  Textarea,
  Th,
} from '../components/ui/Primitives';
import { SecurityAuditPanel } from '../components/SecurityAuditPanel';

type SettingsTab =
  | 'core'
  | 'forwarding'
  | 'limits'
  | 'connect'
  | 'integrations'
  | 'manager'
  | 'security'
  | 'audit';

const TABS: Array<{ id: SettingsTab; labelKey: TranslationKey }> = [
  { id: 'core', labelKey: 'settings.tab.core' },
  { id: 'forwarding', labelKey: 'settings.tab.forwarding' },
  { id: 'limits', labelKey: 'settings.tab.limits' },
  { id: 'connect', labelKey: 'settings.tab.connect' },
  { id: 'integrations', labelKey: 'settings.tab.integrations' },
  { id: 'manager', labelKey: 'settings.tab.manager' },
  { id: 'security', labelKey: 'settings.tab.security' },
  { id: 'audit', labelKey: 'settings.tab.audit' },
];

function isBindPublic(bind: string | null | undefined): boolean {
  const trimmed = (bind ?? '').trim();
  if (!trimmed) return false;
  const cleaned = trimmed.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const parsed = parseHostPort(cleaned);
  if (!parsed) return false;
  return !isLoopbackHost(parsed.host);
}

export const SettingsPage: React.FC = () => {
  const { locale, t } = useI18n();
  const toast = useToast();
  const { status, refreshStatus } = useAppState();
  const { user, expiresAt, setupStatus, changePassword, logout } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get('tab') as SettingsTab | null;
  const activeTab: SettingsTab =
    tabParam && TABS.some((x) => x.id === tabParam) ? tabParam : 'core';

  const setActiveTab = (tab: SettingsTab) => {
    setSearchParams({ tab }, { replace: true });
  };

  const [gate, setGate] = useState<GateSettings | null>(null);
  const [manager, setManager] = useState<ManagerSettings | null>(null);
  const [liteEnabled, setLiteEnabled] = useState(false);
  const [loading, setLoading] = useState(true);

  const [gateDirty, setGateDirty] = useState(false);
  const [managerDirty, setManagerDirty] = useState(false);
  const [savingGate, setSavingGate] = useState(false);
  const [savingManager, setSavingManager] = useState(false);

  // Forwarding secret UX
  const [showVelSecret, setShowVelSecret] = useState(false);
  const [showBgSecret, setShowBgSecret] = useState(false);
  const [trustedProxiesText, setTrustedProxiesText] = useState('');

  // Connect advanced collapse
  const [connectAdvancedOpen, setConnectAdvancedOpen] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  // Manager binary detection / installation / external API test
  const [extraArgsText, setExtraArgsText] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [binaryInfo, setBinaryInfo] = useState<BinaryInfo | null>(null);
  const [kernelInventory, setKernelInventory] = useState<KernelInventoryResponse | null>(null);
  const [switchingKernel, setSwitchingKernel] = useState<ProxyKernelType | null>(null);
  const [installKernel, setInstallKernel] = useState<InstallKernelTarget>('both');
  const [installBuildFromSource, setInstallBuildFromSource] = useState(false);
  const [installVersion, setInstallVersion] = useState('latest');
  const [installing, setInstalling] = useState(false);
  const [testingExternal, setTestingExternal] = useState(false);

  // Security / Account tab
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [gateRes, mgrRes, routingRes, kernelsRes] = await Promise.all([
        api.getGateSettings(),
        api.getManagerSettings(),
        api.getRouting().catch(() => null),
        api.getKernels().catch(() => null),
      ]);
      setGate(gateRes);
      setTrustedProxiesText((gateRes.forwarding.proxyProtocolTrustedProxies ?? []).join('\n'));
      setManager(mgrRes);
      setKernelInventory(kernelsRes);
      setExtraArgsText((mgrRes.extraArgs ?? []).join(' '));
      if (routingRes) setLiteEnabled(routingRes.liteEnabled);
      setGateDirty(false);
      setManagerDirty(false);

      if (mgrRes.runtimeMode === 'managed') {
        api
          .detectBinary({ binaryPath: mgrRes.gateBinaryPath || undefined })
          .then((info) => setBinaryInfo(info))
          .catch(() => {
            // ignore background detection error
          });
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updateGate = (updater: (prev: GateSettings) => GateSettings) => {
    setGate((prev) => (prev ? updater(prev) : prev));
    setGateDirty(true);
  };

  const updateManager = (updater: (prev: ManagerSettings) => ManagerSettings) => {
    setManager((prev) => (prev ? updater(prev) : prev));
    setManagerDirty(true);
  };

  const handleSaveGate = useCallback(
    async (reload: boolean) => {
      if (!gate) return;
      setSavingGate(true);
      try {
        const trustedList = trustedProxiesText
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean);

        const payload = {
          ...gate,
          forwarding: {
            ...gate.forwarding,
            proxyProtocolTrustedProxies: trustedList,
          },
          reload,
        };

        const res = await api.updateGateSettings(payload);
        setGate(res);
        setTrustedProxiesText((res.forwarding.proxyProtocolTrustedProxies ?? []).join('\n'));
        setGateDirty(false);

        if (res.restartRequired) {
          toast.warn(t('toast.savedRestartNeeded'));
        } else if (res.reloaded || (reload && res.hotReloadable)) {
          toast.success(t('toast.savedAndReloaded'));
        } else {
          toast.success(t('toast.saved'));
        }
        await refreshStatus();
      } catch (err) {
        toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
      } finally {
        setSavingGate(false);
      }
    },
    [gate, trustedProxiesText, refreshStatus, t, toast],
  );

  const handleSaveManager = useCallback(async () => {
    if (!manager) return;
    setSavingManager(true);
    try {
      const extraArgs = extraArgsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await api.updateManagerSettings({
        runtimeMode: manager.runtimeMode,
        externalApiBind: manager.externalApiBind.trim(),
        gateBinaryPath: manager.gateBinaryPath,
        configPath: manager.configPath,
        workingDir: manager.workingDir,
        extraArgs,
        autoStart: manager.autoStart,
        autoRestart: manager.autoRestart,
        restartDelayMs: manager.restartDelayMs,
        slpProbeIntervalSec: manager.slpProbeIntervalSec,
        maxBackups: manager.maxBackups,
        panelApiTokenEnabled: manager.panelApiTokenEnabled,
      });
      setManager(res);
      setExtraArgsText((res.extraArgs ?? []).join(' '));
      setManagerDirty(false);
      toast.success(t('toast.saved'));
      await refreshStatus();
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSavingManager(false);
    }
  }, [manager, extraArgsText, refreshStatus, t, toast]);

  // Ctrl+S shortcut for Gate and Manager tabs
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (activeTab === 'security') return;
        e.preventDefault();
        if (activeTab === 'manager') {
          void handleSaveManager();
        } else {
          void handleSaveGate(true);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab, handleSaveGate, handleSaveManager]);

  const handleToggleLiteMode = async (nextLite: boolean) => {
    setLiteEnabled(nextLite);
    try {
      const res = await api.setRoutingMode({ liteEnabled: nextLite, reload: true });
      if (res.restartRequired) toast.warn(t('toast.savedRestartNeeded'));
      else toast.success(t('toast.savedAndReloaded'));
      await refreshStatus();
    } catch (err) {
      setLiteEnabled(!nextLite);
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    }
  };

  const handleDetectBinary = async () => {
    setDetecting(true);
    setBinaryInfo(null);
    try {
      const info = await api.detectBinary({
        binaryPath: manager?.gateBinaryPath || undefined,
      });
      setBinaryInfo(info);
      if (info.found) {
        toast.success(
          t('settings.mgr.binaryFound', {
            version: info.version || '—',
            os: info.os,
            arch: info.arch,
            path: info.path || '—',
          }),
        );
        if (info.path && manager && !manager.gateBinaryPath) {
          const detectedPath = info.path;
          updateManager((m) => ({ ...m, gateBinaryPath: detectedPath }));
        }
      } else {
        toast.warn(
          t('settings.mgr.binaryNotFound', { error: info.error || '—' }),
        );
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setDetecting(false);
    }
  };

  const handleSwitchKernel = async (kernel: ProxyKernelType) => {
    setSwitchingKernel(kernel);
    try {
      const updated = await api.switchKernel(kernel);
      setKernelInventory(updated);
      if (updated.activeBinaryPath) {
        updateManager((m) => ({ ...m, gateBinaryPath: updated.activeBinaryPath }));
      }
      toast.success(
        locale === 'zh-CN'
          ? `已切换活动内核为 ${kernel === 'gate_extra' ? 'Gate Extra' : 'Gate（官方版）'}（如进程正在运行，重启后生效）`
          : `Switched active kernel to ${kernel === 'gate_extra' ? 'Gate Extra' : 'Official Gate'} (restart if running)`,
      );
      await refreshStatus();
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSwitchingKernel(null);
    }
  };

  const handleInstallBinary = async (override?: {
    kernel?: InstallKernelTarget;
    forceRebuild?: boolean;
    buildFromSource?: boolean;
  }) => {
    const targetKernel = override?.kernel ?? installKernel;
    const useSource = override?.buildFromSource ?? installBuildFromSource;
    const forceRebuild =
      override?.forceRebuild ?? (targetKernel === 'gate_extra' || targetKernel === 'both');
    setInstalling(true);
    try {
      const res = await api.installBinary({
        kernel: targetKernel,
        version: installVersion.trim() || 'latest',
        forceRebuild,
        buildFromSource: useSource,
        activeKernel: targetKernel === 'official' ? 'official' : 'gate_extra',
      });
      if (res.kernel === 'both' && res.installedKernels) {
        toast.success(
          locale === 'zh-CN'
            ? `已同时安装 Gate Extra 与官方 Gate（${res.os}/${res.arch}），当前启用 ${res.path}`
            : `Installed both Gate Extra and Official Gate (${res.os}/${res.arch}), active: ${res.path}`,
        );
      } else if (res.method === 'source_build') {
        toast.success(
          locale === 'zh-CN'
            ? `${targetKernel === 'gate_extra' ? 'Gate Extra' : 'Gate'} 源码编译成功 (${res.version} · ${res.os}/${res.arch}) → ${res.path}`
            : `Built from source (${res.version} · ${res.os}/${res.arch}) → ${res.path}`,
        );
      } else if (res.sha256Verified) {
        toast.success(
          t('settings.mgr.installSuccessVerified', {
            version: res.version,
            path: res.path,
          }),
        );
      } else {
        toast.warn(
          t('settings.mgr.installSuccessUnverified', {
            version: res.version,
            path: res.path,
          }),
        );
      }
      if (res.path) {
        updateManager((m) => ({ ...m, gateBinaryPath: res.path }));
      }
      await loadAll();
      await refreshStatus();
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  const handleTestExternalConnection = async () => {
    if (!manager) return;
    setTestingExternal(true);
    try {
      if (managerDirty) {
        const extraArgs = extraArgsText
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const saved = await api.updateManagerSettings({
          runtimeMode: manager.runtimeMode,
          externalApiBind: manager.externalApiBind.trim(),
          gateBinaryPath: manager.gateBinaryPath,
          configPath: manager.configPath,
          workingDir: manager.workingDir,
          extraArgs,
          autoStart: manager.autoStart,
          autoRestart: manager.autoRestart,
          restartDelayMs: manager.restartDelayMs,
          slpProbeIntervalSec: manager.slpProbeIntervalSec,
          maxBackups: manager.maxBackups,
          panelApiTokenEnabled: manager.panelApiTokenEnabled,
        });
        setManager(saved);
        setManagerDirty(false);
      }
      const nextStatus = await refreshStatus();
      const bindLabel =
        nextStatus?.gateApi.bind ||
        manager.externalApiBind.trim() ||
        gate?.api.bind ||
        DEFAULT_GATE_API_BIND;
      if (nextStatus?.gateApi.connected) {
        toast.success(
          t('settings.mgr.externalConnected', {
            bind: bindLabel,
            version: nextStatus.gateVersion ? ` · ${nextStatus.gateVersion}` : '',
          }),
        );
      } else {
        toast.warn(t('settings.mgr.externalDisconnected', { bind: bindLabel }));
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setTestingExternal(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);

    if (newPassword.length < 8) {
      setPasswordError(t('auth.passwordTooShort'));
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError(t('auth.passwordMismatch'));
      return;
    }

    setChangingPassword(true);
    try {
      await changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      toast.success(t('auth.passwordUpdated'));
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 400 || err.status === 401 || err.status === 403)) {
        const isWrongCurrent =
          err.code === 'UNAUTHORIZED' ||
          err.code === 'INVALID_CREDENTIALS' ||
          /current password/i.test(err.message);
        const msg = isWrongCurrent
          ? t('auth.wrongCurrentPassword')
          : err.message || t('auth.wrongCurrentPassword');
        setPasswordError(msg);
      } else {
        const msg = err instanceof ApiClientError ? err.message : String(err);
        setPasswordError(msg);
        toast.error(t('toast.error'), msg);
      }
    } finally {
      setChangingPassword(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout('manual');
      toast.info(t('auth.signedOut'));
    } finally {
      setLoggingOut(false);
    }
  };

  if (loading || !gate || !manager) {
    return (
      <Panel padding="md" className="text-center text-[13px] text-[var(--text-muted)]">
        {t('action.loading')}
      </Panel>
    );
  }

  const hasWildcardProxy =
    trustedProxiesText.includes('0.0.0.0/0') || trustedProxiesText.includes('::/0');
  const connectPublicHost = gate.connect.name.trim()
    ? `${gate.connect.name.trim()}.play.minekube.net`
    : '<name>.play.minekube.net';

  const gateApiBindEffective = gate.api.bind.trim() || DEFAULT_GATE_API_BIND;
  const gateApiPublic = gate.api.enabled && isBindPublic(gateApiBindEffective);
  const externalApiPublic = isBindPublic(manager.externalApiBind);
  const webPanelPort =
    setupStatus?.webPanelPort ??
    (window.location.port ? Number(window.location.port) : DEFAULT_MANAGER_PORT);
  const passwordFormDirty = Boolean(currentPassword || newPassword || confirmNewPassword);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[200px_minmax(0,1fr)]">
      {/* Left Vertical Tab Navigation */}
      <aside>
        <nav
          aria-label={t('settings.title')}
          className="flex flex-row gap-0.5 overflow-x-auto border-b border-[var(--border-default)] pb-2 lg:sticky lg:top-16 lg:flex-col lg:border-b-0 lg:border-r lg:pr-3 lg:pb-0"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'shrink-0 rounded-[4px] border-l-2 px-3 py-1.5 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] lg:w-full',
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--accent-fg)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]',
                )}
              >
                {t(tab.labelKey)}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Settings Content */}
      <div className="min-w-0 space-y-4">
        {/* TAB 1: Core & Network */}
        {activeTab === 'core' && (
          <div className="space-y-4">
            <Panel padding="none">
              <PanelHeader title={t('settings.tab.core')} />
              <div className="divide-y divide-[var(--border-muted)] px-4">
                <div className="space-y-3 py-4">
                  <FormRow
                    label={t('settings.ports.mcProxy')}
                    hint={t('listeners.portRole.mcProxyDesc')}
                  >
                    <Input
                      mono
                      value={gate.network.bind}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          network: { ...g.network, bind: e.target.value },
                        }))
                      }
                      placeholder="0.0.0.0:25565"
                      className="max-w-sm"
                    />
                  </FormRow>
                  <FormRow label={t('settings.core.brandSuffix')}>
                    <Input
                      value={gate.network.brandSuffix}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          network: { ...g.network, brandSuffix: e.target.value },
                        }))
                      }
                      placeholder="Gate"
                      className="max-w-sm"
                    />
                  </FormRow>
                </div>

                {/* Auth & Mode Switches */}
                <div className="space-y-3 py-4">
                  <FormRow label={t('settings.core.onlineMode')}>
                    <div className="space-y-2 pt-1">
                      <Switch
                        checked={gate.network.onlineMode}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, onlineMode: v },
                          }))
                        }
                      />
                      {!gate.network.onlineMode && (
                        <InlineAlert variant="warn" compact>
                          {t('settings.core.onlineModeWarn')}
                        </InlineAlert>
                      )}
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.kickExisting')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.onlineModeKickExistingPlayers}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, onlineModeKickExistingPlayers: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.forceKeyAuth')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.forceKeyAuthentication}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, forceKeyAuthentication: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.noAutoReload')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.noAutoReload}
                        onChange={(v) => updateGate((g) => ({ ...g, noAutoReload: v }))}
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.proxyModeSwitch')}>
                    <div className="pt-1">
                      <Switch
                        checked={liteEnabled}
                        onChange={(v) => void handleToggleLiteMode(v)}
                      />
                    </div>
                  </FormRow>
                </div>

                {/* Timeouts */}
                <div className="space-y-3 py-4">
                  <SectionHeader title={t('settings.core.timeouts')} bordered={false} />
                  <FormRow label={t('settings.core.connTimeout')}>
                    <Input
                      mono
                      value={gate.network.connectionTimeout}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          network: { ...g.network, connectionTimeout: e.target.value },
                        }))
                      }
                      className="max-w-xs"
                    />
                  </FormRow>
                  <FormRow label={t('settings.core.readTimeout')}>
                    <Input
                      mono
                      value={gate.network.readTimeout}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          network: { ...g.network, readTimeout: e.target.value },
                        }))
                      }
                      className="max-w-xs"
                    />
                  </FormRow>
                  <FormRow label={t('settings.core.writeTimeout')}>
                    <Input
                      mono
                      value={gate.network.writeTimeout}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          network: { ...g.network, writeTimeout: e.target.value },
                        }))
                      }
                      className="max-w-xs"
                    />
                  </FormRow>
                </div>

                {/* Commands & Protocol */}
                <div className="space-y-3 py-4">
                  <SectionHeader title={t('settings.core.features')} bordered={false} />
                  <FormRow label={t('settings.core.acceptTransfers')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.acceptTransfers}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, acceptTransfers: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.bungeeChannel')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.bungeePluginChannelEnabled}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, bungeePluginChannelEnabled: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.builtinCommands')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.builtinCommands}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, builtinCommands: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.requirePerms')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.requireBuiltinCommandPermissions}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: {
                              ...g.network,
                              requireBuiltinCommandPermissions: v,
                            },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.announceCommands')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.announceProxyCommands}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, announceProxyCommands: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.announceForge')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.announceForge}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, announceForge: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.debug')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.network.debug}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            network: { ...g.network, debug: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.core.shutdownReason')}>
                    <Textarea
                      mono
                      rows={2}
                      value={gate.network.shutdownReason}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          network: { ...g.network, shutdownReason: e.target.value },
                        }))
                      }
                      className="max-w-xl"
                    />
                  </FormRow>
                </div>
              </div>
            </Panel>

            {/* 4-Port Roles Reference Table */}
            <Panel padding="none">
              <PanelHeader title={t('settings.ports.overviewTitle')} />
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t('listeners.colPortRole')}</Th>
                    <Th>{t('listeners.colPortAddress')}</Th>
                    <Th>{t('listeners.colPortExposure')}</Th>
                    <Th>{t('listeners.colPortNote')}</Th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <Td nowrap>{t('settings.ports.webPanel')}</Td>
                    <Td mono nowrap>
                      :{webPanelPort}
                    </Td>
                    <Td nowrap muted>
                      {t('settings.ports.currentWebPanel')}
                    </Td>
                    <Td muted>{t('listeners.portRole.webPanelDesc')}</Td>
                  </tr>
                  <tr>
                    <Td nowrap>{t('settings.ports.gateApi')}</Td>
                    <Td mono nowrap>
                      {gateApiBindEffective}
                    </Td>
                    <Td nowrap>
                      <StatusDot
                        size="sm"
                        status={gateApiPublic ? 'warn' : 'ok'}
                        label={
                          gateApiPublic
                            ? t('listeners.exposurePublic')
                            : t('listeners.exposureLoopback')
                        }
                      />
                    </Td>
                    <Td muted>{t('listeners.portRole.gateApiDesc')}</Td>
                  </tr>
                  <tr>
                    <Td nowrap>{t('settings.ports.mcProxy')}</Td>
                    <Td mono nowrap>
                      {gate.network.bind || '0.0.0.0:25565'}
                    </Td>
                    <Td nowrap muted>
                      {isBindPublic(gate.network.bind)
                        ? t('listeners.exposurePublic')
                        : t('listeners.exposureLoopback')}
                    </Td>
                    <Td muted>{t('listeners.portRole.mcProxyDesc')}</Td>
                  </tr>
                  <tr>
                    <Td nowrap>{t('settings.ports.targetServer')}</Td>
                    <Td muted nowrap>
                      {t('settings.ports.targetConfiguredInRouting')}
                    </Td>
                    <Td muted nowrap>
                      —
                    </Td>
                    <Td muted>{t('listeners.portRole.targetServerDesc')}</Td>
                  </tr>
                </tbody>
              </DataTable>
            </Panel>
          </div>
        )}

        {/* TAB 2: Forwarding & PROXY Protocol */}
        {activeTab === 'forwarding' && (
          <div className="space-y-4">
            {liteEnabled && (
              <InlineAlert variant="info">{t('routing.proxyInactiveBanner')}</InlineAlert>
            )}

            <Panel padding="none">
              <PanelHeader title={t('settings.tab.forwarding')} />
              <div className="divide-y divide-[var(--border-muted)] px-4">
                <div className="space-y-3 py-4">
                  <FormRow label={t('settings.fwd.mode')}>
                    <div className="divide-y divide-[var(--border-muted)] overflow-hidden rounded-[4px] border border-[var(--border-default)]">
                      {FORWARDING_MODES.map((m) => {
                        const selected = gate.forwarding.mode === m;
                        const descKey: Record<ForwardingMode, TranslationKey> = {
                          none: 'settings.fwd.noneDesc',
                          legacy: 'settings.fwd.legacyDesc',
                          bungeeguard: 'settings.fwd.bungeeguardDesc',
                          velocity: 'settings.fwd.velocityDesc',
                        };
                        return (
                          <label
                            key={m}
                            className={cn(
                              'flex cursor-pointer items-start gap-2.5 px-3 py-2 transition-colors',
                              selected
                                ? 'bg-[var(--accent-subtle)]'
                                : 'bg-[var(--bg-surface)] hover:bg-[var(--state-hover-bg)]',
                            )}
                          >
                            <input
                              type="radio"
                              name="forwarding-mode"
                              checked={selected}
                              onChange={() =>
                                updateGate((g) => ({
                                  ...g,
                                  forwarding: { ...g.forwarding, mode: m },
                                }))
                              }
                              className="mt-1 accent-[var(--accent)]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-mono text-[13px] font-medium text-[var(--text-primary)]">
                                {m}
                              </div>
                              <div className="text-[12px] text-[var(--text-secondary)]">
                                {t(descKey[m])}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </FormRow>

                  {gate.forwarding.mode === 'velocity' && (
                    <FormRow label={t('settings.fwd.velocitySecret')}>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          mono
                          type={showVelSecret ? 'text' : 'password'}
                          value={
                            gate.forwarding.velocitySecret === SECRET_UNCHANGED_SENTINEL
                              ? ''
                              : gate.forwarding.velocitySecret
                          }
                          placeholder={
                            gate.forwarding.velocitySecretSet
                              ? t('settings.fwd.secretPreserved')
                              : t('settings.fwd.secretPlaceholder')
                          }
                          onChange={(e) =>
                            updateGate((g) => ({
                              ...g,
                              forwarding: { ...g.forwarding, velocitySecret: e.target.value },
                            }))
                          }
                          className="min-w-[220px] flex-1"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowVelSecret((s) => !s)}
                        >
                          {showVelSecret
                            ? t('settings.fwd.hideSecret')
                            : t('settings.fwd.showSecret')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            const secret = generateRandomSecret(32);
                            setShowVelSecret(true);
                            updateGate((g) => ({
                              ...g,
                              forwarding: { ...g.forwarding, velocitySecret: secret },
                            }));
                          }}
                        >
                          {t('settings.fwd.generateSecret')}
                        </Button>
                      </div>
                    </FormRow>
                  )}

                  {gate.forwarding.mode === 'bungeeguard' && (
                    <FormRow label={t('settings.fwd.bungeeGuardSecret')}>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          mono
                          type={showBgSecret ? 'text' : 'password'}
                          value={
                            gate.forwarding.bungeeGuardSecret === SECRET_UNCHANGED_SENTINEL
                              ? ''
                              : gate.forwarding.bungeeGuardSecret
                          }
                          placeholder={
                            gate.forwarding.bungeeGuardSecretSet
                              ? t('settings.fwd.secretPreserved')
                              : t('settings.fwd.secretPlaceholder')
                          }
                          onChange={(e) =>
                            updateGate((g) => ({
                              ...g,
                              forwarding: {
                                ...g.forwarding,
                                bungeeGuardSecret: e.target.value,
                              },
                            }))
                          }
                          className="min-w-[220px] flex-1"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowBgSecret((s) => !s)}
                        >
                          {showBgSecret
                            ? t('settings.fwd.hideSecret')
                            : t('settings.fwd.showSecret')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            const secret = generateRandomSecret(32);
                            setShowBgSecret(true);
                            updateGate((g) => ({
                              ...g,
                              forwarding: { ...g.forwarding, bungeeGuardSecret: secret },
                            }));
                          }}
                        >
                          {t('settings.fwd.generateSecret')}
                        </Button>
                      </div>
                    </FormRow>
                  )}
                </div>

                {/* PROXY Protocol Section */}
                <div className="space-y-3 py-4">
                  <SectionHeader
                    title={t('settings.fwd.proxyProtocolTitle')}
                    bordered={false}
                  />
                  <FormRow label={t('settings.fwd.proxyProtocol')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.forwarding.proxyProtocol}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            forwarding: { ...g.forwarding, proxyProtocol: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.fwd.proxyProtocolBackend')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.forwarding.proxyProtocolBackend}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            forwarding: { ...g.forwarding, proxyProtocolBackend: v },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.fwd.preventProxy')}>
                    <div className="pt-1">
                      <Switch
                        checked={gate.forwarding.shouldPreventClientProxyConnections}
                        onChange={(v) =>
                          updateGate((g) => ({
                            ...g,
                            forwarding: {
                              ...g.forwarding,
                              shouldPreventClientProxyConnections: v,
                            },
                          }))
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.fwd.trustedProxies')}>
                    <div className="space-y-2">
                      <Textarea
                        mono
                        rows={4}
                        value={trustedProxiesText}
                        onChange={(e) => {
                          setTrustedProxiesText(e.target.value);
                          setGateDirty(true);
                        }}
                        className="max-w-xl"
                      />
                      <div>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setTrustedProxiesText(DEFAULT_TRUSTED_PROXIES.join('\n'));
                            setGateDirty(true);
                          }}
                        >
                          {t('settings.fwd.loadDefaults')}
                        </Button>
                      </div>
                      {hasWildcardProxy && (
                        <InlineAlert variant="danger" compact>
                          {t('settings.fwd.openWildcardWarn')}
                        </InlineAlert>
                      )}
                    </div>
                  </FormRow>
                </div>
              </div>
            </Panel>
          </div>
        )}

        {/* TAB 3: Compression & Rate Limits */}
        {activeTab === 'limits' && (
          <Panel padding="none">
            <PanelHeader title={t('settings.tab.limits')} />
            <div className="divide-y divide-[var(--border-muted)] px-4">
              {/* Compression */}
              <div className="space-y-3 py-4">
                <SectionHeader title={t('settings.comp.title')} bordered={false} />
                <FormRow label={t('settings.comp.threshold')}>
                  <Input
                    mono
                    type="number"
                    value={gate.compression.threshold}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        compression: { ...g.compression, threshold: Number(e.target.value) },
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
                <FormRow label={t('settings.comp.level')}>
                  <div className="max-w-sm space-y-1">
                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={-1}
                        max={9}
                        step={1}
                        value={gate.compression.level}
                        onChange={(e) =>
                          updateGate((g) => ({
                            ...g,
                            compression: { ...g.compression, level: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-[var(--accent)]"
                      />
                      <MonoText className="w-8 text-right">
                        {gate.compression.level}
                      </MonoText>
                    </div>
                    <div className="flex justify-between font-mono text-[11px] text-[var(--text-muted)]">
                      <span>{t('settings.comp.levelDefault')}</span>
                      <span>{t('settings.comp.levelNone')}</span>
                      <span>5</span>
                      <span>{t('settings.comp.levelBest')}</span>
                    </div>
                  </div>
                </FormRow>
              </div>

              {/* Connection & Login Quotas */}
              {(['connections', 'logins'] as const).map((kind) => {
                const q = gate.quota[kind];
                return (
                  <div key={kind} className="space-y-3 py-4">
                    <SectionHeader
                      title={
                        kind === 'connections'
                          ? t('settings.quota.connections')
                          : t('settings.quota.logins')
                      }
                      bordered={false}
                      actions={
                        <Switch
                          checked={q.enabled}
                          onChange={(v) =>
                            updateGate((g) => ({
                              ...g,
                              quota: {
                                ...g.quota,
                                [kind]: { ...g.quota[kind], enabled: v },
                              },
                            }))
                          }
                        />
                      }
                    />
                    <FormRow label={t('settings.quota.ops')}>
                      <Input
                        mono
                        type="number"
                        step="0.1"
                        disabled={!q.enabled}
                        value={q.ops}
                        onChange={(e) =>
                          updateGate((g) => ({
                            ...g,
                            quota: {
                              ...g.quota,
                              [kind]: { ...g.quota[kind], ops: Number(e.target.value) },
                            },
                          }))
                        }
                        className="max-w-xs"
                      />
                    </FormRow>
                    <FormRow label={t('settings.quota.burst')}>
                      <Input
                        mono
                        type="number"
                        disabled={!q.enabled}
                        value={q.burst}
                        onChange={(e) =>
                          updateGate((g) => ({
                            ...g,
                            quota: {
                              ...g.quota,
                              [kind]: { ...g.quota[kind], burst: Number(e.target.value) },
                            },
                          }))
                        }
                        className="max-w-xs"
                      />
                    </FormRow>
                    <FormRow label={t('settings.quota.maxEntries')}>
                      <Input
                        mono
                        type="number"
                        disabled={!q.enabled}
                        value={q.maxEntries}
                        onChange={(e) =>
                          updateGate((g) => ({
                            ...g,
                            quota: {
                              ...g.quota,
                              [kind]: {
                                ...g.quota[kind],
                                maxEntries: Number(e.target.value),
                              },
                            },
                          }))
                        }
                        className="max-w-xs"
                      />
                    </FormRow>
                  </div>
                );
              })}

              {/* Packet Limiter */}
              <div className="space-y-3 py-4">
                <SectionHeader title={t('settings.pkt.title')} bordered={false} />
                <FormRow label={t('settings.pkt.interval')}>
                  <Input
                    mono
                    value={gate.packetLimiter.interval}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        packetLimiter: { ...g.packetLimiter, interval: e.target.value },
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
                <FormRow label={t('settings.pkt.pps')}>
                  <Input
                    mono
                    type="number"
                    value={gate.packetLimiter.packetsPerSecond}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        packetLimiter: {
                          ...g.packetLimiter,
                          packetsPerSecond: Number(e.target.value),
                        },
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
                <FormRow label={t('settings.pkt.bps')}>
                  <Input
                    mono
                    type="number"
                    value={gate.packetLimiter.bytesPerSecond}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        packetLimiter: {
                          ...g.packetLimiter,
                          bytesPerSecond: Number(e.target.value),
                        },
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
              </div>
            </div>
          </Panel>
        )}

        {/* TAB 4: Minekube Connect */}
        {activeTab === 'connect' && (
          <Panel padding="none">
            <PanelHeader
              title={t('settings.connect')}
              actions={
                <Switch
                  checked={gate.connect.enabled}
                  onChange={(v) =>
                    updateGate((g) => ({
                      ...g,
                      connect: { ...g.connect, enabled: v },
                    }))
                  }
                />
              }
            />
            <div className="divide-y divide-[var(--border-muted)] px-4">
              <div className="space-y-3 py-4">
                <FormRow label={t('settings.connect.name')}>
                  <Input
                    mono
                    value={gate.connect.name}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        connect: { ...g.connect, name: e.target.value },
                      }))
                    }
                    placeholder="my-network"
                    className="max-w-sm"
                  />
                </FormRow>
                <FormRow label={t('settings.connect.preview')}>
                  <div className="flex max-w-md items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] px-2.5 py-1.5">
                    <MonoText className="truncate">{connectPublicHost}</MonoText>
                    {gate.connect.name.trim() && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={async () => {
                          const ok = await copyToClipboard(connectPublicHost);
                          if (ok) {
                            setCopiedEndpoint(true);
                            toast.success(t('action.copied'), connectPublicHost);
                            window.setTimeout(() => setCopiedEndpoint(false), 1600);
                          }
                        }}
                      >
                        {copiedEndpoint ? t('action.copied') : t('action.copy')}
                      </Button>
                    )}
                  </div>
                </FormRow>
                <FormRow label={t('settings.connect.allowOffline')}>
                  <div className="pt-1">
                    <Switch
                      checked={gate.connect.allowOfflineModePlayers}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          connect: { ...g.connect, allowOfflineModePlayers: v },
                        }))
                      }
                    />
                  </div>
                </FormRow>
                <FormRow label={t('settings.connect.enforcePassthrough')}>
                  <div className="pt-1">
                    <Switch
                      checked={gate.connect.enforcePassthrough}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          connect: { ...g.connect, enforcePassthrough: v },
                        }))
                      }
                    />
                  </div>
                </FormRow>
              </div>

              {/* Advanced Collapsible */}
              <div className="py-3">
                <button
                  type="button"
                  aria-expanded={connectAdvancedOpen}
                  onClick={() => setConnectAdvancedOpen((o) => !o)}
                  className="flex w-full items-center justify-between py-1 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span>{t('settings.connect.advanced')}</span>
                  <span className="font-mono text-[12px] text-[var(--text-muted)]">
                    {connectAdvancedOpen ? '−' : '+'}
                  </span>
                </button>
                {connectAdvancedOpen && (
                  <div className="mt-3 space-y-3 border-t border-[var(--border-muted)] pt-3">
                    <FormRow label={t('settings.connect.watchAddr')}>
                      <Input
                        mono
                        value={gate.connect.watchServiceAddr}
                        onChange={(e) =>
                          updateGate((g) => ({
                            ...g,
                            connect: { ...g.connect, watchServiceAddr: e.target.value },
                          }))
                        }
                        className="max-w-md"
                      />
                    </FormRow>
                    <FormRow label={t('settings.connect.tokenFile')}>
                      <Input
                        mono
                        value={gate.connect.tokenFilePath}
                        onChange={(e) =>
                          updateGate((g) => ({
                            ...g,
                            connect: { ...g.connect, tokenFilePath: e.target.value },
                          }))
                        }
                        className="max-w-md"
                      />
                    </FormRow>
                    <FormRow label={t('settings.connect.selfHosted')}>
                      <div className="pt-1">
                        <Switch
                          checked={gate.connect.service.enabled}
                          onChange={(v) =>
                            updateGate((g) => ({
                              ...g,
                              connect: {
                                ...g.connect,
                                service: { ...g.connect.service, enabled: v },
                              },
                            }))
                          }
                        />
                      </div>
                    </FormRow>
                  </div>
                )}
              </div>
            </div>
          </Panel>
        )}

        {/* TAB 5: Integrations (Gate API, Query, HealthService, Bedrock, Via) */}
        {activeTab === 'integrations' && (
          <Panel padding="none">
            <PanelHeader title={t('settings.tab.integrations')} />
            <div className="divide-y divide-[var(--border-muted)] px-4">
              {/* Gate Admin API */}
              <div className="space-y-3 py-4">
                <SectionHeader
                  title={t('settings.ports.gateApi')}
                  subtitle={t('settings.int.apiNote')}
                  bordered={false}
                  actions={
                    <Switch
                      checked={gate.api.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({ ...g, api: { ...g.api, enabled: v } }))
                      }
                    />
                  }
                />
                <FormRow
                  label={t('settings.ports.gateApi')}
                  hint={t('settings.int.apiLoopbackNote')}
                >
                  <div className="space-y-2">
                    <Input
                      mono
                      disabled={!gate.api.enabled}
                      value={gate.api.bind}
                      onChange={(e) =>
                        updateGate((g) => ({
                          ...g,
                          api: { ...g.api, bind: e.target.value },
                        }))
                      }
                      placeholder={DEFAULT_GATE_API_BIND}
                      className="max-w-sm"
                    />
                    {gateApiPublic && (
                      <InlineAlert variant="warn" compact>
                        {t('settings.int.apiPublicWarn')}
                      </InlineAlert>
                    )}
                  </div>
                </FormRow>
              </div>

              {/* GameSpy4 Query */}
              <div className="space-y-3 py-4">
                <SectionHeader
                  title={t('settings.int.queryTitle')}
                  bordered={false}
                  actions={
                    <Switch
                      checked={gate.query.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({ ...g, query: { ...g.query, enabled: v } }))
                      }
                    />
                  }
                />
                <FormRow label={t('settings.int.queryPort')}>
                  <Input
                    mono
                    type="number"
                    disabled={!gate.query.enabled}
                    value={gate.query.port}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        query: { ...g.query, port: Number(e.target.value) },
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
                <FormRow label={t('settings.int.showPlugins')}>
                  <div className="pt-1">
                    <Switch
                      checked={gate.query.showPlugins}
                      disabled={!gate.query.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          query: { ...g.query, showPlugins: v },
                        }))
                      }
                    />
                  </div>
                </FormRow>
              </div>

              {/* gRPC HealthService */}
              <div className="space-y-3 py-4">
                <SectionHeader
                  title={t('settings.int.healthTitle')}
                  bordered={false}
                  actions={
                    <Switch
                      checked={gate.healthService.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          healthService: { ...g.healthService, enabled: v },
                        }))
                      }
                    />
                  }
                />
                <FormRow label={t('listeners.portRole.health')}>
                  <Input
                    mono
                    disabled={!gate.healthService.enabled}
                    value={gate.healthService.bind}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        healthService: { ...g.healthService, bind: e.target.value },
                      }))
                    }
                    placeholder={DEFAULT_HEALTH_SERVICE_BIND}
                    className="max-w-sm"
                  />
                </FormRow>
              </div>

              {/* Bedrock */}
              <div className="space-y-3 py-4">
                <SectionHeader
                  title={t('settings.int.bedrockTitle')}
                  bordered={false}
                  actions={
                    <Switch
                      checked={gate.bedrock.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          bedrock: { ...g.bedrock, enabled: v },
                        }))
                      }
                    />
                  }
                />
                <FormRow label={t('settings.int.geyserAddr')}>
                  <Input
                    mono
                    disabled={!gate.bedrock.enabled}
                    value={gate.bedrock.geyserListenAddr}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        bedrock: { ...g.bedrock, geyserListenAddr: e.target.value },
                      }))
                    }
                    className="max-w-sm"
                  />
                </FormRow>
                <FormRow label={t('settings.int.usernameFormat')}>
                  <Input
                    mono
                    disabled={!gate.bedrock.enabled}
                    value={gate.bedrock.usernameFormat}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        bedrock: { ...g.bedrock, usernameFormat: e.target.value },
                      }))
                    }
                    className="max-w-sm"
                  />
                </FormRow>
                <FormRow label={t('settings.int.preserveDot')}>
                  <div className="pt-1">
                    <Switch
                      checked={gate.bedrock.preserveDotPrefix}
                      disabled={!gate.bedrock.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          bedrock: { ...g.bedrock, preserveDotPrefix: v },
                        }))
                      }
                    />
                  </div>
                </FormRow>
                <FormRow label={t('settings.int.managedBedrock')}>
                  <div className="pt-1">
                    <Switch
                      checked={gate.bedrock.managedEnabled}
                      disabled={!gate.bedrock.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({
                          ...g,
                          bedrock: { ...g.bedrock, managedEnabled: v },
                        }))
                      }
                    />
                  </div>
                </FormRow>
              </div>

              {/* ViaLite */}
              <div className="space-y-3 py-4">
                <SectionHeader
                  title={t('settings.int.viaTitle')}
                  bordered={false}
                  actions={
                    <Switch
                      checked={gate.via.enabled}
                      onChange={(v) =>
                        updateGate((g) => ({ ...g, via: { ...g.via, enabled: v } }))
                      }
                    />
                  }
                />
                <FormRow label={t('settings.int.viaMode')}>
                  <Select
                    disabled={!gate.via.enabled}
                    value={gate.via.mode}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        via: {
                          ...g.via,
                          mode: e.target.value as 'subprocess' | 'embedded',
                        },
                      }))
                    }
                    className="max-w-xs"
                    fullWidth
                  >
                    <option value="subprocess">subprocess</option>
                    <option value="embedded">embedded</option>
                  </Select>
                </FormRow>
                <FormRow label={t('settings.int.bind')}>
                  <Input
                    mono
                    disabled={!gate.via.enabled}
                    value={gate.via.bind}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        via: { ...g.via, bind: e.target.value },
                      }))
                    }
                    className="max-w-sm"
                  />
                </FormRow>
                <FormRow label={t('settings.int.viaVersion')}>
                  <Input
                    mono
                    disabled={!gate.via.enabled}
                    value={gate.via.version}
                    onChange={(e) =>
                      updateGate((g) => ({
                        ...g,
                        via: { ...g.via, version: e.target.value },
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
              </div>
            </div>
          </Panel>
        )}

        {/* TAB 6: Manager Runtime & Binary */}
        {activeTab === 'manager' && (
          <Panel padding="none">
            <PanelHeader
              title={t('settings.tab.manager')}
              actions={
                <div className="flex items-center gap-3 text-[12px] text-[var(--text-secondary)]">
                  <span>
                    {status?.runtimeMode === 'external'
                      ? t('runtime.external')
                      : t('runtime.managed')}
                  </span>
                  <StatusDot
                    size="sm"
                    status={
                      status?.gateApi.connected
                        ? 'ok'
                        : status?.gateApi.enabled
                          ? 'danger'
                          : 'neutral'
                    }
                    label={
                      status?.gateApi.connected
                        ? t('gateApi.connected')
                        : status?.gateApi.enabled
                          ? t('gateApi.offline')
                          : t('gateApi.disabled')
                    }
                  />
                </div>
              }
            />
            <div className="divide-y divide-[var(--border-muted)] px-4">
              {/* Runtime Mode */}
              <div className="space-y-3 py-4">
                <FormRow label={t('settings.mgr.modeTitle')}>
                  <div className="divide-y divide-[var(--border-muted)] overflow-hidden rounded-[4px] border border-[var(--border-default)]">
                    {(
                      [
                        {
                          id: 'managed',
                          title: 'settings.mgr.modeManaged',
                          desc: 'settings.mgr.modeManagedDesc',
                        },
                        {
                          id: 'external',
                          title: 'settings.mgr.modeExternal',
                          desc: 'settings.mgr.modeExternalDesc',
                        },
                      ] as Array<{
                        id: RuntimeMode;
                        title: TranslationKey;
                        desc: TranslationKey;
                      }>
                    ).map((opt) => {
                      const selected = manager.runtimeMode === opt.id;
                      return (
                        <label
                          key={opt.id}
                          className={cn(
                            'flex cursor-pointer items-start gap-2.5 px-3 py-2 transition-colors',
                            selected
                              ? 'bg-[var(--accent-subtle)]'
                              : 'bg-[var(--bg-surface)] hover:bg-[var(--state-hover-bg)]',
                          )}
                        >
                          <input
                            type="radio"
                            name="runtime-mode"
                            checked={selected}
                            onChange={() =>
                              updateManager((m) => ({ ...m, runtimeMode: opt.id }))
                            }
                            className="mt-1 accent-[var(--accent)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-[var(--text-primary)]">
                              {t(opt.title)}
                            </div>
                            <div className="text-[12px] text-[var(--text-secondary)]">
                              {t(opt.desc)}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </FormRow>
              </div>

              {/* Binary Management (Managed) or External API (External) */}
              {manager.runtimeMode === 'managed' ? (
                <div className="space-y-3 py-4">
                  <SectionHeader title={t('settings.mgr.binaryTitle')} bordered={false} />
                  <FormRow label={t('settings.mgr.gateExtraStatus')}>
                    <div className="pt-1">
                      <StatusDot
                        size="sm"
                        status={setupStatus?.gateExtraAvailable ? 'ok' : 'neutral'}
                        label={
                          setupStatus?.gateExtraAvailable
                            ? t('settings.mgr.gateExtraAvailable')
                            : t('settings.mgr.gateExtraUnavailable')
                        }
                      />
                    </div>
                  </FormRow>
                  <FormRow label={t('settings.mgr.binaryPath')}>
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          mono
                          value={manager.gateBinaryPath}
                          onChange={(e) =>
                            updateManager((m) => ({
                              ...m,
                              gateBinaryPath: e.target.value,
                            }))
                          }
                          placeholder={t('settings.mgr.binaryPlaceholder')}
                          className="min-w-[240px] flex-1"
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={detecting}
                          onClick={() => void handleDetectBinary()}
                        >
                          {t('settings.mgr.detectBtn')}
                        </Button>
                      </div>
                      {binaryInfo && (
                        <InlineAlert
                          variant={binaryInfo.found ? 'ok' : 'warn'}
                          compact
                        >
                          {binaryInfo.found
                            ? t('settings.mgr.binaryFound', {
                                version: binaryInfo.version || '—',
                                os: binaryInfo.os,
                                arch: binaryInfo.arch,
                                path: binaryInfo.path || '—',
                              })
                            : t('settings.mgr.binaryNotFound', {
                                error: binaryInfo.error || '—',
                              })}
                        </InlineAlert>
                      )}
                    </div>
                  </FormRow>
                  <FormRow
                    label={locale === 'zh-CN' ? '双内核共存与编译' : 'Installed Kernels & Build'}
                    hint={
                      kernelInventory
                        ? locale === 'zh-CN'
                          ? `当前系统：${kernelInventory.buildEnv.os}/${kernelInventory.buildEnv.arch} · Go ${kernelInventory.buildEnv.goFound ? kernelInventory.buildEnv.goVersion || '已就绪' : '未安装（编译时自动在 data/temp 创建临时环境并在完成后清理）'} · Git ${kernelInventory.buildEnv.gitFound ? '已就绪' : '未安装（自动下载源码归档）'}`
                          : `Host: ${kernelInventory.buildEnv.os}/${kernelInventory.buildEnv.arch} · Go ${kernelInventory.buildEnv.goFound ? kernelInventory.buildEnv.goVersion || 'ready' : 'not installed (auto temp env in data/temp, cleaned after build)'} · Git ${kernelInventory.buildEnv.gitFound ? 'ready' : 'not installed (uses source archive)'}`
                        : t('settings.mgr.installDirNote')
                    }
                  >
                    <div className="space-y-3">
                      {kernelInventory && (
                        <div className="divide-y divide-[var(--border-muted)] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-subtle)]">
                          {[
                            {
                              item: kernelInventory.kernels.gateExtra,
                              title: 'Gate Extra',
                              desc:
                                locale === 'zh-CN'
                                  ? '多端口、多域名、Hypixel 优化、网络诊断'
                                  : 'Multi-port, multi-domain, Hypixel, diagnostics',
                            },
                            {
                              item: kernelInventory.kernels.official,
                              title: locale === 'zh-CN' ? 'Gate（官方版）' : 'Gate (Official)',
                              desc:
                                locale === 'zh-CN'
                                  ? 'Minekube 上游官方二进制'
                                  : 'Upstream Minekube Gate binary',
                            },
                          ].map(({ item, title, desc }) => (
                            <div
                              key={item.kernel}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-[var(--text-primary)]">
                                    {title}
                                  </span>
                                  <StatusDot
                                    size="sm"
                                    tone={item.active ? 'ok' : item.installed ? 'neutral' : 'warn'}
                                    label={
                                      item.active
                                        ? locale === 'zh-CN'
                                          ? `当前使用 (${item.version || '—'})`
                                          : `Active (${item.version || '—'})`
                                        : item.installed
                                          ? locale === 'zh-CN'
                                            ? `已安装 (${item.version || '—'})`
                                            : `Installed (${item.version || '—'})`
                                          : locale === 'zh-CN'
                                            ? '未安装'
                                            : 'Not installed'
                                    }
                                  />
                                  {item.latestVersion && (
                                    <span
                                      className={`text-[11px] ${
                                        item.updateAvailable
                                          ? 'font-medium text-[var(--accent-fg)]'
                                          : 'text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {item.updateAvailable
                                        ? locale === 'zh-CN'
                                          ? `发现新版本 ${item.latestVersion}`
                                          : `Update ${item.latestVersion}`
                                        : locale === 'zh-CN'
                                          ? `最新 ${item.latestVersion}`
                                          : `Latest ${item.latestVersion}`}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">{desc}</div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                {item.installed && !item.active && (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    loading={switchingKernel === item.kernel}
                                    onClick={() => void handleSwitchKernel(item.kernel)}
                                  >
                                    {locale === 'zh-CN' ? '切换使用' : 'Switch'}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  loading={installing}
                                  onClick={() =>
                                    void handleInstallBinary({
                                      kernel: item.kernel,
                                      forceRebuild: true,
                                      buildFromSource: installBuildFromSource,
                                    })
                                  }
                                >
                                  {installBuildFromSource
                                    ? item.installed
                                      ? locale === 'zh-CN'
                                        ? '重新编译'
                                        : 'Rebuild'
                                      : locale === 'zh-CN'
                                        ? '源码编译'
                                        : 'Build'
                                    : item.installed
                                      ? locale === 'zh-CN'
                                        ? '更新'
                                        : 'Update'
                                      : locale === 'zh-CN'
                                        ? '安装'
                                        : 'Install'}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={installKernel}
                          onChange={(e) =>
                            setInstallKernel(e.target.value as InstallKernelTarget)
                          }
                          className="h-8 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 text-[12px] text-[var(--text-primary)]"
                        >
                          <option value="both">
                            {locale === 'zh-CN'
                              ? '同时安装两个内核（Gate Extra + 官方 Gate）'
                              : 'Install Both (Gate Extra + Official Gate)'}
                          </option>
                          <option value="gate_extra">
                            {locale === 'zh-CN'
                              ? 'Gate Extra（优先 Release / 可选源码编译）'
                              : 'Gate Extra (Release / Source build)'}
                          </option>
                          <option value="official">
                            {locale === 'zh-CN'
                              ? 'Gate 官方版（Release / 可选源码编译）'
                              : 'Official Gate (Release / Source build)'}
                          </option>
                        </select>
                        {installKernel !== 'gate_extra' && !installBuildFromSource && (
                          <Input
                            mono
                            value={installVersion}
                            onChange={(e) => setInstallVersion(e.target.value)}
                            placeholder="latest"
                            className="max-w-[120px]"
                          />
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={installing}
                          onClick={() => void handleInstallBinary()}
                        >
                          {installKernel === 'both'
                            ? locale === 'zh-CN'
                              ? '同时安装两个内核'
                              : 'Install Both'
                            : installBuildFromSource
                              ? locale === 'zh-CN'
                                ? '按当前环境编译安装'
                                : 'Build for Host Env'
                              : t('settings.mgr.installBtn')}
                        </Button>
                      </div>

                      <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={installBuildFromSource}
                          onChange={(e) => setInstallBuildFromSource(e.target.checked)}
                        />
                        <span>
                          {locale === 'zh-CN'
                            ? '强制按当前系统环境（GOOS/GOARCH）从源码编译（不勾选则优先下载 GitHub Releases 预编译包）'
                            : 'Force compile from source for host GOOS/GOARCH (unchecked: prefer prebuilt GitHub Releases)'}
                        </span>
                      </label>
                    </div>
                  </FormRow>
                </div>
              ) : (
                <div className="space-y-3 py-4">
                  <SectionHeader title={t('settings.mgr.externalTitle')} bordered={false} />
                  <FormRow
                    label={t('settings.mgr.externalApiBind')}
                    hint={t('settings.mgr.externalApiBindHint')}
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          mono
                          value={manager.externalApiBind}
                          onChange={(e) =>
                            updateManager((m) => ({
                              ...m,
                              externalApiBind: e.target.value,
                            }))
                          }
                          placeholder={DEFAULT_GATE_API_BIND}
                          className="min-w-[240px] flex-1"
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={testingExternal}
                          onClick={() => void handleTestExternalConnection()}
                        >
                          {t('settings.mgr.externalTestBtn')}
                        </Button>
                      </div>
                      {externalApiPublic && (
                        <InlineAlert variant="warn" compact>
                          {t('settings.int.apiPublicWarn')}
                        </InlineAlert>
                      )}
                      {status?.runtimeMode === 'external' && (
                        <InlineAlert
                          variant={status.gateApi.connected ? 'ok' : 'warn'}
                          compact
                        >
                          {status.gateApi.connected
                            ? t('settings.mgr.externalConnected', {
                                bind:
                                  status.gateApi.bind ||
                                  manager.externalApiBind ||
                                  DEFAULT_GATE_API_BIND,
                                version: status.gateVersion
                                  ? ` · ${status.gateVersion}`
                                  : '',
                              })
                            : t('settings.mgr.externalDisconnected', {
                                bind:
                                  status.gateApi.bind ||
                                  manager.externalApiBind ||
                                  DEFAULT_GATE_API_BIND,
                              })}
                        </InlineAlert>
                      )}
                    </div>
                  </FormRow>
                </div>
              )}

              {/* Paths & Supervision */}
              <div className="space-y-3 py-4">
                <SectionHeader
                  title={
                    manager.runtimeMode === 'managed'
                      ? t('settings.mgr.processTitle')
                      : t('settings.mgr.sharedTitle')
                  }
                  bordered={false}
                />
                <FormRow label={t('settings.mgr.configPath')}>
                  <Input
                    mono
                    value={manager.configPath}
                    onChange={(e) =>
                      updateManager((m) => ({ ...m, configPath: e.target.value }))
                    }
                    className="max-w-lg"
                  />
                </FormRow>
                {manager.runtimeMode === 'managed' && (
                  <>
                    <FormRow label={t('settings.mgr.workingDir')}>
                      <Input
                        mono
                        value={manager.workingDir}
                        onChange={(e) =>
                          updateManager((m) => ({ ...m, workingDir: e.target.value }))
                        }
                        className="max-w-lg"
                      />
                    </FormRow>
                    <FormRow label={t('settings.mgr.extraArgs')}>
                      <Input
                        mono
                        value={extraArgsText}
                        onChange={(e) => {
                          setExtraArgsText(e.target.value);
                          setManagerDirty(true);
                        }}
                        placeholder="-d"
                        className="max-w-lg"
                      />
                    </FormRow>
                    <FormRow label={t('settings.mgr.restartDelay')}>
                      <Input
                        mono
                        type="number"
                        value={manager.restartDelayMs}
                        onChange={(e) =>
                          updateManager((m) => ({
                            ...m,
                            restartDelayMs: Number(e.target.value),
                          }))
                        }
                        className="max-w-xs"
                      />
                    </FormRow>
                  </>
                )}
                <FormRow label={t('settings.mgr.probeInterval')}>
                  <Input
                    mono
                    type="number"
                    value={manager.slpProbeIntervalSec}
                    onChange={(e) =>
                      updateManager((m) => ({
                        ...m,
                        slpProbeIntervalSec: Number(e.target.value),
                      }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
                <FormRow label={t('settings.mgr.maxBackups')}>
                  <Input
                    mono
                    type="number"
                    value={manager.maxBackups}
                    onChange={(e) =>
                      updateManager((m) => ({ ...m, maxBackups: Number(e.target.value) }))
                    }
                    className="max-w-xs"
                  />
                </FormRow>
                {manager.runtimeMode === 'managed' && (
                  <>
                    <FormRow label={t('settings.mgr.autoStart')}>
                      <div className="pt-1">
                        <Switch
                          checked={manager.autoStart}
                          onChange={(v) => updateManager((m) => ({ ...m, autoStart: v }))}
                        />
                      </div>
                    </FormRow>
                    <FormRow label={t('settings.mgr.autoRestart')}>
                      <div className="pt-1">
                        <Switch
                          checked={manager.autoRestart}
                          onChange={(v) => updateManager((m) => ({ ...m, autoRestart: v }))}
                        />
                      </div>
                    </FormRow>
                  </>
                )}
                <FormRow label={t('settings.mgr.apiTokenEnabled')}>
                  <div className="pt-1">
                    <Switch
                      checked={manager.panelApiTokenEnabled}
                      onChange={(v) =>
                        updateManager((m) => ({ ...m, panelApiTokenEnabled: v }))
                      }
                    />
                  </div>
                </FormRow>
              </div>
            </div>
          </Panel>
        )}

        {/* TAB 7: Account & Security (账号与安全) */}
        {activeTab === 'security' && (
          <div className="space-y-4">
            <Panel padding="none">
              <PanelHeader
                title={t('settings.security.sessionInfo')}
                subtitle={t('settings.security.signOutDesc')}
                actions={
                  <Button
                    size="sm"
                    variant="outline"
                    loading={loggingOut}
                    onClick={() => void handleLogout()}
                  >
                    {t('auth.signOut')}
                  </Button>
                }
              />
              <KeyValueGrid
                bordered={false}
                columns={3}
                items={[
                  {
                    label: t('auth.currentUser'),
                    value: user?.username ?? '—',
                    mono: true,
                  },
                  {
                    label: t('settings.security.accountCreated'),
                    value: formatDateTime(user?.createdAt),
                    mono: true,
                  },
                  {
                    label: t('settings.security.sessionExpires'),
                    value: formatDateTime(expiresAt),
                    mono: true,
                  },
                ]}
              />
            </Panel>

            <form onSubmit={handleChangePassword} className="space-y-4">
              <Panel padding="none">
                <PanelHeader title={t('auth.changePasswordTitle')} />
                <div className="space-y-3 p-4">
                  {passwordError && (
                    <InlineAlert variant="danger" compact>
                      {passwordError}
                    </InlineAlert>
                  )}
                  <FormRow
                    label={t('auth.currentPassword')}
                    htmlFor="settings-current-password"
                    required
                  >
                    <Input
                      id="settings-current-password"
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => {
                        setCurrentPassword(e.target.value);
                        if (passwordError) setPasswordError(null);
                      }}
                      className="max-w-sm"
                      required
                    />
                  </FormRow>
                  <FormRow
                    label={t('auth.newPassword')}
                    htmlFor="settings-new-password"
                    hint={t('setup.passwordHint')}
                    required
                  >
                    <Input
                      id="settings-new-password"
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (passwordError) setPasswordError(null);
                      }}
                      className="max-w-sm"
                      required
                    />
                  </FormRow>
                  <FormRow
                    label={t('auth.confirmNewPassword')}
                    htmlFor="settings-confirm-password"
                    required
                  >
                    <Input
                      id="settings-confirm-password"
                      type="password"
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={(e) => {
                        setConfirmNewPassword(e.target.value);
                        if (passwordError) setPasswordError(null);
                      }}
                      className="max-w-sm"
                      required
                    />
                  </FormRow>
                </div>
              </Panel>

              {/* Sticky Save Bar for Security Tab */}
              <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
                <div className="text-[12px] text-[var(--text-secondary)]">
                  {t('auth.accountSecurity')}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!passwordFormDirty || changingPassword}
                    onClick={() => {
                      setCurrentPassword('');
                      setNewPassword('');
                      setConfirmNewPassword('');
                      setPasswordError(null);
                    }}
                  >
                    {t('action.reset')}
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    disabled={!currentPassword || !newPassword || !confirmNewPassword}
                    loading={changingPassword}
                  >
                    {changingPassword
                      ? t('auth.updatingPassword')
                      : t('auth.updatePassword')}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* TAB 8: Security Events & Audit Log */}
        {activeTab === 'audit' && <SecurityAuditPanel />}

        {/* Sticky Save Bar for Gate & Manager Tabs */}
        {activeTab !== 'security' && activeTab !== 'audit' && (
          <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
            <div className="text-[12px] text-[var(--text-secondary)]">
              {activeTab === 'manager' ? (
                managerDirty ? (
                  <StatusDot size="sm" status="warn" label={t('routing.unsavedChanges')} />
                ) : (
                  <span>{t('toast.saved')}</span>
                )
              ) : gateDirty ? (
                <StatusDot size="sm" status="warn" label={t('routing.unsavedChanges')} />
              ) : (
                <span>{t('toast.saved')}</span>
              )}
            </div>
            {activeTab === 'manager' ? (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!managerDirty || savingManager}
                  onClick={() => void loadAll()}
                >
                  {t('action.discard')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!managerDirty}
                  loading={savingManager}
                  onClick={() => void handleSaveManager()}
                >
                  {t('action.saveAndApply')}
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!gateDirty || savingGate}
                  onClick={() => void loadAll()}
                >
                  {t('action.discard')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!gateDirty}
                  loading={savingGate}
                  onClick={() => void handleSaveGate(false)}
                >
                  {t('action.save')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!gateDirty}
                  loading={savingGate}
                  onClick={() => void handleSaveGate(true)}
                >
                  {t('action.saveAndApply')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
