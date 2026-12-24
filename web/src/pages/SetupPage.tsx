import React, { useMemo, useState } from 'react';
import { Check, Moon, RefreshCw, Sun } from 'lucide-react';
import {
  ADMIN_USERNAME_REGEX,
  DEFAULT_GATE_API_BIND,
  isLoopbackHost,
  parseHostPort,
  type PortRole,
  type SetupInstallGateMode,
} from '@gate-manager/shared';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { useTheme } from '../context/ThemeContext';
import { ApiClientError } from '../lib/api';
import { cn } from '../lib/cn';
import {
  Badge,
  Button,
  DataTable,
  FormRow,
  InlineAlert,
  Input,
  KeyValueGrid,
  MonoText,
  Panel,
  PanelHeader,
  StatusDot,
  Td,
  Th,
} from '../components/ui/Primitives';

const GateMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <rect
      x="1.5"
      y="1.5"
      width="25"
      height="25"
      rx="5"
      stroke="var(--accent-fg)"
      strokeWidth="1.5"
    />
    <path
      d="M8 20V11.5C8 9.567 9.567 8 11.5 8H16.5C18.433 8 20 9.567 20 11.5V20"
      stroke="var(--accent-fg)"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <path
      d="M11.5 20V14C11.5 13.172 12.172 12.5 13 12.5H15C15.828 12.5 16.5 13.172 16.5 14V20"
      stroke="var(--text-secondary)"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  </svg>
);

export const SetupPage: React.FC = () => {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { setupStatus, refreshSetupStatus, completeSetup } = useAuth();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [rechecking, setRechecking] = useState(false);

  // Step 2: Admin credentials
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [step2Error, setStep2Error] = useState<string | null>(null);

  // Step 3: Gate installation & Gate API bind
  const [installGate, setInstallGate] = useState<SetupInstallGateMode>(() =>
    setupStatus?.gateExtraAvailable
      ? 'gate_extra'
      : setupStatus?.gateBinaryFound
        ? 'none'
        : 'official',
  );
  const [gateApiBind, setGateApiBind] = useState<string>(
    () => setupStatus?.gateApiBind || DEFAULT_GATE_API_BIND,
  );
  const [confirmPublicApi, setConfirmPublicApi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const checks = setupStatus?.checks ?? [];
  const ports = setupStatus?.ports ?? [];

  const hasBlockingEnvError = useMemo(
    () => checks.some((c) => !c.ok && c.severity === 'error'),
    [checks],
  );

  const parsedApiBind = useMemo(() => parseHostPort(gateApiBind.trim()), [gateApiBind]);
  const isApiBindPublic = useMemo(() => {
    if (!parsedApiBind) return false;
    return !isLoopbackHost(parsedApiBind.host);
  }, [parsedApiBind]);

  const roleLabel = (role: PortRole): string => {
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

  const checkLabel = (id: string, fallback: string): string => {
    switch (id) {
      case 'node_version':
        return t('setup.check.node_version');
      case 'os_arch':
        return t('setup.check.os_arch');
      case 'data_dir_writable':
        return t('setup.check.data_dir_writable');
      case 'gate_binary':
        return t('setup.check.gate_binary');
      case 'gate_extra_binary':
        return t('setup.check.gate_extra_binary');
      case 'go_toolchain':
        return t('setup.check.go_toolchain');
      case 'port_web_panel':
        return t('setup.check.port_web_panel');
      case 'port_gate_api':
        return t('setup.check.port_gate_api');
      case 'port_health_service':
        return t('setup.check.port_health_service');
      case 'port_mc_proxy':
        return t('setup.check.port_mc_proxy');
      default:
        return fallback;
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

  const handleRecheck = async () => {
    setRechecking(true);
    try {
      await refreshSetupStatus();
    } finally {
      setRechecking(false);
    }
  };

  const validateStep2 = (): boolean => {
    const trimmed = adminUsername.trim();
    if (!ADMIN_USERNAME_REGEX.test(trimmed)) {
      setStep2Error(t('setup.errUsername'));
      return false;
    }
    if (adminPassword.length < 8) {
      setStep2Error(t('setup.errPasswordLength'));
      return false;
    }
    if (adminPassword !== confirmPassword) {
      setStep2Error(t('setup.errPasswordMismatch'));
      return false;
    }
    setStep2Error(null);
    return true;
  };

  const handleNext = () => {
    if (step === 1) {
      if (hasBlockingEnvError) return;
      setStep(2);
    } else if (step === 2) {
      if (validateStep2()) {
        setStep(3);
      }
    }
  };

  const handleFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!validateStep2()) {
      setStep(2);
      return;
    }

    const trimmedBind = gateApiBind.trim() || DEFAULT_GATE_API_BIND;
    const parsed = parseHostPort(trimmedBind);
    if (!parsed) {
      setSubmitError(t('listeners.validation.invalidPortRange'));
      return;
    }
    if (!isLoopbackHost(parsed.host) && !confirmPublicApi) {
      setSubmitError(t('setup.gateApiPublicWarn'));
      return;
    }

    setSubmitting(true);
    try {
      await completeSetup({
        adminUsername: adminUsername.trim(),
        adminPassword,
        gateApiBind: trimmedBind,
        allowPublicApiBind: !isLoopbackHost(parsed.host) ? confirmPublicApi : undefined,
        runtimeMode: 'managed',
        installGate,
      });
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'SETUP_ALREADY_COMPLETED') {
        setSubmitError(t('setup.alreadyInitialized'));
        await refreshSetupStatus();
      } else {
        setSubmitError(err instanceof ApiClientError ? err.message : String(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const steps = [
    { num: 1 as const, label: t('setup.step1Title') },
    { num: 2 as const, label: t('setup.step2Title') },
    { num: 3 as const, label: t('setup.step3Title') },
  ];

  const installOptionLabel = (mode: SetupInstallGateMode): string => {
    if (mode === 'gate_extra') return t('setup.installGateExtra');
    if (mode === 'official') return t('setup.installOfficial');
    return t('setup.installSkip');
  };

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Compact top bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4">
        <div className="flex items-center gap-2">
          <GateMark className="h-6 w-6 shrink-0" />
          <span className="whitespace-nowrap text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {t('app.name')}
          </span>
          <span className="text-[var(--border-strong)]">/</span>
          <span className="text-[13px] text-[var(--text-secondary)]">{t('setup.title')}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <div
            role="group"
            aria-label={t('lang.switch')}
            className="inline-flex h-7 items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-0.5 text-[12px] font-medium"
          >
            <button
              type="button"
              onClick={() => setLocale('zh-CN')}
              className={cn(
                'h-full rounded-[3px] px-2 transition-colors',
                locale === 'zh-CN'
                  ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              中
            </button>
            <button
              type="button"
              onClick={() => setLocale('en-US')}
              className={cn(
                'h-full rounded-[3px] px-2 transition-colors',
                locale === 'en-US'
                  ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              EN
            </button>
          </div>
        </div>
      </header>

      {/* Main wizard container */}
      <main className="mx-auto w-full max-w-[820px] flex-1 px-4 py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-[var(--text-primary)]">
              {t('setup.title')}
            </h1>
          </div>
          <MonoText muted size="sm">
            {t('setup.stepProgress', { current: step, total: 3 })}
          </MonoText>
        </div>

        {/* Flat 3-step indicator */}
        <ol className="mb-4 grid grid-cols-3 gap-px overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--border-default)] p-0">
          {steps.map((s) => {
            const isCurrent = step === s.num;
            const isDone = step > s.num;
            return (
              <li
                key={s.num}
                className={cn(
                  'flex items-center gap-2 bg-[var(--bg-surface)] px-3 py-2 text-[12px]',
                  isCurrent && 'bg-[var(--bg-subtle)] font-semibold text-[var(--text-primary)]',
                  !isCurrent && 'text-[var(--text-secondary)]',
                )}
              >
                <span
                  className={cn(
                    'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] border font-mono text-[11px] tabular-nums',
                    isDone
                      ? 'border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]'
                      : isCurrent
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--text-on-accent)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--text-muted)]',
                  )}
                >
                  {isDone ? <Check className="h-3 w-3" /> : s.num}
                </span>
                <span className="truncate">{s.label}</span>
              </li>
            );
          })}
        </ol>

        {/* STEP 1: Environment Check & Port Inventory */}
        {step === 1 && (
          <div className="space-y-4">
            {hasBlockingEnvError && (
              <InlineAlert variant="danger">{t('setup.stepErrorBlocked')}</InlineAlert>
            )}

            <Panel padding="none">
              <PanelHeader
                title={t('setup.step1Title')}
                meta={setupStatus?.dataDir ? <MonoText muted>{setupStatus.dataDir}</MonoText> : undefined}
                actions={
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={rechecking}
                    onClick={() => void handleRecheck()}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {rechecking ? t('setup.checking') : t('setup.recheck')}
                  </Button>
                }
              />
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t('setup.envTableItem')}</Th>
                    <Th>{t('setup.envTableStatus')}</Th>
                    <Th>{t('setup.envTableDetail')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {checks.map((item) => {
                    const tone = item.ok
                      ? 'ok'
                      : item.severity === 'error'
                        ? 'danger'
                        : item.severity === 'warn'
                          ? 'warn'
                          : 'neutral';
                    const statusText = item.ok
                      ? t('setup.checkOk')
                      : item.severity === 'error'
                        ? t('setup.checkError')
                        : item.severity === 'warn'
                          ? t('setup.checkWarn')
                          : t('setup.checkOptional');
                    return (
                      <tr key={item.id}>
                        <Td nowrap className="font-medium">
                          {checkLabel(item.id, item.label)}
                        </Td>
                        <Td nowrap>
                          <StatusDot tone={tone} label={statusText} />
                        </Td>
                        <Td muted className="break-all font-mono text-[12px]">
                          {item.detail || '—'}
                        </Td>
                      </tr>
                    );
                  })}
                  {checks.length === 0 && (
                    <tr>
                      <Td colSpan={3} muted align="center">
                        —
                      </Td>
                    </tr>
                  )}
                </tbody>
              </DataTable>
            </Panel>

            <Panel padding="none">
              <PanelHeader title={t('setup.portInventoryTitle')} />
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t('listeners.colPortRole')}</Th>
                    <Th>{t('listeners.colPortAddress')}</Th>
                    <Th>{t('listeners.colPortExposure')}</Th>
                    <Th>{t('setup.envTableStatus')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {ports.map((p, idx) => {
                    const ownerText = formatPortOwner(p.owner);
                    const isActiveWebPanel = p.role === 'web_panel' && p.inUse;
                    return (
                      <tr key={`${p.role}-${p.bind}-${idx}`}>
                        <Td nowrap>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-[var(--text-primary)]">
                              {roleLabel(p.role)}
                            </span>
                            {ownerText && (
                              <span className="text-[12px] text-[var(--text-muted)]">
                                ({ownerText})
                              </span>
                            )}
                          </div>
                        </Td>
                        <Td mono nowrap>
                          {p.bind || (p.port ? `:${p.port}` : '—')}
                        </Td>
                        <Td nowrap>
                          {p.publicExposed ? (
                            <span
                              className={cn(
                                'text-[12px]',
                                p.role === 'gate_api'
                                  ? 'font-medium text-[var(--status-warn)]'
                                  : 'text-[var(--text-secondary)]',
                              )}
                            >
                              {t('setup.portPublic')}
                            </span>
                          ) : (
                            <span className="text-[12px] text-[var(--text-secondary)]">
                              {t('setup.portLoopback')}
                            </span>
                          )}
                        </Td>
                        <Td nowrap>
                          <StatusDot
                            tone={
                              isActiveWebPanel
                                ? 'ok'
                                : p.inUse
                                  ? 'warn'
                                  : 'ok'
                            }
                            label={
                              isActiveWebPanel
                                ? t('setup.portActive')
                                : p.inUse
                                  ? t('setup.portInUse')
                                  : t('setup.portAvailable')
                            }
                          />
                        </Td>
                      </tr>
                    );
                  })}
                  {ports.length === 0 && (
                    <tr>
                      <Td colSpan={4} muted align="center">
                        —
                      </Td>
                    </tr>
                  )}
                </tbody>
              </DataTable>
            </Panel>

            <div className="flex items-center justify-end gap-2">
              <Button
                variant="primary"
                disabled={hasBlockingEnvError}
                onClick={handleNext}
              >
                {t('setup.next')}
              </Button>
            </div>
          </div>
        )}

        {/* STEP 2: Admin Account Creation */}
        {step === 2 && (
          <Panel padding="none">
            <PanelHeader
              title={t('setup.adminTitle')}
              subtitle={t('setup.adminDesc')}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleNext();
              }}
              className="space-y-4 p-4"
            >
              {step2Error && <InlineAlert variant="danger">{step2Error}</InlineAlert>}

              <div className="space-y-3">
                <FormRow
                  label={t('setup.username')}
                  htmlFor="setup-admin-username"
                  hint={t('setup.usernameHint')}
                  required
                >
                  <Input
                    id="setup-admin-username"
                    autoComplete="username"
                    value={adminUsername}
                    onChange={(e) => {
                      setAdminUsername(e.target.value);
                      if (step2Error) setStep2Error(null);
                    }}
                    placeholder={t('setup.usernamePlaceholder')}
                  />
                </FormRow>

                <FormRow
                  label={t('setup.password')}
                  htmlFor="setup-admin-password"
                  hint={t('setup.passwordHint')}
                  required
                >
                  <Input
                    id="setup-admin-password"
                    type="password"
                    autoComplete="new-password"
                    value={adminPassword}
                    onChange={(e) => {
                      setAdminPassword(e.target.value);
                      if (step2Error) setStep2Error(null);
                    }}
                    placeholder={t('setup.passwordPlaceholder')}
                  />
                </FormRow>

                <FormRow
                  label={t('setup.confirmPassword')}
                  htmlFor="setup-admin-confirm"
                  required
                >
                  <Input
                    id="setup-admin-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (step2Error) setStep2Error(null);
                    }}
                    placeholder={t('setup.confirmPasswordPlaceholder')}
                  />
                </FormRow>
              </div>

              <div className="flex items-center justify-between border-t border-[var(--border-muted)] pt-3">
                <Button variant="secondary" onClick={() => setStep(1)}>
                  {t('setup.back')}
                </Button>
                <Button type="submit" variant="primary">
                  {t('setup.next')}
                </Button>
              </div>
            </form>
          </Panel>
        )}

        {/* STEP 3: Gate Install & Port Configuration */}
        {step === 3 && (
          <form onSubmit={handleFinish} className="space-y-4">
            {submitError && <InlineAlert variant="danger">{submitError}</InlineAlert>}

            <Panel padding="none">
              <PanelHeader title={t('setup.gateSectionTitle')} />
              <div className="divide-y divide-[var(--border-muted)]">
                {/* Gate install choice */}
                <div className="p-4">
                  <FormRow
                    label={t('setup.installSource')}
                    hint={
                      <span>
                        {t('setup.installDir')}:{' '}
                        <MonoText muted>
                          {setupStatus?.dataDir
                            ? `${setupStatus.dataDir}/bin`
                            : t('setup.installDirValue')}
                        </MonoText>
                      </span>
                    }
                  >
                    <div className="space-y-2">
                      {/* Gate Extra option */}
                      <label
                        className={cn(
                          'flex items-start gap-2.5 rounded-[4px] border px-3 py-2 text-[13px] transition-colors',
                          !setupStatus?.gateExtraAvailable
                            ? 'cursor-not-allowed border-[var(--border-muted)] bg-[var(--bg-inset)] opacity-55'
                            : installGate === 'gate_extra'
                              ? 'cursor-pointer border-[var(--accent)] bg-[var(--accent-subtle)]'
                              : 'cursor-pointer border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]',
                        )}
                      >
                        <input
                          type="radio"
                          name="installGate"
                          value="gate_extra"
                          disabled={!setupStatus?.gateExtraAvailable}
                          checked={installGate === 'gate_extra'}
                          onChange={() => setInstallGate('gate_extra')}
                          className="mt-0.5 accent-[var(--accent)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-[var(--text-primary)]">
                              {t('setup.installGateExtra')}
                            </span>
                            {setupStatus?.gateExtraAvailable ? (
                              <Badge variant="ok">{t('setup.gateExtraDetected')}</Badge>
                            ) : (
                              <span className="text-[12px] text-[var(--text-muted)]">
                                {t('setup.gateExtraUnavailable')}
                              </span>
                            )}
                          </div>
                        </div>
                      </label>

                      {/* Official Gate download */}
                      <label
                        className={cn(
                          'flex cursor-pointer items-start gap-2.5 rounded-[4px] border px-3 py-2 text-[13px] transition-colors',
                          installGate === 'official'
                            ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                            : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]',
                        )}
                      >
                        <input
                          type="radio"
                          name="installGate"
                          value="official"
                          checked={installGate === 'official'}
                          onChange={() => setInstallGate('official')}
                          className="mt-0.5 accent-[var(--accent)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-[var(--text-primary)]">
                              {t('setup.installOfficial')}
                            </span>
                            {setupStatus?.gateBinaryFound && setupStatus.gateBinaryVersion && (
                              <Badge variant="neutral">
                                {t('setup.gateDetected', {
                                  version: setupStatus.gateBinaryVersion,
                                })}
                              </Badge>
                            )}
                          </div>
                        </div>
                      </label>

                      {/* Skip installation */}
                      <label
                        className={cn(
                          'flex cursor-pointer items-start gap-2.5 rounded-[4px] border px-3 py-2 text-[13px] transition-colors',
                          installGate === 'none'
                            ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                            : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]',
                        )}
                      >
                        <input
                          type="radio"
                          name="installGate"
                          value="none"
                          checked={installGate === 'none'}
                          onChange={() => setInstallGate('none')}
                          className="mt-0.5 accent-[var(--accent)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-[var(--text-primary)]">
                              {t('setup.installSkip')}
                            </span>
                            {setupStatus?.gateBinaryFound && setupStatus.gateBinaryPath && (
                              <MonoText muted size="xs">
                                {setupStatus.gateBinaryPath}
                              </MonoText>
                            )}
                          </div>
                        </div>
                      </label>
                    </div>
                  </FormRow>
                </div>

                {/* Gate Admin API bind */}
                <div className="space-y-3 p-4">
                  <FormRow
                    label={t('setup.gateApiBind')}
                    htmlFor="setup-gate-api-bind"
                    hint={t('setup.gateApiDefaultNote')}
                    error={
                      gateApiBind.trim() && !parsedApiBind
                        ? t('listeners.validation.invalidPortRange')
                        : undefined
                    }
                    required
                  >
                    <Input
                      id="setup-gate-api-bind"
                      mono
                      value={gateApiBind}
                      onChange={(e) => {
                        setGateApiBind(e.target.value);
                        setConfirmPublicApi(false);
                      }}
                      placeholder={DEFAULT_GATE_API_BIND}
                    />
                  </FormRow>

                  {isApiBindPublic && (
                    <InlineAlert variant="warn">
                      <div className="space-y-2">
                        <p className="m-0">{t('setup.gateApiPublicWarn')}</p>
                        <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[var(--text-primary)]">
                          <input
                            type="checkbox"
                            checked={confirmPublicApi}
                            onChange={(e) => setConfirmPublicApi(e.target.checked)}
                            className="accent-[var(--accent)]"
                          />
                          <span>{t('setup.gateApiConfirmPublic')}</span>
                        </label>
                      </div>
                    </InlineAlert>
                  )}
                </div>
              </div>
            </Panel>

            {/* Compact configuration summary */}
            <Panel padding="none">
              <PanelHeader title={t('setup.summaryTitle')} />
              <KeyValueGrid
                bordered={false}
                columns={3}
                dense
                items={[
                  {
                    label: t('setup.username'),
                    value: adminUsername.trim(),
                    mono: true,
                  },
                  {
                    label: t('setup.installSource'),
                    value: installOptionLabel(installGate),
                  },
                  {
                    label: t('setup.gateApiBind'),
                    value: gateApiBind.trim() || DEFAULT_GATE_API_BIND,
                    mono: true,
                  },
                ]}
              />
            </Panel>

            <div className="flex items-center justify-between">
              <Button variant="secondary" disabled={submitting} onClick={() => setStep(2)}>
                {t('setup.back')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={submitting}
                disabled={!parsedApiBind || (isApiBindPublic && !confirmPublicApi)}
              >
                {submitting ? t('setup.completing') : t('setup.complete')}
              </Button>
            </div>
          </form>
        )}
      </main>
    </div>
  );
};
