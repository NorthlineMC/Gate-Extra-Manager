import React, { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  Gauge,
  GitBranch,
  LogOut,
  Menu,
  Moon,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  Settings,
  Shield,
  Sparkles,
  Square,
  Sun,
  Terminal,
  User,
  Users,
  X,
} from 'lucide-react';
import { useI18n, type TranslationKey } from '../i18n';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useAppState } from '../context/AppStateContext';
import { cn, formatUptime } from '../lib/cn';
import {
  Button,
  ConfirmModal,
  InlineAlert,
  MonoText,
  StatusDot,
  type StatusTone,
} from './ui/Primitives';

interface NavItem {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  labelKey: TranslationKey;
  end?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', icon: Activity, labelKey: 'nav.overview', end: true },
  { to: '/listeners', icon: GitBranch, labelKey: 'nav.listeners' },
  { to: '/insights', icon: Gauge, labelKey: 'nav.insights' },
  { to: '/nodes', icon: Server, labelKey: 'nav.nodes' },
  { to: '/players', icon: Users, labelKey: 'nav.players' },
  { to: '/motd', icon: Sparkles, labelKey: 'nav.motd' },
  { to: '/console', icon: Terminal, labelKey: 'nav.console' },
  { to: '/config', icon: FileCode2, labelKey: 'nav.config' },
  { to: '/settings', icon: Settings, labelKey: 'nav.settings' },
];

const GateLogo: React.FC<{ className?: string }> = ({ className }) => (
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

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();
  const {
    status,
    wsStatus,
    runtimeBusy,
    unreadConsoleErrors,
    configUnsaved,
    runRuntimeAction,
  } = useAppState();
  const location = useLocation();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'stop' | 'restart' | null>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [userMenuOpen]);

  const currentNav =
    location.pathname.startsWith('/routing')
      ? NAV_ITEMS[1]
      : (NAV_ITEMS.find((item) =>
          item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
        ) ?? NAV_ITEMS[0]);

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
  const displayVersion = status?.gateVersion || status?.binary?.version || null;
  const onlinePlayers = status?.summary.onlinePlayers ?? 0;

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

  const statusLabel =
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

  const modeText = status?.proxyMode === 'lite' ? t('mode.lite') : t('mode.proxy');
  const runtimeModeText = isExternal
    ? t('runtime.external')
    : isBinaryMissing
      ? t('runtime.binaryMissing')
      : t('runtime.managed');

  const handleConfirmRuntime = async () => {
    if (!confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    await runRuntimeAction(action);
  };

  const renderSidebarContent = (isMobile = false) => {
    const showExpanded = !collapsed || isMobile;

    return (
      <div className="flex h-full flex-col">
        {/* Brand header — full "Gate Manager" with zero truncation */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] px-3">
          <button
            type="button"
            onClick={() => {
              navigate('/');
              if (isMobile) setMobileOpen(false);
            }}
            className="flex items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-[4px]"
          >
            <GateLogo className="h-6 w-6 shrink-0" />
            {showExpanded && (
              <div className="leading-tight">
                <div className="whitespace-nowrap text-[14px] font-semibold leading-5 tracking-[-0.01em] text-[var(--text-primary)]">
                  {t('app.name')}
                </div>
                {displayVersion && (
                  <MonoText muted size="xs" className="block leading-3">
                    {displayVersion}
                  </MonoText>
                )}
              </div>
            )}
          </button>

          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label={t('action.close')}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              title={collapsed ? t('app.expandSidebar') : t('app.collapseSidebar')}
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] lg:inline-flex"
            >
              {collapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
            </button>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const showPlayerCount =
              item.to === '/players' && status?.proxyMode === 'proxy' && onlinePlayers > 0;
            const showConsoleDot = item.to === '/console' && unreadConsoleErrors > 0;
            const showConfigDot = item.to === '/config' && configUnsaved;

            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => isMobile && setMobileOpen(false)}
                title={!showExpanded ? t(item.labelKey) : undefined}
                className={({ isActive }) =>
                  cn(
                    'group relative flex h-8 items-center gap-2.5 rounded-[4px] px-2.5 text-[13px] font-medium transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    isActive
                      ? 'bg-[var(--accent-subtle)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]',
                    !showExpanded && 'justify-center px-0',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r-[2px] bg-[var(--accent)]"
                      />
                    )}
                    <Icon className="h-4 w-4 shrink-0" />
                    {showExpanded && (
                      <span className="min-w-0 flex-1 truncate">{t(item.labelKey)}</span>
                    )}
                    {showExpanded && showPlayerCount && (
                      <MonoText size="xs" muted className="text-[var(--accent-fg)]">
                        {onlinePlayers}
                      </MonoText>
                    )}
                    {showConsoleDot && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]',
                          !showExpanded && 'absolute right-2 top-2',
                        )}
                      />
                    )}
                    {showConfigDot && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]',
                          !showExpanded && 'absolute right-2 top-2',
                        )}
                      />
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>

        {/* Footer telemetry strip */}
        <div className="border-t border-[var(--border-default)] px-3 py-2.5">
          {!showExpanded ? (
            <div className="flex flex-col items-center gap-2">
              <StatusDot
                size="sm"
                tone={
                  wsStatus === 'connected'
                    ? 'ok'
                    : wsStatus === 'reconnecting'
                      ? 'warn'
                      : 'danger'
                }
                pulse={wsStatus === 'reconnecting'}
              />
              <StatusDot size="sm" tone={apiTone} />
            </div>
          ) : (
            <div className="space-y-1.5 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <StatusDot
                  size="sm"
                  tone={
                    wsStatus === 'connected'
                      ? 'ok'
                      : wsStatus === 'reconnecting'
                        ? 'warn'
                        : 'danger'
                  }
                  pulse={wsStatus === 'reconnecting'}
                  label={
                    wsStatus === 'connected'
                      ? t('ws.connected')
                      : wsStatus === 'reconnecting'
                        ? t('ws.reconnecting')
                        : t('ws.disconnected')
                  }
                />
                <MonoText muted size="xs">
                  WS
                </MonoText>
              </div>
              <div className="flex items-center justify-between gap-2">
                <StatusDot size="sm" tone={apiTone} label={apiLabel} />
                <MonoText muted size="xs" className="truncate">
                  {status?.gateApi.bind || '—'}
                </MonoText>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          'sticky top-0 hidden h-screen shrink-0 border-r border-[var(--border-default)] bg-[var(--bg-surface)] transition-[width] duration-150 lg:block',
          collapsed ? 'w-[60px]' : 'w-[236px]',
        )}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer (solid overlay, zero blur) */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-[var(--bg-overlay)] lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileOpen(false);
          }}
        >
          <aside className="h-full w-[240px] border-r border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-modal)]">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact Top Command Bar */}
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4">
          {/* Left: Mobile Menu + Page Title + Truthful Status (dot+text) + Plain-Text Mode */}
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label={t('app.openMenu')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            <span className="truncate text-[14px] font-semibold leading-5 text-[var(--text-primary)]">
              {t(currentNav.labelKey)}
            </span>

            <span className="hidden h-3.5 w-px bg-[var(--border-default)] sm:inline-block" />

            {/* Single-source-of-truth Runtime & Gate API status (dot + text) */}
            <div className="hidden items-center gap-3 sm:flex">
              <StatusDot
                tone={runtimeTone}
                pulse={isTransitioning}
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <span>{statusLabel}</span>
                    {isRunning && status && status.uptimeSeconds !== null && (
                      <MonoText muted size="xs" className="hidden xl:inline">
                        {formatUptime(status.uptimeSeconds, locale)}
                      </MonoText>
                    )}
                  </span>
                }
              />

              {/* Show Gate API status truthfully alongside runtime state */}
              {status && (isDegradedRunning || apiEnabled) && (
                <button
                  type="button"
                  onClick={() =>
                    navigate(isExternal ? '/settings?tab=manager' : '/settings?tab=integrations')
                  }
                  title={status.gateApi.bind || undefined}
                  className="hidden items-center rounded-[4px] px-1 py-0.5 transition-colors hover:bg-[var(--state-hover-bg)] xl:inline-flex"
                >
                  <StatusDot size="sm" tone={apiTone} label={apiLabel} />
                </button>
              )}
            </div>

            {/* Mode & Runtime Mode as plain text */}
            <div className="hidden items-center gap-1.5 text-[12px] text-[var(--text-secondary)] md:flex">
              <span className="text-[var(--border-strong)]">·</span>
              <button
                type="button"
                onClick={() => navigate('/routing')}
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                {modeText}
              </button>
              <span className="text-[var(--border-strong)]">/</span>
              <button
                type="button"
                onClick={() => navigate('/settings?tab=manager')}
                title={
                  isExternal
                    ? t('runtime.externalTooltip')
                    : isBinaryMissing
                      ? t('runtime.binaryMissingTooltip')
                      : t('runtime.managedTooltip')
                }
                className={cn(
                  'transition-colors hover:text-[var(--text-primary)]',
                  isBinaryMissing && 'text-[var(--status-warn)]',
                )}
              >
                {runtimeModeText}
              </button>
            </div>
          </div>

          {/* Right: Consistent Actions + Theme + Language + User Menu */}
          <div className="flex shrink-0 items-center gap-1.5">
            {/* Lifecycle Actions */}
            <div className="flex items-center gap-1">
              {canControlProcess && (
                <>
                  {!isRunning ? (
                    <Button
                      size="sm"
                      variant="primary"
                      loading={runtimeBusy === 'start'}
                      disabled={runtimeBusy !== null || isTransitioning || isBinaryMissing}
                      title={
                        isBinaryMissing ? t('runtime.binaryMissingTooltip') : t('action.start')
                      }
                      onClick={() => void runRuntimeAction('start')}
                    >
                      <Play className="h-3 w-3 fill-current" />
                      <span className="hidden xl:inline">{t('action.start')}</span>
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="danger"
                      loading={runtimeBusy === 'stop'}
                      disabled={runtimeBusy !== null || isTransitioning}
                      title={t('action.stop')}
                      onClick={() => setConfirmAction('stop')}
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span className="hidden xl:inline">{t('action.stop')}</span>
                    </Button>
                  )}

                  <Button
                    size="sm"
                    variant="secondary"
                    loading={runtimeBusy === 'restart'}
                    disabled={runtimeBusy !== null || isTransitioning || isBinaryMissing}
                    title={
                      isBinaryMissing ? t('runtime.binaryMissingTooltip') : t('action.restart')
                    }
                    onClick={() => setConfirmAction('restart')}
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </Button>
                </>
              )}

              <Button
                size="sm"
                variant="secondary"
                loading={runtimeBusy === 'reload'}
                disabled={runtimeBusy !== null || !canReload}
                title={t('action.reload')}
                onClick={() => void runRuntimeAction('reload')}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>

            <span className="mx-0.5 h-4 w-px bg-[var(--border-default)]" />

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>

            {/* Language Switcher */}
            <div
              role="group"
              aria-label={t('lang.switch')}
              className="inline-flex h-7 items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-0.5 text-[11px] font-medium"
            >
              <button
                type="button"
                onClick={() => setLocale('zh-CN')}
                className={cn(
                  'h-full rounded-[3px] px-1.5 transition-colors',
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
                  'h-full rounded-[3px] px-1.5 transition-colors',
                  locale === 'en-US'
                    ? 'bg-[var(--accent)] text-[var(--text-on-accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                EN
              </button>
            </div>

            {/* Current User Menu with Logout */}
            <div ref={userMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--state-hover-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <User className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span className="hidden max-w-[100px] truncate font-mono sm:inline">
                  {user?.username || 'admin'}
                </span>
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-48 overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-popover)]"
                >
                  <div className="border-b border-[var(--border-muted)] bg-[var(--bg-subtle)] px-3 py-2">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {t('auth.currentUser')}
                    </div>
                    <MonoText size="sm" className="block truncate font-semibold">
                      {user?.username || 'admin'}
                    </MonoText>
                  </div>
                  <div className="p-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigate('/settings?tab=security');
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] transition-colors hover:bg-[var(--state-hover-bg)]"
                    >
                      <Shield className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>{t('auth.accountSecurity')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUserMenuOpen(false);
                        void logout('manual');
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-[12px] text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger-bg)]"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t('auth.signOut')}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Global Restart-Required Alert */}
        {status?.restartRequired && (
          <div className="mx-auto w-full max-w-[1440px] px-4 pt-3">
            <InlineAlert
              variant="warn"
              compact
              action={
                canControlProcess ? (
                  <Button
                    size="xs"
                    variant="primary"
                    loading={runtimeBusy === 'restart'}
                    onClick={() => setConfirmAction('restart')}
                  >
                    <RotateCw className="h-3 w-3" />
                    {t('banner.restartNow')}
                  </Button>
                ) : undefined
              }
            >
              {canControlProcess
                ? t('banner.restartRequired')
                : t('banner.restartRequiredExternal')}
            </InlineAlert>
          </div>
        )}

        {/* Active Page Container */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4">{children}</main>
      </div>

      {/* Confirmation Modal for Stop / Restart */}
      <ConfirmModal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        onConfirm={handleConfirmRuntime}
        danger={confirmAction === 'stop'}
        loading={runtimeBusy !== null}
        title={
          confirmAction === 'stop' ? t('confirm.stopTitle') : t('confirm.restartTitle')
        }
        description={
          confirmAction === 'stop'
            ? onlinePlayers > 0
              ? t('confirm.stopDesc', { count: onlinePlayers })
              : t('confirm.stopDescZero')
            : onlinePlayers > 0
              ? t('confirm.restartDesc', { count: onlinePlayers })
              : t('confirm.restartDescZero')
        }
        confirmLabel={
          confirmAction === 'stop' ? t('action.stop') : t('action.restart')
        }
        cancelLabel={t('action.cancel')}
      />
    </div>
  );
};
