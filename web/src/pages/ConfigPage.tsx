import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { diffLines } from 'diff';
import type {
  ConfigBackup,
  ConfigBackupDetail,
  ValidationResult,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import { cn, formatBytes, formatDateTime, shortHash } from '../lib/cn';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
import { useAppState } from '../context/AppStateContext';
import {
  Button,
  DataTable,
  EmptyState,
  InlineAlert,
  Input,
  Modal,
  MonoText,
  Panel,
  PanelHeader,
  StatusDot,
  Td,
  Th,
  Toolbar,
  UnderlineTabs,
} from '../components/ui/Primitives';

type ConfigTab = 'editor' | 'diagnostics' | 'diff' | 'backups';

const DiffViewer: React.FC<{
  oldText: string;
  newText: string;
  emptyLabel: string;
}> = ({ oldText, newText, emptyLabel }) => {
  const parts = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const hasChanges = useMemo(
    () => parts.some((p) => p.added || p.removed),
    [parts],
  );

  if (!hasChanges) {
    return (
      <div className="flex items-center justify-center px-6 py-10 text-[13px] text-[var(--text-muted)]">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="max-h-[540px] overflow-auto bg-[var(--bg-inset)] p-2.5 font-mono text-[12px] leading-[1.6]">
      {parts.map((part, idx) => {
        const lines = part.value.replace(/\n$/, '').split('\n');
        const cls = part.added
          ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok)]'
          : part.removed
            ? 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
            : 'text-[var(--text-secondary)]';
        const prefix = part.added ? '+' : part.removed ? '-' : ' ';

        return lines.map((line, lIdx) => (
          <div key={`${idx}_${lIdx}`} className={cn('whitespace-pre px-2', cls)}>
            <span className="mr-2 inline-block w-3 select-none opacity-65">{prefix}</span>
            {line}
          </div>
        ));
      })}
    </div>
  );
};

export const ConfigPage: React.FC = () => {
  const { t } = useI18n();
  const toast = useToast();
  const {
    status,
    setConfigUnsaved,
    refreshStatus,
    runRuntimeAction,
    runtimeBusy,
  } = useAppState();
  const canControlProcess =
    status?.capabilities?.canControlProcess ?? status?.runtimeMode !== 'external';

  const [filePath, setFilePath] = useState('');
  const [diskYaml, setDiskYaml] = useState('');
  const [yamlText, setYamlText] = useState('');
  const [fileHash, setFileHash] = useState('');
  const [noAutoReload, setNoAutoReload] = useState(false);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [loading, setLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<ConfigTab>('editor');
  const [backupNote, setBackupNote] = useState('');
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);

  // Conflict modal (409)
  const [conflictOpen, setConflictOpen] = useState(false);

  // Backups state
  const [backups, setBackups] = useState<ConfigBackup[]>([]);
  const [snapshotNote, setSnapshotNote] = useState('');
  const [creatingSnap, setCreatingSnap] = useState(false);
  const [previewBackup, setPreviewBackup] = useState<ConfigBackupDetail | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const loadConfig = useCallback(async () => {
    try {
      const [raw, bkpRes] = await Promise.all([
        api.getRawConfig(),
        api.getBackups().catch(() => ({ backups: [] })),
      ]);
      setFilePath(raw.path);
      setDiskYaml(raw.yaml);
      setYamlText(raw.yaml);
      setFileHash(raw.hash);
      setNoAutoReload(raw.noAutoReload);
      setValidation(raw.validation);
      setBackups(bkpRes.backups);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const isDirty = yamlText !== diskYaml;

  useEffect(() => {
    setConfigUnsaved(isDirty);
    return () => setConfigUnsaved(false);
  }, [isDirty, setConfigUnsaved]);

  const handleValidate = useCallback(async () => {
    setValidating(true);
    try {
      const res = await api.validateConfig(yamlText);
      setValidation(res);
      if (res.valid) {
        toast.success(t('config.validOk'));
      } else {
        toast.warn(t('config.errorCount', { count: res.errors.length }));
        setActiveTab('diagnostics');
      }
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setValidating(false);
    }
  }, [yamlText, t, toast]);

  const performSave = useCallback(
    async (opts: { reload: boolean; restartAfter?: boolean; forceOverwrite?: boolean }) => {
      setSaving(true);
      try {
        const res = await api.saveRawConfig({
          yaml: yamlText,
          expectedHash: opts.forceOverwrite ? undefined : fileHash,
          reload: opts.reload,
          backupNote: backupNote.trim() || undefined,
        });
        setDiskYaml(yamlText);
        setFileHash(res.hash);
        setValidation(res.validation);
        setBackupNote('');
        setConflictOpen(false);

        const bkpRes = await api.getBackups().catch(() => null);
        if (bkpRes) setBackups(bkpRes.backups);

        if (opts.restartAfter) {
          await runRuntimeAction('restart');
        } else if (res.restartRequired) {
          toast.warn(t('toast.savedRestartNeeded'), res.restartReason);
        } else if (res.reloaded || res.hotReloadable) {
          toast.success(t('toast.savedAndReloaded'));
        } else {
          toast.success(t('toast.saved'));
        }
        await refreshStatus();
      } catch (err) {
        if (err instanceof ApiClientError && (err.status === 409 || err.code === 'CONFIG_CONFLICT')) {
          setConflictOpen(true);
        } else {
          toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
        }
      } finally {
        setSaving(false);
      }
    },
    [yamlText, fileHash, backupNote, refreshStatus, runRuntimeAction, t, toast],
  );

  // Ctrl+S shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving) void performSave({ reload: true });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [performSave, saving]);

  const handleDownloadYaml = () => {
    const blob = new Blob([yamlText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config.yml';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingSnap(true);
    try {
      const created = await api.createBackup(snapshotNote.trim() || t('config.source.manual'));
      setBackups((prev) => [created, ...prev]);
      setSnapshotNote('');
      toast.success(t('config.snapshotCreated'));
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setCreatingSnap(false);
    }
  };

  const openBackupDiff = async (id: string) => {
    try {
      const detail = await api.getBackupDetail(id);
      setPreviewBackup(detail);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    }
  };

  const handleRollback = async () => {
    if (!previewBackup) return;
    setRollingBack(true);
    try {
      await api.rollbackBackup(previewBackup.id, true);
      toast.success(t('config.rollbackSuccess'));
      setPreviewBackup(null);
      await Promise.all([loadConfig(), refreshStatus()]);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setRollingBack(false);
    }
  };

  const lineCount = useMemo(() => Math.max(1, yamlText.split('\n').length), [yamlText]);

  const errorLineSet = useMemo(() => {
    const set = new Set<number>();
    validation?.errors.forEach((e) => {
      if (e.line > 0) set.add(e.line);
    });
    return set;
  }, [validation]);

  const warnLineSet = useMemo(() => {
    const set = new Set<number>();
    validation?.warnings.forEach((w) => {
      if (w.line > 0) set.add(w.line);
    });
    return set;
  }, [validation]);

  const jumpToLine = (lineNum: number) => {
    setActiveTab('editor');
    requestAnimationFrame(() => {
      const ta = editorRef.current;
      if (!ta) return;
      const lines = yamlText.split('\n');
      let pos = 0;
      for (let i = 0; i < Math.min(lineNum - 1, lines.length); i++) {
        pos += lines[i].length + 1;
      }
      ta.focus();
      ta.setSelectionRange(pos, pos + (lines[lineNum - 1]?.length ?? 0));
      ta.scrollTop = Math.max(0, (lineNum - 5) * 22);
    });
  };

  const handleSyncScroll = () => {
    if (editorRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = editorRef.current.scrollTop;
    }
  };

  if (loading) {
    return (
      <Panel padding="md" className="text-center text-[13px] text-[var(--text-muted)]">
        {t('action.loading')}
      </Panel>
    );
  }

  const errorCount = validation?.errors.length ?? 0;
  const warnCount = validation?.warnings.length ?? 0;
  const diagnosticCount = errorCount + warnCount;
  const hasErrors = errorCount > 0;

  return (
    <div className="space-y-4">
      {/* Consistent Top Action & Metadata Toolbar */}
      <Toolbar
        bordered
        left={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--text-secondary)]">
            <MonoText className="max-w-xs truncate">{filePath || 'config.yml'}</MonoText>
            <MonoText muted size="xs">
              #{shortHash(fileHash)}
            </MonoText>
            <span>{noAutoReload ? t('config.autoReloadOff') : t('config.autoReloadOn')}</span>
            {isDirty && (
              <StatusDot size="sm" status="warn" label={t('routing.unsavedChanges')} />
            )}
          </div>
        }
        right={
          <>
            <Button
              size="sm"
              variant="secondary"
              loading={validating}
              onClick={() => void handleValidate()}
            >
              {t('config.validate')}
            </Button>

            <Button size="sm" variant="outline" onClick={handleDownloadYaml}>
              {t('action.download')}
            </Button>

            <Button
              size="sm"
              variant="secondary"
              disabled={!isDirty || saving}
              loading={saving}
              onClick={() => void performSave({ reload: false })}
            >
              {t('action.save')}
            </Button>

            {validation?.restartRequired && canControlProcess ? (
              <Button
                size="sm"
                variant="primary"
                disabled={hasErrors || saving}
                loading={saving || runtimeBusy === 'restart'}
                onClick={() => void performSave({ reload: false, restartAfter: true })}
              >
                {t('action.saveAndRestart')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={hasErrors || saving}
                loading={saving}
                onClick={() => void performSave({ reload: true })}
              >
                {t('action.saveAndReload')}
              </Button>
            )}
          </>
        }
      />

      {/* Restart-Required Notice */}
      {validation?.restartRequired && validation.restartReason && (
        <InlineAlert
          variant="warn"
          action={
            canControlProcess ? (
              <Button
                size="xs"
                variant="secondary"
                loading={runtimeBusy === 'restart'}
                onClick={() => void runRuntimeAction('restart')}
              >
                {t('banner.restartNow')}
              </Button>
            ) : undefined
          }
        >
          {validation.restartReason}
        </InlineAlert>
      )}

      {/* Workspace Tabs: Editor / Diagnostics / Diff / Backups */}
      <UnderlineTabs
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as ConfigTab)}
        tabs={[
          { id: 'editor', label: t('config.tabEditor') },
          {
            id: 'diagnostics',
            label: t('config.diagnosticsTitle'),
            count: diagnosticCount,
          },
          { id: 'diff', label: t('config.diffCompare') },
          { id: 'backups', label: t('config.backup'), count: backups.length },
        ]}
      />

      {/* Tab 1: YAML Editor */}
      {activeTab === 'editor' && (
        <Panel padding="none">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2">
            <Input
              inputSize="sm"
              value={backupNote}
              onChange={(e) => setBackupNote(e.target.value)}
              placeholder={t('config.backupNotePlaceholder')}
              className="w-64 sm:w-80"
            />
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
              <MonoText muted size="xs">
                {t('config.lineCount', { count: lineCount })}
              </MonoText>
              {validation && (
                <>
                  {errorCount > 0 ? (
                    <StatusDot
                      size="sm"
                      status="danger"
                      label={t('config.errorCount', { count: errorCount })}
                    />
                  ) : warnCount > 0 ? (
                    <StatusDot
                      size="sm"
                      status="warn"
                      label={t('config.warningCount', { count: warnCount })}
                    />
                  ) : (
                    <StatusDot size="sm" status="ok" label={t('config.validOk')} />
                  )}
                  {validation.hotReloadable ? (
                    <span>{t('config.hotReloadBadge')}</span>
                  ) : validation.restartRequired ? (
                    <span className="text-[var(--status-warn)]">
                      {t('config.restartRequiredBadge')}
                    </span>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="relative flex h-[540px] bg-[var(--bg-inset)] font-mono text-[13px] leading-[22px]">
            {/* Synchronized Line Numbers & Validation Gutter */}
            <div
              ref={gutterRef}
              aria-hidden="true"
              className="w-14 shrink-0 select-none overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-subtle)] py-3 pr-2 text-right text-[12px] tabular-nums text-[var(--text-muted)]"
            >
              {Array.from({ length: lineCount }, (_, idx) => {
                const lineNum = idx + 1;
                const isErr = errorLineSet.has(lineNum);
                const isWarn = warnLineSet.has(lineNum);
                return (
                  <div
                    key={lineNum}
                    className={cn(
                      'flex h-[22px] items-center justify-end gap-1 leading-[22px]',
                      isErr && 'font-semibold text-[var(--status-danger)]',
                      !isErr && isWarn && 'font-semibold text-[var(--status-warn)]',
                    )}
                  >
                    {isErr && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-danger)]" />
                    )}
                    {!isErr && isWarn && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
                    )}
                    <span>{lineNum}</span>
                  </div>
                );
              })}
            </div>

            {/* Code Textarea */}
            <textarea
              ref={editorRef}
              value={yamlText}
              onChange={(e) => setYamlText(e.target.value)}
              onScroll={handleSyncScroll}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const start = el.selectionStart;
                  const end = el.selectionEnd;
                  const next = yamlText.slice(0, start) + '  ' + yamlText.slice(end);
                  setYamlText(next);
                  requestAnimationFrame(() => {
                    el.selectionStart = el.selectionEnd = start + 2;
                  });
                }
              }}
              spellCheck={false}
              className="h-full flex-1 resize-none overflow-auto bg-transparent p-3 font-mono text-[13px] leading-[22px] text-[var(--text-primary)] focus:outline-none"
            />
          </div>
        </Panel>
      )}

      {/* Tab 2: Diagnostics Table */}
      {activeTab === 'diagnostics' && (
        <Panel padding="none">
          {diagnosticCount === 0 ? (
            <EmptyState compact title={t('config.validOk')} />
          ) : (
            <DataTable>
              <thead>
                <tr>
                  <Th>{t('config.colSeverity')}</Th>
                  <Th>{t('config.colLine')}</Th>
                  <Th>{t('config.colPath')}</Th>
                  <Th>{t('config.colCode')}</Th>
                  <Th>{t('config.colMessage')}</Th>
                  <Th align="right">{t('routing.colActions')}</Th>
                </tr>
              </thead>
              <tbody>
                {validation?.errors.map((err, i) => (
                  <tr key={`err_${i}`}>
                    <Td nowrap>
                      <StatusDot size="sm" status="danger" label={t('config.severityError')} />
                    </Td>
                    <Td mono nowrap muted={err.line <= 0}>
                      {err.line > 0 ? `L${err.line}` : '—'}
                    </Td>
                    <Td mono muted>
                      {err.path || '—'}
                    </Td>
                    <Td mono muted nowrap>
                      {err.code || '—'}
                    </Td>
                    <Td>{err.message}</Td>
                    <Td align="right" nowrap>
                      {err.line > 0 ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => jumpToLine(err.line)}
                        >
                          {t('config.jumpToLine')}
                        </Button>
                      ) : (
                        <span className="text-[var(--text-muted)]">—</span>
                      )}
                    </Td>
                  </tr>
                ))}
                {validation?.warnings.map((warn, i) => (
                  <tr key={`warn_${i}`}>
                    <Td nowrap>
                      <StatusDot size="sm" status="warn" label={t('config.severityWarn')} />
                    </Td>
                    <Td mono nowrap muted={warn.line <= 0}>
                      {warn.line > 0 ? `L${warn.line}` : '—'}
                    </Td>
                    <Td mono muted>
                      {warn.path || '—'}
                    </Td>
                    <Td mono muted nowrap>
                      {warn.code || '—'}
                    </Td>
                    <Td>{warn.message}</Td>
                    <Td align="right" nowrap>
                      {warn.line > 0 ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => jumpToLine(warn.line)}
                        >
                          {t('config.jumpToLine')}
                        </Button>
                      ) : (
                        <span className="text-[var(--text-muted)]">—</span>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Panel>
      )}

      {/* Tab 3: Diff View */}
      {activeTab === 'diff' && (
        <Panel padding="none">
          <PanelHeader title={t('config.diffTitle')} />
          <DiffViewer
            oldText={diskYaml}
            newText={yamlText}
            emptyLabel={t('config.diffNoChanges')}
          />
        </Panel>
      )}

      {/* Tab 4: Backups Table */}
      {activeTab === 'backups' && (
        <Panel padding="none">
          <PanelHeader
            title={t('config.backupsDrawerTitle')}
            actions={
              <form onSubmit={handleCreateSnapshot} className="flex items-center gap-2">
                <Input
                  inputSize="sm"
                  value={snapshotNote}
                  onChange={(e) => setSnapshotNote(e.target.value)}
                  placeholder={t('config.snapshotNotePlaceholder')}
                  className="w-48 sm:w-64"
                />
                <Button type="submit" size="sm" variant="secondary" loading={creatingSnap}>
                  {t('config.createSnapshot')}
                </Button>
              </form>
            }
          />
          {backups.length === 0 ? (
            <EmptyState compact title={t('config.noBackups')} />
          ) : (
            <DataTable>
              <thead>
                <tr>
                  <Th>{t('config.colSource')}</Th>
                  <Th>{t('config.colNote')}</Th>
                  <Th>{t('config.colHash')}</Th>
                  <Th align="right">{t('config.colSize')}</Th>
                  <Th>{t('config.colCreatedAt')}</Th>
                  <Th align="right">{t('routing.colActions')}</Th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.id}>
                    <Td nowrap muted={b.source === 'auto'}>
                      {t(`config.source.${b.source}`)}
                    </Td>
                    <Td>{b.note || b.id}</Td>
                    <Td mono muted nowrap>
                      #{shortHash(b.hash)}
                    </Td>
                    <Td mono muted align="right" nowrap>
                      {formatBytes(b.sizeBytes)}
                    </Td>
                    <Td mono muted nowrap>
                      {formatDateTime(b.createdAt)}
                    </Td>
                    <Td align="right" nowrap>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void openBackupDiff(b.id)}
                      >
                        {t('config.previewAndRollback')}
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Panel>
      )}

      {/* Backup Diff & Rollback Modal */}
      <Modal
        open={previewBackup !== null}
        onClose={() => setPreviewBackup(null)}
        title={t('config.rollbackModalTitle')}
        subtitle={
          previewBackup
            ? `${previewBackup.note || previewBackup.id} · ${formatDateTime(previewBackup.createdAt)}`
            : undefined
        }
        size="xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPreviewBackup(null)}>
              {t('action.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={rollingBack}
              onClick={() => void handleRollback()}
            >
              {t('config.rollbackConfirm')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <InlineAlert variant="info">{t('config.rollbackModalDesc')}</InlineAlert>
          {previewBackup && (
            <Panel padding="none">
              <DiffViewer
                oldText={diskYaml}
                newText={previewBackup.yaml}
                emptyLabel={t('config.diffNoChanges')}
              />
            </Panel>
          )}
        </div>
      </Modal>

      {/* Optimistic 409 Conflict Modal */}
      <Modal
        open={conflictOpen}
        onClose={() => setConflictOpen(false)}
        title={t('config.conflictTitle')}
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setConflictOpen(false);
                void loadConfig();
              }}
            >
              {t('config.reloadFromDisk')}
            </Button>
            <Button
              variant="danger-solid"
              loading={saving}
              onClick={() => void performSave({ reload: true, forceOverwrite: true })}
            >
              {t('config.overwriteAnyway')}
            </Button>
          </>
        }
      >
        <p className="m-0 text-[13px] leading-5 text-[var(--text-secondary)]">
          {t('config.conflictDesc')}
        </p>
      </Modal>
    </div>
  );
};
