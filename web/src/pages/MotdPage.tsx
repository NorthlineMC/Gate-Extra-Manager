import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  Bold,
  Italic,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Strikethrough,
  Trash2,
  Underline,
  Upload,
} from 'lucide-react';
import {
  MINECRAFT_COLORS,
  convertAmpersandToSection,
  convertSectionToAmpersand,
  stripMinecraftFormatting,
  type LiteRoute,
  type MotdConfig,
  type PingResult,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import {
  Button,
  FormRow,
  InlineAlert,
  Input,
  MonoText,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  Skeleton,
  StatusDot,
  Switch,
  Textarea,
  Toolbar,
  UnderlineTabs,
  cn,
} from '../components/ui/Primitives';
import { MinecraftText } from '../components/MinecraftText';

const SYMBOLS = ['➞', '»', '«', '★', '⚡', '┃', '•', '✦', '✔', '♦', '⚔', '⛏'];

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function generateGradient(text: string, startHex: string, endHex: string): string {
  const chars = Array.from(text);
  if (chars.length === 0) return '';
  if (chars.length === 1) return `&${startHex.toUpperCase()}${chars[0]}`;
  const [r1, g1, b1] = hexToRgb(startHex);
  const [r2, g2, b2] = hexToRgb(endHex);
  return chars
    .map((ch, i) => {
      if (ch === ' ') return ' ';
      const t = i / (chars.length - 1);
      const hex = rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
      return `&${hex}${ch}`;
    })
    .join('');
}

function estimateMcLineWidth(line: string): number {
  const plain = stripMinecraftFormatting(line);
  let width = 0;
  for (const ch of plain) {
    if (ch === 'i' || ch === '!' || ch === '.' || ch === ',' || ch === ':' || ch === ';') {
      width += 2;
    } else if (ch === 'l' || ch === "'" || ch === '`') {
      width += 3;
    } else if (ch === ' ' || ch === 't' || ch === 'I' || ch === '[' || ch === ']') {
      width += 4;
    } else if (ch === '@' || ch === '~') {
      width += 7;
    } else if (ch.charCodeAt(0) > 255) {
      width += 9;
    } else {
      width += 6;
    }
  }
  return width;
}

function centerMcLine(line: string, targetWidth = 264): string {
  const trimmed = line.replace(/^\s+/, '');
  const w = estimateMcLineWidth(trimmed);
  if (w >= targetWidth) return trimmed;
  const spaces = Math.max(0, Math.floor((targetWidth - w) / 2 / 4));
  return `${' '.repeat(spaces)}${trimmed}`;
}

async function resizeImageTo64Png(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas not supported'));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.clearRect(0, 0, 64, 64);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, 64, 64);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

const DEFAULT_GATE_ICON_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="6" fill="#0d1117"/><path d="M16 48V24c0-5 4-9 9-9h14c5 0 9 4 9 9v24" stroke="#5b9ee3" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M25 48V32c0-3 2.5-5 5-5h4c2.5 0 5 2 5 5v16" stroke="#8b949e" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="32" cy="39" r="3.5" fill="#e6edf3"/></svg>`,
  );

export const MotdPage: React.FC = () => {
  const { t } = useI18n();
  const toast = useToast();
  const { status, refreshStatus } = useAppState();

  const [savedConfig, setSavedConfig] = useState<MotdConfig | null>(null);
  const [liteRoutes, setLiteRoutes] = useState<LiteRoute[]>([]);
  const [target, setTarget] = useState<string>('global');
  const [loading, setLoading] = useState(true);

  // Form state
  const [motd, setMotd] = useState('');
  const [showMaxPlayers, setShowMaxPlayers] = useState(1000);
  const [versionName, setVersionName] = useState('');
  const [favicon, setFavicon] = useState('');
  const [logPingRequests, setLogPingRequests] = useState(false);

  // Editor state
  const [editorMode, setEditorMode] = useState<'visual' | 'raw'>('visual');
  const [activeLine, setActiveLine] = useState<0 | 1>(0);
  const [customHex, setCustomHex] = useState('#5B9EE3');
  const [gradStart, setGradStart] = useState('#5B9EE3');
  const [gradEnd, setGradEnd] = useState('#3FB950');
  const [gradText, setGradText] = useState('Gate Network');
  const [previewName, setPreviewName] = useState('Minekube Gate');
  const [animateObfuscated, setAnimateObfuscated] = useState(true);

  const [saving, setSaving] = useState(false);
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [selfPingResult, setSelfPingResult] = useState<PingResult | null>(null);
  const [selfPinging, setSelfPinging] = useState(false);

  const line1Ref = useRef<HTMLInputElement>(null);
  const line2Ref = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadData = useCallback(async () => {
    try {
      const [motdRes, routingRes] = await Promise.all([
        api.getMotd(),
        api.getRouting().catch(() => null),
      ]);
      setSavedConfig(motdRes);
      if (routingRes) setLiteRoutes(routingRes.lite.routes);

      if (target === 'global') {
        setMotd(motdRes.motd);
        setShowMaxPlayers(motdRes.showMaxPlayers);
        setVersionName(motdRes.versionName);
        setFavicon(motdRes.favicon);
        setLogPingRequests(motdRes.logPingRequests);
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [target, t, toast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleTargetChange = (nextTarget: string) => {
    setTarget(nextTarget);
    if (nextTarget === 'global' && savedConfig) {
      setMotd(savedConfig.motd);
      setShowMaxPlayers(savedConfig.showMaxPlayers);
      setVersionName(savedConfig.versionName);
      setFavicon(savedConfig.favicon);
      setLogPingRequests(savedConfig.logPingRequests);
    } else if (nextTarget.startsWith('lite:')) {
      const idx = Number(nextTarget.slice(5));
      const route = liteRoutes[idx];
      if (route) {
        setMotd(route.fallback?.motd ?? '§cServer Offline\n§7Please check back soon!');
        setShowMaxPlayers(route.fallback?.players?.max ?? 0);
        setVersionName(route.fallback?.version?.name ?? 'Offline');
        setFavicon(route.fallback?.favicon ?? '');
      }
    }
  };

  const lines = useMemo(() => {
    const parts = motd.replace(/\r\n/g, '\n').split('\n');
    return [parts[0] ?? '', parts.slice(1).join('\n')];
  }, [motd]);

  const setLineValue = (idx: 0 | 1, val: string) => {
    if (idx === 0) {
      setMotd(lines[1] !== '' || motd.includes('\n') ? `${val}\n${lines[1]}` : val);
    } else {
      setMotd(`${lines[0]}\n${val}`);
    }
  };

  const insertToken = (token: string) => {
    if (editorMode === 'raw') {
      setMotd((prev) => prev + token);
      return;
    }
    const input = activeLine === 0 ? line1Ref.current : line2Ref.current;
    const currentLineText = lines[activeLine];
    if (input) {
      const start = input.selectionStart ?? currentLineText.length;
      const end = input.selectionEnd ?? currentLineText.length;
      const updated =
        currentLineText.slice(0, start) + token + currentLineText.slice(end);
      setLineValue(activeLine, updated);
      requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(start + token.length, start + token.length);
      });
    } else {
      setLineValue(activeLine, currentLineText + token);
    }
  };

  const handleSave = useCallback(
    async (reload: boolean) => {
      setSaving(true);
      try {
        if (target === 'global') {
          const res = await api.updateMotd({
            motd,
            showMaxPlayers,
            versionName,
            favicon,
            logPingRequests,
            reload,
          });
          setSavedConfig(res);
          if (res.restartRequired) {
            toast.warn(t('toast.savedRestartNeeded'));
          } else if (res.reloaded || (reload && res.hotReloadable)) {
            toast.success(t('toast.savedAndReloaded'));
          } else {
            toast.success(t('toast.saved'));
          }
        } else if (target.startsWith('lite:')) {
          const idx = Number(target.slice(5));
          const updatedRoutes = liteRoutes.map((r, i) =>
            i === idx
              ? {
                  host: r.host,
                  backend: r.backend,
                  strategy: r.strategy,
                  proxyProtocol: r.proxyProtocol,
                  tcpShieldRealIP: r.tcpShieldRealIP,
                  modifyVirtualHost: r.modifyVirtualHost,
                  cachePingTTL: r.cachePingTTL,
                  fallback: {
                    motd,
                    version: {
                      name: versionName || 'Offline',
                      protocol: r.fallback?.version?.protocol ?? -1,
                    },
                    players: {
                      online: r.fallback?.players?.online ?? 0,
                      max: showMaxPlayers,
                    },
                    favicon: favicon || undefined,
                  },
                }
              : {
                  host: r.host,
                  backend: r.backend,
                  strategy: r.strategy,
                  proxyProtocol: r.proxyProtocol,
                  tcpShieldRealIP: r.tcpShieldRealIP,
                  modifyVirtualHost: r.modifyVirtualHost,
                  cachePingTTL: r.cachePingTTL,
                  fallback: r.fallback,
                },
          );
          const res = await api.updateLiteRoutes({ routes: updatedRoutes, reload });
          setLiteRoutes(res.routes);
          if (res.hotReloadable) toast.success(t('toast.savedAndReloaded'));
          else toast.success(t('toast.saved'));
        }
        await refreshStatus();
      } catch (err) {
        toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [
      target,
      motd,
      showMaxPlayers,
      versionName,
      favicon,
      logPingRequests,
      liteRoutes,
      refreshStatus,
      t,
      toast,
    ],
  );

  // Ctrl+S shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSave]);

  const handleFileSelected = async (file: File | null) => {
    if (!file) return;
    setUploadingIcon(true);
    try {
      const resized = await resizeImageTo64Png(file);
      const res = await api.uploadFaviconDataUri(resized);
      setFavicon(res.favicon);
      toast.success(t('toast.saved'), `${res.width}×${res.height} PNG`);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err);
      toast.error(t('toast.error'), msg);
    } finally {
      setUploadingIcon(false);
    }
  };

  const handleSelfPing = async () => {
    setSelfPinging(true);
    setSelfPingResult(null);
    try {
      const bind = status?.bind || '127.0.0.1:25565';
      const targetAddr = bind.startsWith('0.0.0.0:')
        ? `127.0.0.1:${bind.split(':')[1]}`
        : bind;
      const res = await api.pingServer({ address: targetAddr });
      setSelfPingResult(res);
      if (res.status === 'online' || res.status === 'degraded') {
        toast.success(
          t('toast.pingSuccess', { ms: res.latencyMs !== null ? Math.round(res.latencyMs) : 0 }),
        );
      } else {
        toast.warn(t('toast.pingFailed', { error: res.error || res.status }));
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSelfPinging(false);
    }
  };

  const isDirty = useMemo(() => {
    if (target !== 'global' || !savedConfig) return true;
    return (
      motd !== savedConfig.motd ||
      showMaxPlayers !== savedConfig.showMaxPlayers ||
      versionName !== savedConfig.versionName ||
      favicon !== savedConfig.favicon ||
      logPingRequests !== savedConfig.logPingRequests
    );
  }, [target, savedConfig, motd, showMaxPlayers, versionName, favicon, logPingRequests]);

  if (loading) {
    return (
      <div className="space-y-4">
        <PageHeader title={t('motd.title')} />
        <Panel padding="md">
          <div className="space-y-2.5">
            <Skeleton height={28} />
            <Skeleton height={28} />
            <Skeleton height={28} />
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('motd.title')}
        meta={
          isDirty ? (
            <StatusDot tone="warn" size="sm" label={t('routing.unsavedChanges')} />
          ) : undefined
        }
        actions={
          <>
            {savedConfig && target === 'global' && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!isDirty || saving}
                onClick={() => handleTargetChange('global')}
              >
                {t('action.discard')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              loading={saving}
              onClick={() => void handleSave(false)}
              leftIcon={<Save className="h-3.5 w-3.5" />}
            >
              {t('action.save')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={saving}
              onClick={() => void handleSave(true)}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              {t('action.saveAndReload')}
            </Button>
          </>
        }
      />

      {savedConfig?.liteIgnored && target === 'global' && (
        <InlineAlert variant="info" compact>
          {t('motd.liteIgnoredBanner')}
        </InlineAlert>
      )}

      {liteRoutes.length > 0 && (
        <Toolbar
          left={
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                {t('motd.targetLabel')}
              </span>
              <Select
                value={target}
                onChange={(e) => handleTargetChange(e.target.value)}
                className="min-w-[260px]"
              >
                <option value="global">{t('motd.targetGlobal')}</option>
                {liteRoutes.map((r, i) => (
                  <option key={i} value={`lite:${i}`}>
                    {t('motd.targetLiteFallback', {
                      index: i + 1,
                      host: r.host[0] || '*',
                    })}
                  </option>
                ))}
              </Select>
            </div>
          }
        />
      )}

      {/* Split Layout: Editor (Left) & Preview/Self-Ping (Right) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left Column */}
        <div className="space-y-4 xl:col-span-7">
          <Panel padding="none">
            <div className="border-b border-[var(--border-default)] px-3.5">
              <UnderlineTabs
                activeId={editorMode}
                onChange={(id) => setEditorMode(id as 'visual' | 'raw')}
                className="border-b-0"
                tabs={[
                  { id: 'visual', label: t('motd.tabVisual') },
                  { id: 'raw', label: t('motd.tabJson') },
                ]}
              />
            </div>

            {/* Formatting Controls (flat 1px-divided sections) */}
            <div className="divide-y divide-[var(--border-muted)]">
              {/* 16 Standard Colors */}
              <div className="px-3.5 py-3">
                <div className="mb-2 text-[12px] font-medium text-[var(--text-secondary)]">
                  {t('motd.colors')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.values(MINECRAFT_COLORS).map((c) => (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => insertToken(`§${c.code}`)}
                      title={`§${c.code} ${c.name} (${c.hex})`}
                      className="group relative flex h-6 w-6 items-center justify-center rounded-[4px] border border-[var(--border-default)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      style={{ backgroundColor: c.hex }}
                    >
                      <span
                        className={cn(
                          'font-mono text-[10px] font-bold opacity-0 transition-opacity group-hover:opacity-100',
                          ['f', 'e', 'a', 'b', '7'].includes(c.code)
                            ? 'text-[#0d1117]'
                            : 'text-white',
                        )}
                      >
                        {c.code}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Styles & Utilities */}
              <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-2.5">
                <Button size="xs" variant="secondary" onClick={() => insertToken('§l')} title={t('motd.styleBold')}>
                  <Bold className="h-3.5 w-3.5" />
                </Button>
                <Button size="xs" variant="secondary" onClick={() => insertToken('§o')} title={t('motd.styleItalic')}>
                  <Italic className="h-3.5 w-3.5" />
                </Button>
                <Button size="xs" variant="secondary" onClick={() => insertToken('§n')} title={t('motd.styleUnderline')}>
                  <Underline className="h-3.5 w-3.5" />
                </Button>
                <Button size="xs" variant="secondary" onClick={() => insertToken('§m')} title={t('motd.styleStrike')}>
                  <Strikethrough className="h-3.5 w-3.5" />
                </Button>
                <Button size="xs" variant="secondary" onClick={() => insertToken('§k')} title={t('motd.styleObfuscated')}>
                  §k
                </Button>
                <Button size="xs" variant="secondary" onClick={() => insertToken('§r')} title={t('motd.styleReset')}>
                  <RotateCcw className="h-3 w-3" />
                  §r
                </Button>

                <span className="mx-1 h-4 w-px bg-[var(--border-default)]" />

                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setLineValue(0, centerMcLine(lines[0]))}
                  leftIcon={<AlignCenter className="h-3.5 w-3.5" />}
                >
                  {t('motd.autoCenter1')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setLineValue(1, centerMcLine(lines[1]))}
                  leftIcon={<AlignCenter className="h-3.5 w-3.5" />}
                >
                  {t('motd.autoCenter2')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setMotd((m) => convertAmpersandToSection(m))}
                >
                  {t('motd.convertToSection')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setMotd((m) => convertSectionToAmpersand(m))}
                >
                  {t('motd.convertToAmp')}
                </Button>
              </div>

              {/* Hex & Gradient Generator */}
              <div className="grid grid-cols-1 gap-2.5 px-3.5 py-2.5 sm:grid-cols-12">
                <div className="flex items-center gap-1.5 sm:col-span-4">
                  <input
                    type="color"
                    value={customHex}
                    onChange={(e) => setCustomHex(e.target.value)}
                    className="h-7 w-7 shrink-0 cursor-pointer rounded-[4px] border border-[var(--border-default)] bg-transparent p-0.5"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="flex-1"
                    onClick={() => insertToken(`&${customHex.toUpperCase()}`)}
                  >
                    {t('motd.insertHex')}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 sm:col-span-8">
                  <input
                    type="color"
                    value={gradStart}
                    onChange={(e) => setGradStart(e.target.value)}
                    className="h-7 w-7 shrink-0 cursor-pointer rounded-[4px] border border-[var(--border-default)] bg-transparent p-0.5"
                  />
                  <input
                    type="color"
                    value={gradEnd}
                    onChange={(e) => setGradEnd(e.target.value)}
                    className="h-7 w-7 shrink-0 cursor-pointer rounded-[4px] border border-[var(--border-default)] bg-transparent p-0.5"
                  />
                  <Input
                    inputSize="sm"
                    value={gradText}
                    onChange={(e) => setGradText(e.target.value)}
                    placeholder={t('motd.gradientText')}
                    className="min-w-[110px] flex-1"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      insertToken(generateGradient(gradText, gradStart, gradEnd))
                    }
                  >
                    {t('motd.applyGradient')}
                  </Button>
                </div>
              </div>

              {/* Quick Symbols */}
              <div className="flex flex-wrap items-center gap-1 px-3.5 py-2">
                <span className="mr-1 text-[12px] text-[var(--text-muted)]">
                  {t('motd.symbols')}:
                </span>
                {SYMBOLS.map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => insertToken(sym)}
                    className="h-6 min-w-6 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] px-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    {sym}
                  </button>
                ))}
              </div>

              {/* MOTD Inputs */}
              <div className="p-3.5">
                {editorMode === 'visual' ? (
                  <div className="space-y-3">
                    <FormRow layout="top" label={t('motd.line1')}>
                      <Input
                        ref={line1Ref}
                        mono
                        value={lines[0]}
                        onFocus={() => setActiveLine(0)}
                        onChange={(e) => setLineValue(0, e.target.value)}
                      />
                    </FormRow>
                    <FormRow layout="top" label={t('motd.line2')}>
                      <Input
                        ref={line2Ref}
                        mono
                        value={lines[1]}
                        onFocus={() => setActiveLine(1)}
                        onChange={(e) => setLineValue(1, e.target.value)}
                      />
                    </FormRow>
                  </div>
                ) : (
                  <FormRow layout="top" label={t('motd.rawInput')}>
                    <Textarea
                      mono
                      rows={5}
                      value={motd}
                      onChange={(e) => setMotd(e.target.value)}
                    />
                  </FormRow>
                )}
              </div>
            </div>
          </Panel>

          {/* Metadata & Favicon Panel (single Panel with 1px dividers) */}
          <Panel padding="none">
            <PanelHeader title={t('motd.metadataTitle')} />
            <div className="divide-y divide-[var(--border-muted)]">
              <div className="space-y-3 p-3.5">
                <FormRow
                  layout="left"
                  labelWidth="sm"
                  label={t('motd.showMaxPlayers')}
                  hint={t('motd.showMaxPlayersHint')}
                >
                  <Input
                    mono
                    type="number"
                    min={0}
                    value={showMaxPlayers}
                    onChange={(e) =>
                      setShowMaxPlayers(Math.max(0, Number(e.target.value) || 0))
                    }
                  />
                </FormRow>

                <FormRow layout="left" labelWidth="sm" label={t('motd.versionName')}>
                  <Input
                    value={versionName}
                    onChange={(e) => setVersionName(e.target.value)}
                    placeholder={t('motd.versionNamePlaceholder')}
                  />
                </FormRow>

                {target === 'global' && (
                  <FormRow layout="left" labelWidth="sm" label={t('motd.logPingRequests')}>
                    <Switch
                      checked={logPingRequests}
                      onChange={setLogPingRequests}
                    />
                  </FormRow>
                )}
              </div>

              {/* Favicon Section */}
              <div className="p-3.5">
                <FormRow layout="left" labelWidth="sm" label={t('motd.faviconTitle')}>
                  <div className="flex flex-wrap items-center gap-3">
                    <div
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const file = e.dataTransfer.files?.[0] ?? null;
                        void handleFileSelected(file);
                      }}
                      onClick={() => fileInputRef.current?.click()}
                      className="flex cursor-pointer items-center gap-3 rounded-[4px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-inset)] p-2.5 transition-colors hover:border-[var(--accent)]"
                    >
                      <img
                        src={favicon || DEFAULT_GATE_ICON_SVG}
                        alt="Favicon"
                        className="pixelated h-14 w-14 shrink-0 rounded-[4px] border border-[var(--border-default)] bg-[#141114] object-cover"
                      />
                      <div className="space-y-1">
                        <p className="m-0 text-[12px] text-[var(--text-secondary)]">
                          {t('motd.faviconDrop')}
                        </p>
                        <div className="flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <Button
                            size="xs"
                            variant="secondary"
                            loading={uploadingIcon}
                            onClick={() => fileInputRef.current?.click()}
                            leftIcon={<Upload className="h-3 w-3" />}
                          >
                            {t('motd.faviconUpload')}
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                            disabled={!favicon}
                            onClick={() => setFavicon('')}
                            leftIcon={<Trash2 className="h-3 w-3" />}
                          >
                            {t('motd.faviconClear')}
                          </Button>
                        </div>
                      </div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) =>
                          void handleFileSelected(e.target.files?.[0] ?? null)
                        }
                      />
                    </div>
                  </div>
                </FormRow>
              </div>
            </div>
          </Panel>
        </div>

        {/* Right Column: Preview & Self-Ping */}
        <div className="space-y-4 xl:col-span-5">
          <div className="sticky top-16 space-y-4">
            {/* Minecraft Server List Preview */}
            <Panel padding="none">
              <PanelHeader
                title={t('motd.previewTitle')}
                actions={
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] text-[var(--text-secondary)]">
                      {t('motd.previewObfuscated')}
                    </span>
                    <Switch
                      checked={animateObfuscated}
                      onChange={setAnimateObfuscated}
                    />
                  </div>
                }
              />
              <PanelBody padding="sm" className="space-y-3">
                {/* Flat authentic Minecraft server list frame (zero gradients) */}
                <div className="rounded-[6px] border border-[var(--border-default)] bg-[#141114] p-3">
                  <div className="flex items-start gap-3">
                    <img
                      src={favicon || DEFAULT_GATE_ICON_SVG}
                      alt="Server Icon"
                      className="pixelated h-16 w-16 shrink-0 rounded-[4px] border border-[#2d343e] bg-[#0d1117]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="truncate font-mono text-[13px] font-bold text-white"
                          style={{ textShadow: '2px 2px 0 rgba(0,0,0,0.65)' }}
                        >
                          {previewName || 'Minecraft Server'}
                        </span>
                        <div
                          className="flex shrink-0 items-center gap-2"
                          title={
                            versionName ||
                            (status?.gateVersion ? `Gate ${status.gateVersion}` : 'Gate')
                          }
                        >
                          <span
                            className="font-mono text-[12px] tabular-nums text-[#c9d1d9]"
                            style={{ textShadow: '1px 1px 0 rgba(0,0,0,0.7)' }}
                          >
                            {status?.summary.onlinePlayers ?? 0}
                            <span className="text-[#6e7681]">/</span>
                            {showMaxPlayers}
                          </span>
                          <span className="inline-flex items-end gap-[2px]" aria-hidden="true">
                            {[1, 2, 3, 4, 5].map((b) => (
                              <span
                                key={b}
                                className="w-[3px] bg-[#3fb950]"
                                style={{ height: `${3 + b * 2}px` }}
                              />
                            ))}
                          </span>
                        </div>
                      </div>

                      <div className="mt-1.5 overflow-hidden text-[13px]">
                        <MinecraftText
                          text={motd}
                          maxLines={2}
                          animateObfuscated={animateObfuscated}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <FormRow layout="top" label={t('motd.previewServerName')}>
                  <Input
                    inputSize="sm"
                    value={previewName}
                    onChange={(e) => setPreviewName(e.target.value)}
                  />
                </FormRow>
              </PanelBody>
            </Panel>

            {/* Live Self-Ping Test */}
            <Panel padding="none">
              <PanelHeader
                title={t('motd.selfPingTitle')}
                actions={
                  <Button
                    size="xs"
                    variant="secondary"
                    loading={selfPinging}
                    onClick={() => void handleSelfPing()}
                    leftIcon={<Radio className="h-3.5 w-3.5" />}
                  >
                    {t('motd.selfPingBtn')}
                  </Button>
                }
              />
              <PanelBody padding="sm" className="space-y-2.5">
                <p className="m-0 text-[12px] leading-5 text-[var(--text-secondary)]">
                  {t('motd.selfPingDesc', { bind: status?.bind || '—' })}
                </p>

                {selfPingResult && (
                  <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-2.5 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <StatusDot
                        tone={
                          selfPingResult.status === 'online'
                            ? 'ok'
                            : selfPingResult.status === 'degraded'
                              ? 'warn'
                              : 'danger'
                        }
                        label={t(`status.${selfPingResult.status}`)}
                      />
                      <MonoText muted size="xs">
                        {t('motd.selfPingResult', {
                          ms:
                            selfPingResult.latencyMs !== null
                              ? Math.round(selfPingResult.latencyMs)
                              : '—',
                          protocol: selfPingResult.protocol ?? -1,
                          version: selfPingResult.versionName || '—',
                        })}
                      </MonoText>
                    </div>
                    {selfPingResult.motd && (
                      <div className="rounded-[4px] border border-[var(--border-default)] bg-[#141114] p-2">
                        <MinecraftText
                          text={selfPingResult.motd}
                          maxLines={2}
                          className="text-xs"
                        />
                      </div>
                    )}
                    {selfPingResult.error && (
                      <p className="m-0 font-mono text-[11px] text-[var(--status-danger)]">
                        {selfPingResult.error}
                      </p>
                    )}
                  </div>
                )}
              </PanelBody>
            </Panel>
          </div>
        </div>
      </div>
    </div>
  );
};
