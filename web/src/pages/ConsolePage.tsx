import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LOG_LEVELS, type LogEntry, type LogLevel } from '@gate-manager/shared';
import { api } from '../lib/api';
import { cn, copyToClipboard, formatTimeMs } from '../lib/cn';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import { useLogsSocket } from '../hooks/useLogsSocket';
import {
  Button,
  Input,
  MonoText,
  Panel,
  StatusDot,
  Toolbar,
} from '../components/ui/Primitives';

const LEVEL_TEXT_COLOR: Record<LogLevel, string> = {
  DEBUG: 'text-[var(--text-muted)]',
  INFO: 'text-[var(--accent-fg)]',
  WARN: 'text-[var(--status-warn)]',
  ERROR: 'text-[var(--status-danger)]',
};

export const ConsolePage: React.FC = () => {
  const { t } = useI18n();
  const toast = useToast();
  const { status, clearConsoleErrors } = useAppState();

  const {
    entries,
    wsStatus,
    paused,
    pausedCount,
    linesPerSec,
    togglePause,
    clearEntries,
  } = useLogsSocket({ tail: 300 });

  const [selectedLevels, setSelectedLevels] = useState<Set<LogLevel>>(
    () => new Set(LOG_LEVELS),
  );
  const [search, setSearch] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [wrapLines, setWrapLines] = useState(true);
  const [showTimestamps, setShowTimestamps] = useState(true);

  const viewportRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    clearConsoleErrors();
  }, [clearConsoleErrors]);

  // `/` shortcut focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const levelCounts = useMemo(() => {
    const counts: Record<LogLevel, number> = { DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 };
    for (const e of entries) {
      if (counts[e.level] !== undefined) counts[e.level] += 1;
    }
    return counts;
  }, [entries]);

  const compiledRegex = useMemo(() => {
    if (!useRegex || !search.trim()) return { re: null as RegExp | null, invalid: false };
    try {
      return { re: new RegExp(search, 'i'), invalid: false };
    } catch {
      return { re: null as RegExp | null, invalid: true };
    }
  }, [search, useRegex]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (!selectedLevels.has(entry.level)) return false;
      if (!q) return true;
      const hay = `${entry.logger} ${entry.message} ${entry.fields ? JSON.stringify(entry.fields) : ''}`;
      if (useRegex) {
        return compiledRegex.re ? compiledRegex.re.test(hay) : true;
      }
      return hay.toLowerCase().includes(q);
    });
  }, [entries, selectedLevels, search, useRegex, compiledRegex.re]);

  // Auto-scroll to bottom when new logs arrive
  useEffect(() => {
    if (!autoScroll) return;
    const el = viewportRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filtered.length, autoScroll]);

  const handleScroll = () => {
    const el = viewportRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (!atBottom && autoScroll) {
      setAutoScroll(false);
    } else if (atBottom && !autoScroll) {
      setAutoScroll(true);
    }
  };

  const jumpToLatest = () => {
    setAutoScroll(true);
    const el = viewportRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const toggleLevel = (lvl: LogLevel) => {
    setSelectedLevels((prev) => {
      const next = new Set(prev);
      if (next.has(lvl)) {
        if (next.size > 1) next.delete(lvl);
      } else {
        next.add(lvl);
      }
      return next;
    });
  };

  const allSelected = selectedLevels.size === LOG_LEVELS.length;

  const handleCopyFiltered = async () => {
    const text = filtered
      .map((e) => e.raw || `[${e.timestamp}] ${e.level} ${e.logger}: ${e.message}`)
      .join('\n');
    const ok = await copyToClipboard(text);
    if (ok) {
      toast.success(
        t('action.copied'),
        t('console.filteredLines', { filtered: filtered.length }),
      );
    }
  };

  const handleDownload = () => {
    const levelParam =
      selectedLevels.size === 1 ? Array.from(selectedLevels)[0] : undefined;
    window.open(api.getLogsDownloadUrl(levelParam, search.trim() || undefined), '_blank');
  };

  const renderMessage = (entry: LogEntry) => {
    const q = search.trim();
    if (!q || compiledRegex.invalid) return entry.message;

    try {
      const re = useRegex
        ? new RegExp(`(${q})`, 'gi')
        : new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
      const parts = entry.message.split(re);
      return parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark
            key={i}
            className="rounded-[2px] bg-[var(--status-warn-bg)] px-0.5 text-[var(--text-primary)]"
          >
            {part}
          </mark>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      );
    } catch {
      return entry.message;
    }
  };

  const emptyMessage =
    entries.length === 0
      ? status?.runtimeMode === 'external'
        ? t('console.emptyExternal')
        : status?.runtimeState === 'binary_not_found' ||
            (status?.runtimeMode === 'managed' && status.binary && !status.binary.found)
          ? t('console.emptyBinaryMissing')
          : status?.runtimeState === 'stopped'
            ? t('console.emptyStopped')
            : t('console.empty')
      : t('console.empty');

  return (
    <div className="flex h-[calc(100vh-8rem)] min-h-[540px] flex-col gap-3">
      {/* Flat Control Toolbar */}
      <div className="space-y-1.5">
        <Toolbar
          bordered
          left={
            <>
              {/* Segmented Level Filter Text Buttons */}
              <div
                role="group"
                aria-label={t('console.allLevels')}
                className="inline-flex h-7 items-stretch divide-x divide-[var(--border-default)] overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
              >
                <button
                  type="button"
                  aria-pressed={allSelected}
                  onClick={() => setSelectedLevels(new Set(LOG_LEVELS))}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]',
                    allSelected
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span>{t('console.allLevels')}</span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                    {entries.length}
                  </span>
                </button>
                {LOG_LEVELS.map((lvl) => {
                  const active = selectedLevels.has(lvl);
                  return (
                    <button
                      key={lvl}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleLevel(lvl)}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-2 font-mono text-[12px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]',
                        active
                          ? cn('bg-[var(--bg-subtle)]', LEVEL_TEXT_COLOR[lvl])
                          : 'text-[var(--text-muted)] opacity-55 hover:bg-[var(--state-hover-bg)] hover:opacity-100',
                      )}
                    >
                      <span>{lvl}</span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {levelCounts[lvl]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Search Input + Regex Toggle */}
              <div className="relative flex items-center">
                <Input
                  ref={searchRef}
                  inputSize="sm"
                  mono
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('console.searchPlaceholder')}
                  className={cn(
                    'w-52 pr-10 sm:w-64',
                    compiledRegex.invalid &&
                      'border-[var(--status-danger)] focus:border-[var(--status-danger)]',
                  )}
                />
                <button
                  type="button"
                  onClick={() => setUseRegex((r) => !r)}
                  title={t('console.regexToggle')}
                  aria-pressed={useRegex}
                  className={cn(
                    'absolute right-1 inline-flex h-5 items-center rounded-[3px] border px-1.5 font-mono text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    useRegex
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--text-on-accent)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  .*
                </button>
              </div>
            </>
          }
          right={
            <>
              <Button
                size="sm"
                variant={paused ? 'primary' : 'secondary'}
                onClick={togglePause}
              >
                <span>{paused ? t('console.resume') : t('console.pause')}</span>
                {paused && pausedCount > 0 && (
                  <span className="font-mono text-[11px] tabular-nums opacity-90">
                    ({t('console.buffered', { count: pausedCount })})
                  </span>
                )}
              </Button>

              <Button
                size="sm"
                variant={wrapLines ? 'secondary' : 'ghost'}
                aria-pressed={wrapLines}
                onClick={() => setWrapLines((w) => !w)}
              >
                {t('console.wrapLines')}
              </Button>

              <Button
                size="sm"
                variant={showTimestamps ? 'secondary' : 'ghost'}
                aria-pressed={showTimestamps}
                onClick={() => setShowTimestamps((s) => !s)}
              >
                {t('console.timestamps')}
              </Button>

              <span
                aria-hidden="true"
                className="mx-0.5 hidden h-4 w-px bg-[var(--border-default)] sm:inline-block"
              />

              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleCopyFiltered()}
                title={t('console.copyFiltered')}
              >
                {t('action.copy')}
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={handleDownload}
                title={t('console.downloadLog')}
              >
                {t('console.downloadLog')}
              </Button>

              <Button
                size="sm"
                variant="ghost"
                className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                onClick={clearEntries}
                title={t('console.clearView')}
              >
                {t('console.clearView')}
              </Button>
            </>
          }
        />
        {compiledRegex.invalid && (
          <p className="m-0 text-[12px] text-[var(--status-danger)]">
            {t('console.regexInvalid')}
          </p>
        )}
      </div>

      {/* Monospace Log Viewport */}
      <Panel padding="none" className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={viewportRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto bg-[var(--bg-inset)] p-2.5 font-mono text-[12px] leading-[1.6] text-[var(--text-primary)]"
        >
          {filtered.length === 0 ? (
            <div className="flex h-full items-center justify-center px-4 text-center font-sans text-[12px] text-[var(--text-muted)]">
              {emptyMessage}
            </div>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.id}
                className={cn(
                  'flex items-baseline gap-2.5 px-1.5 py-[1px] hover:bg-[var(--state-hover-bg)]',
                  !wrapLines && 'whitespace-nowrap',
                )}
              >
                {showTimestamps && (
                  <span className="shrink-0 select-none text-[var(--text-muted)] tabular-nums">
                    {formatTimeMs(entry.timestamp)}
                  </span>
                )}
                <span
                  className={cn(
                    'w-11 shrink-0 font-semibold',
                    LEVEL_TEXT_COLOR[entry.level],
                  )}
                >
                  {entry.level}
                </span>
                <span className="shrink-0 text-[var(--text-secondary)]">
                  [{entry.logger || 'gate'}]
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1 text-[var(--text-primary)]',
                    wrapLines ? 'break-words' : 'whitespace-pre',
                  )}
                >
                  {renderMessage(entry)}
                  {entry.fields && Object.keys(entry.fields).length > 0 && (
                    <span className="ml-2 text-[var(--text-muted)]">
                      {Object.entries(entry.fields).map(([k, v], idx) => (
                        <span key={k} className={idx > 0 ? 'ml-2' : undefined}>
                          {k}=
                          <span className="text-[var(--text-secondary)]">
                            {typeof v === 'string' ? v : JSON.stringify(v)}
                          </span>
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </div>
            ))
          )}
        </div>

        {/* Jump-to-Latest Button */}
        {!autoScroll && (
          <div className="absolute right-4 bottom-10">
            <Button
              size="sm"
              variant="secondary"
              onClick={jumpToLatest}
              className="shadow-[var(--shadow-popover)]"
            >
              {t('console.jumpToLatest')}
            </Button>
          </div>
        )}

        {/* Footer Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-3">
            <MonoText muted>{t('console.totalLines', { total: entries.length })}</MonoText>
            <span className="text-[var(--border-strong)]">|</span>
            <MonoText muted>
              {t('console.filteredLines', { filtered: filtered.length })}
            </MonoText>
            <span className="text-[var(--border-strong)]">|</span>
            <MonoText muted>{t('console.streamRate', { rate: linesPerSec })}</MonoText>
          </div>
          <StatusDot
            size="sm"
            status={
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
        </div>
      </Panel>
    </div>
  );
};
