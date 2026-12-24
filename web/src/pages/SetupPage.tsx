import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Moon, RefreshCw, Sun } from 'lucide-react';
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
import {
  Button,
  DataTable,
  FormRow,
  InlineAlert,
  Input,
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
  const isZh = locale === 'zh-CN';
  const { theme, toggleTheme } = useTheme();
  const { setupStatus, refreshSetupStatus, completeSetup } = useAuth();

  const checks = setupStatus?.checks ?? [];
  const ports = setupStatus?.ports ?? [];

  const hasBlockingEnvError = useMemo(
    () => checks.some((c) => !c.ok && c.severity === 'error'),
    [checks],
  );
  const passedChecksCount = useMemo(() => checks.filter((c) => c.ok).length, [checks]);

  const [rechecking, setRechecking] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(hasBlockingEnvError);

  // Admin credentials (only required input for normal users)
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Auto-configured Gate installation & API bind (editable in Advanced)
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (hasBlockingEnvError) {
      setShowAdvanced(true);
      setSubmitError(t('setup.stepErrorBlocked'));
      return;
    }

    const u = adminUsername.trim();
    if (!ADMIN_USERNAME_REGEX.test(u)) {
      setSubmitError(
        isZh
          ? '用户名需为 3-32 位字母、数字、下划线、点或短横线'
          : 'Username must be 3-32 letters, numbers, _, ., or -',
      );
      return;
    }
    if (adminPassword.length < 8) {
      setSubmitError(isZh ? '密码长度不能少于 8 位' : 'Password must be at least 8 characters');
      return;
    }
    if (adminPassword !== confirmPassword) {
      setSubmitError(isZh ? '两次输入的密码不一致' : 'Passwords do not match');
      return;
    }
    if (!parsedApiBind) {
      setShowAdvanced(true);
      setSubmitError(
        isZh ? 'Gate 管理 API 地址格式无效（示例：127.0.0.1:9090）' : 'Invalid Gate Admin API bind (e.g. 127.0.0.1:9090)',
      );
      return;
    }
    if (isApiBindPublic && !confirmPublicApi) {
      setShowAdvanced(true);
      setSubmitError(
        isZh
          ? '请先勾选确认公网暴露风险，或改回 127.0.0.1:9090'
          : 'Confirm public exposure risk or use 127.0.0.1:9090',
      );
      return;
    }

    setSubmitting(true);
    try {
      await completeSetup({
        adminUsername: u,
        adminPassword,
        gateApiBind: gateApiBind.trim(),
        allowPublicApiBind: isApiBindPublic ? confirmPublicApi : false,
        runtimeMode: 'managed',
        installGate,
      });
    } catch (err) {
      setSubmitError(err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const selectedKernelLabel =
    installGate === 'gate_extra'
      ? isZh
        ? 'Gate Extra（本地已就绪）'
        : 'Gate Extra (Ready locally)'
      : installGate === 'official'
        ? isZh
          ? '自动下载官方 Gate 到 data/bin'
          : 'Auto-download official Gate to data/bin'
        : isZh
          ? '使用已有 Gate 程序'
          : 'Use existing Gate binary';

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Compact top bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4">
        <div className="flex items-center gap-2">
          <GateMark className="h-5 w-5" />
          <span className="text-[14px] font-semibold tracking-[-0.01em]">{t('app.name')}</span>
          <span className="text-[var(--text-muted)]">/</span>
          <span className="text-[13px] text-[var(--text-secondary)]">
            {isZh ? '初始配置' : 'Initial Setup'}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isZh ? '切换主题' : 'Toggle theme'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
          <div className="inline-flex h-7 overflow-hidden rounded-[4px] border border-[var(--border-default)] text-[12px]">
            <button
              type="button"
              onClick={() => setLocale('zh-CN')}
              className={`px-2 ${
                locale === 'zh-CN'
                  ? 'bg-[var(--accent)] font-medium text-white'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)]'
              }`}
            >
              中
            </button>
            <button
              type="button"
              onClick={() => setLocale('en-US')}
              className={`border-l border-[var(--border-default)] px-2 ${
                locale === 'en-US'
                  ? 'bg-[var(--accent)] font-medium text-white'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)]'
              }`}
            >
              EN
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[680px] flex-1 px-4 py-8 space-y-4">
        <div>
          <h1 className="m-0 text-[18px] font-semibold text-[var(--text-primary)]">
            {isZh ? '设置管理员账号以开始使用' : 'Create Admin Account to Get Started'}
          </h1>
          <p className="mt-1 mb-0 text-[13px] text-[var(--text-secondary)]">
            {isZh
              ? '运行环境与代理端口已自动检测并配置为安全默认值，只需设置登录账号和密码即可进入面板。'
              : 'Environment and default ports are auto-detected. Set your administrator credentials to launch the panel.'}
          </p>
        </div>

        {/* Auto-detected environment summary strip */}
        <Panel padding="md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
              <StatusDot
                tone={hasBlockingEnvError ? 'danger' : 'ok'}
                label={
                  hasBlockingEnvError
                    ? isZh
                      ? '环境检测存在异常，请展开查看'
                      : 'Environment issues detected'
                    : isZh
                      ? `环境检测通过 (${passedChecksCount}/${checks.length})`
                      : `Environment ready (${passedChecksCount}/${checks.length})`
                }
              />
              <span className="text-[var(--text-secondary)]">
                {isZh ? '转发内核：' : 'Kernel: '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {selectedKernelLabel}
                </strong>
              </span>
              <span className="text-[var(--text-secondary)]">
                {isZh ? '管理 API：' : 'Admin API: '}
                <MonoText>{gateApiBind}</MonoText>
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              loading={rechecking}
              onClick={() => void handleRecheck()}
            >
              <RefreshCw className="h-3 w-3" />
              {isZh ? '重新检测' : 'Recheck'}
            </Button>
          </div>
        </Panel>

        {/* Streamlined Admin Form */}
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <Panel padding="none">
            <PanelHeader title={isZh ? '管理员账号' : 'Administrator Account'} />
            <div className="space-y-3 p-4">
              <FormRow
                layout="left"
                labelWidth="md"
                required
                label={isZh ? '管理员用户名' : 'Admin Username'}
                hint={isZh ? '3-32 位字母、数字、下划线或短横线' : '3-32 characters (letters, digits, _, ., -)'}
              >
                <Input
                  value={adminUsername}
                  onChange={(e) => setAdminUsername(e.target.value)}
                  autoComplete="username"
                  required
                />
              </FormRow>

              <FormRow
                layout="left"
                labelWidth="md"
                required
                label={isZh ? '登录密码' : 'Password'}
                hint={isZh ? '使用 scrypt 安全哈希保存，不会明文存储' : 'Stored securely using scrypt hash'}
              >
                <Input
                  type="password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder={isZh ? '至少 8 位字符' : 'At least 8 characters'}
                  required
                />
              </FormRow>

              <FormRow
                layout="left"
                labelWidth="md"
                required
                label={isZh ? '确认密码' : 'Confirm Password'}
              >
                <Input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </FormRow>
            </div>
          </Panel>

          {/* Collapsible Environment Details & Advanced Config */}
          <Panel padding="none">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]"
            >
              <span className="inline-flex items-center gap-1.5">
                {showAdvanced ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
                {isZh ? '查看环境检测、Gate 安装与端口设置（可选）' : 'Environment Details, Gate Binary & Ports (Optional)'}
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {showAdvanced ? (isZh ? '收起' : 'Hide') : isZh ? '展开' : 'Expand'}
              </span>
            </button>

            {showAdvanced && (
              <div className="space-y-4 border-t border-[var(--border-default)] p-4">
                {/* Gate binary selection */}
                <div className="space-y-2">
                  <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                    {isZh ? '转发程序来源（存放于项目 data/bin 目录）' : 'Gate Binary Source (stored in project data/bin)'}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      disabled={!setupStatus?.gateExtraAvailable}
                      onClick={() => setInstallGate('gate_extra')}
                      className={`rounded-[6px] border p-2.5 text-left text-[12px] ${
                        installGate === 'gate_extra'
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)]'
                      } ${!setupStatus?.gateExtraAvailable ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      <div className="font-medium text-[var(--text-primary)]">Gate Extra</div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        {setupStatus?.gateExtraAvailable
                          ? isZh
                            ? '支持单进程多端口与 Hypixel 优化'
                            : 'Single-process multi-port + Hypixel'
                          : isZh
                            ? '未在 data/bin 检测到'
                            : 'Not found in data/bin'}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setInstallGate('official')}
                      className={`rounded-[6px] border p-2.5 text-left text-[12px] ${
                        installGate === 'official'
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)]'
                      }`}
                    >
                      <div className="font-medium text-[var(--text-primary)]">
                        {isZh ? '下载官方 Gate' : 'Download Official Gate'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        {isZh ? '从 GitHub Releases 安装到 data/bin' : 'Install from GitHub Releases'}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setInstallGate('none')}
                      className={`rounded-[6px] border p-2.5 text-left text-[12px] ${
                        installGate === 'none'
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)]'
                      }`}
                    >
                      <div className="font-medium text-[var(--text-primary)]">
                        {isZh ? '稍后配置' : 'Configure Later'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        {setupStatus?.gateBinaryFound
                          ? isZh
                            ? `使用现有程序 (${setupStatus.gateBinaryVersion ?? ''})`
                            : `Use existing (${setupStatus.gateBinaryVersion ?? ''})`
                          : isZh
                            ? '进入面板后再安装或指定路径'
                            : 'Install or set path after setup'}
                      </div>
                    </button>
                  </div>
                </div>

                {/* Gate Admin API bind */}
                <FormRow
                  layout="left"
                  labelWidth="md"
                  label={isZh ? 'Gate 管理 API 地址' : 'Gate Admin API Bind'}
                  hint={
                    isZh
                      ? '默认 127.0.0.1:9090，仅限本机访问，避免公网暴露'
                      : 'Defaults to 127.0.0.1:9090 (loopback only)'
                  }
                >
                  <Input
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
                  <InlineAlert variant="warning">
                    <label className="flex items-start gap-2 cursor-pointer text-[12px]">
                      <input
                        type="checkbox"
                        checked={confirmPublicApi}
                        onChange={(e) => setConfirmPublicApi(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        {isZh
                          ? '我了解非回环地址会将 Gate 内部管理 API 暴露到外部网络，并确认继续。'
                          : 'I understand binding to a non-loopback address exposes the internal Gate API.'}
                      </span>
                    </label>
                  </InlineAlert>
                )}

                {/* Environment Checks Table */}
                <div className="overflow-hidden rounded-[4px] border border-[var(--border-default)]">
                  <DataTable>
                    <thead>
                      <tr>
                        <Th>{isZh ? '检测项' : 'Check'}</Th>
                        <Th>{isZh ? '状态' : 'Status'}</Th>
                        <Th>{isZh ? '详情' : 'Detail'}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {checks.map((item) => (
                        <tr key={item.id}>
                          <Td className="font-medium">{checkLabel(item.id, item.label)}</Td>
                          <Td>
                            <StatusDot
                              size="sm"
                              tone={
                                item.ok
                                  ? 'ok'
                                  : item.severity === 'error'
                                    ? 'danger'
                                    : 'warn'
                              }
                              label={
                                item.ok
                                  ? isZh
                                    ? '通过'
                                    : 'Pass'
                                  : item.severity === 'error'
                                    ? isZh
                                      ? '异常'
                                      : 'Error'
                                    : isZh
                                      ? '警告'
                                      : 'Warn'
                              }
                            />
                          </Td>
                          <Td>
                            <MonoText muted size="xs">
                              {item.detail}
                            </MonoText>
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                </div>

                {/* 4-Role Port Summary */}
                {ports.length > 0 && (
                  <div className="overflow-hidden rounded-[4px] border border-[var(--border-default)]">
                    <DataTable>
                      <thead>
                        <tr>
                          <Th>{isZh ? '端口角色' : 'Port Role'}</Th>
                          <Th>{isZh ? '监听地址' : 'Address'}</Th>
                          <Th>{isZh ? '状态' : 'Status'}</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {ports.map((p, idx) => (
                          <tr key={`${p.role}-${p.bind}-${idx}`}>
                            <Td>
                              <span className="font-medium">{roleLabel(p.role)}</span>
                              {formatPortOwner(p.owner) && (
                                <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                                  ({formatPortOwner(p.owner)})
                                </span>
                              )}
                            </Td>
                            <Td>
                              <MonoText size="xs">{p.bind}</MonoText>
                            </Td>
                            <Td>
                              <StatusDot
                                size="sm"
                                tone={
                                  p.role === 'web_panel' && p.inUse
                                    ? 'ok'
                                    : p.inUse
                                      ? 'warn'
                                      : 'ok'
                                }
                                label={
                                  p.role === 'web_panel' && p.inUse
                                    ? t('setup.portActive')
                                    : p.inUse
                                      ? isZh
                                        ? '已占用'
                                        : 'In Use'
                                      : isZh
                                        ? '可用'
                                        : 'Available'
                                }
                              />
                            </Td>
                          </tr>
                        ))}
                      </tbody>
                    </DataTable>
                  </div>
                )}
              </div>
            )}
          </Panel>

          {submitError && <InlineAlert variant="danger">{submitError}</InlineAlert>}

          <div className="flex items-center justify-end gap-2">
            <Button type="submit" variant="primary" loading={submitting} disabled={submitting}>
              {submitting
                ? isZh
                  ? '正在初始化…'
                  : 'Initializing…'
                : isZh
                  ? '完成初始化并进入面板'
                  : 'Complete Setup'}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
};
