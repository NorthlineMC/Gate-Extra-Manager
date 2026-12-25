import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
  AUDIT_CATEGORIES,
  type AuditCategory,
  type AuditLogEntry,
  type NodeSummary,
  type SecurityEventEntry,
  type SecurityEventsResponse,
} from '@gate-manager/shared';
import { ApiClientError } from '../lib/api';
import { insightsApi } from '../lib/insights-api';
import { formatDateTime } from '../lib/cn';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  InlineAlert,
  Input,
  KeyValueGrid,
  MonoText,
  Panel,
  PanelHeader,
  Select,
  Skeleton,
  StatusDot,
  Td,
  Th,
  UnderlineTabs,
} from './ui/Primitives';

const SECURITY_EVENT_TYPES: SecurityEventEntry['type'][] = [
  'ip_denied',
  'max_conns_exceeded',
  'conn_rate_limited',
  'slp_rate_limited',
  'handshake_timeout',
  'anomaly_detected',
  'loop_detected',
  'api_auth_failed',
];

export const SecurityAuditPanel: React.FC = () => {
  const { locale, t } = useI18n();
  const isZh = locale === 'zh-CN';

  const [subTab, setSubTab] = useState<'security' | 'audit'>('security');
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState('');

  // Security Events state
  const [secData, setSecData] = useState<SecurityEventsResponse | null>(null);
  const [secLoading, setSecLoading] = useState(true);
  const [secError, setSecError] = useState<string | null>(null);
  const [secTypeFilter, setSecTypeFilter] = useState('');
  const [secSearch, setSecSearch] = useState('');

  // Audit Log state
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditCategory, setAuditCategory] = useState<AuditCategory | ''>('');
  const [auditSearch, setAuditSearch] = useState('');

  const nodeParam = selectedNodeId || undefined;

  const loadNodes = useCallback(async () => {
    try {
      const res = await insightsApi.listNodes();
      setNodes(res.nodes ?? []);
    } catch {
      // ignore optional multi-node error
    }
  }, []);

  const loadSecurity = useCallback(async () => {
    setSecLoading(true);
    try {
      const res = await insightsApi.getSecurityEvents(nodeParam);
      setSecData(res);
      setSecError(null);
    } catch (err) {
      setSecError(err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSecLoading(false);
    }
  }, [nodeParam]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await insightsApi.getAuditLogs({
        category: auditCategory,
        limit: 100,
        nodeId: nodeParam,
      });
      setAuditEntries(res.entries ?? []);
      setAuditTotal(res.total ?? 0);
      setAuditError(null);
    } catch (err) {
      setAuditError(err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setAuditLoading(false);
    }
  }, [auditCategory, nodeParam]);

  useEffect(() => {
    void loadNodes();
  }, [loadNodes]);

  useEffect(() => {
    void loadSecurity();
  }, [loadSecurity]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const filteredSecEvents = useMemo(() => {
    const list = secData?.events ?? [];
    const q = secSearch.trim().toLowerCase();
    return list.filter((e) => {
      if (secTypeFilter && e.type !== secTypeFilter) return false;
      if (!q) return true;
      return (
        e.remoteIp.toLowerCase().includes(q) ||
        e.type.toLowerCase().includes(q) ||
        e.detail.toLowerCase().includes(q) ||
        (e.listenerId ?? '').toLowerCase().includes(q)
      );
    });
  }, [secData, secTypeFilter, secSearch]);

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditEntries;
    return auditEntries.filter(
      (e) =>
        e.actor.toLowerCase().includes(q) ||
        e.action.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        (e.target ?? '').toLowerCase().includes(q) ||
        (e.detail ?? '').toLowerCase().includes(q),
    );
  }, [auditEntries, auditSearch]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <UnderlineTabs
          activeId={subTab}
          onChange={(id) => setSubTab(id as 'security' | 'audit')}
          tabs={[
            {
              id: 'security',
              label: isZh ? '安全拦截事件' : 'Security Events',
              count: secData?.events.length ?? 0,
            },
            {
              id: 'audit',
              label: isZh ? '管理审计日志' : 'Management Audit Log',
              count: auditTotal,
            },
          ]}
        />
        <div className="flex items-center gap-2">
          {nodes.length > 1 && (
            <Select
              inputSize="sm"
              value={selectedNodeId}
              onChange={(e) => setSelectedNodeId(e.target.value)}
              options={[
                { value: '', label: isZh ? '全部 / 本地节点' : 'All / Local Node' },
                ...nodes
                  .filter((n) => n.kind !== 'local')
                  .map((n) => ({ value: n.id, label: n.name })),
              ]}
            />
          )}
          <Button
            size="sm"
            variant="secondary"
            loading={subTab === 'security' ? secLoading : auditLoading}
            onClick={() => (subTab === 'security' ? void loadSecurity() : void loadAudit())}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            {t('action.refresh')}
          </Button>
        </div>
      </div>

      {subTab === 'security' && (
        <div className="space-y-4">
          {secError && (
            <InlineAlert variant="danger" compact>
              {secError}
            </InlineAlert>
          )}

          <KeyValueGrid
            columns={3}
            dense
            items={[
              {
                label: isZh ? '累计拦截次数' : 'Total Blocked',
                value: secData ? String(secData.blockedTotal) : '—',
                mono: true,
              },
              {
                label: isZh ? '异常检测次数' : 'Anomalies Detected',
                value: secData ? String(secData.anomalyCount) : '—',
                mono: true,
              },
              {
                label: isZh ? '当前临时封禁 IP' : 'Active Temp Bans',
                value: secData ? String(secData.activeTempBans.length) : '—',
                mono: true,
              },
            ]}
          />

          {secData && secData.activeTempBans.length > 0 && (
            <Panel padding="none">
              <PanelHeader title={isZh ? '活跃临时封禁列表' : 'Active Temporary Bans'} />
              <DataTable>
                <thead>
                  <tr>
                    <Th>IP</Th>
                    <Th>{isZh ? '封禁原因' : 'Reason'}</Th>
                    <Th>{isZh ? '到期时间' : 'Expires At'}</Th>
                  </tr>
                </thead>
                <tbody>
                  {secData.activeTempBans.map((ban) => (
                    <tr key={`${ban.ip}_${ban.expiresAt}`}>
                      <Td mono nowrap>
                        {ban.ip}
                      </Td>
                      <Td>{ban.reason}</Td>
                      <Td mono muted nowrap>
                        {formatDateTime(ban.expiresAt)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </Panel>
          )}

          <Panel padding="none">
            <PanelHeader
              title={isZh ? '近期安全事件' : 'Recent Security Events'}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    inputSize="sm"
                    value={secTypeFilter}
                    onChange={(e) => setSecTypeFilter(e.target.value)}
                    options={[
                      { value: '', label: isZh ? '全部类型' : 'All Types' },
                      ...SECURITY_EVENT_TYPES.map((tp) => ({ value: tp, label: tp })),
                    ]}
                  />
                  <div className="relative w-48">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <Input
                      inputSize="sm"
                      value={secSearch}
                      onChange={(e) => setSecSearch(e.target.value)}
                      placeholder={isZh ? '筛选 IP / 详情…' : 'Filter IP / detail…'}
                      className="pl-7"
                    />
                  </div>
                </div>
              }
            />
            {secLoading && !secData ? (
              <div className="space-y-2 p-4">
                <Skeleton height={24} />
                <Skeleton height={24} />
              </div>
            ) : filteredSecEvents.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th>{isZh ? '时间' : 'Time'}</Th>
                    <Th>{isZh ? '事件类型' : 'Type'}</Th>
                    <Th>{isZh ? '来源 IP' : 'Remote IP'}</Th>
                    <Th>{isZh ? '监听规则' : 'Listener'}</Th>
                    <Th>{isZh ? '详情' : 'Detail'}</Th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSecEvents.map((ev) => (
                    <tr key={ev.id}>
                      <Td mono muted nowrap>
                        {formatDateTime(ev.timestamp)}
                      </Td>
                      <Td nowrap>
                        <Badge
                          variant={
                            ev.type === 'anomaly_detected' || ev.type === 'api_auth_failed'
                              ? 'danger'
                              : 'warn'
                          }
                          mono
                        >
                          {ev.type}
                        </Badge>
                      </Td>
                      <Td mono nowrap>
                        {ev.remoteIp}
                      </Td>
                      <Td mono muted nowrap>
                        {ev.listenerId || '—'}
                      </Td>
                      <Td muted>{ev.detail}</Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState title={isZh ? '暂无安全拦截事件' : 'No security events'} />
            )}
          </Panel>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="space-y-4">
          {auditError && (
            <InlineAlert variant="danger" compact>
              {auditError}
            </InlineAlert>
          )}

          <Panel padding="none">
            <PanelHeader
              title={isZh ? '管理操作审计日志' : 'Management Audit Log'}
              subtitle={`${filteredAudit.length} / ${auditTotal}`}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    inputSize="sm"
                    value={auditCategory}
                    onChange={(e) => setAuditCategory(e.target.value as AuditCategory | '')}
                    options={[
                      { value: '', label: isZh ? '全部分类' : 'All Categories' },
                      ...AUDIT_CATEGORIES.map((cat) => ({ value: cat, label: cat })),
                    ]}
                  />
                  <div className="relative w-48">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <Input
                      inputSize="sm"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder={isZh ? '搜索操作者 / 动作…' : 'Search actor / action…'}
                      className="pl-7"
                    />
                  </div>
                </div>
              }
            />
            {auditLoading && auditEntries.length === 0 ? (
              <div className="space-y-2 p-4">
                <Skeleton height={24} />
                <Skeleton height={24} />
              </div>
            ) : filteredAudit.length > 0 ? (
              <DataTable>
                <thead>
                  <tr>
                    <Th>{isZh ? '时间' : 'Time'}</Th>
                    <Th>{isZh ? '操作者' : 'Actor'}</Th>
                    <Th>{isZh ? '分类' : 'Category'}</Th>
                    <Th>{isZh ? '动作' : 'Action'}</Th>
                    <Th>{isZh ? '目标' : 'Target'}</Th>
                    <Th>{isZh ? '结果' : 'Outcome'}</Th>
                    <Th>{isZh ? '详情' : 'Detail'}</Th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAudit.map((entry) => (
                    <tr key={entry.id}>
                      <Td mono muted nowrap>
                        {formatDateTime(entry.timestamp)}
                      </Td>
                      <Td mono nowrap>
                        {entry.actor}
                      </Td>
                      <Td nowrap>
                        <Badge variant="neutral" mono>
                          {entry.category}
                        </Badge>
                      </Td>
                      <Td mono nowrap>
                        {entry.action}
                      </Td>
                      <Td mono muted nowrap>
                        {entry.target || '—'}
                        {entry.nodeId ? (
                          <MonoText size="xs" muted className="ml-1">
                            ({entry.nodeId})
                          </MonoText>
                        ) : null}
                      </Td>
                      <Td nowrap>
                        <StatusDot
                          size="sm"
                          tone={entry.outcome === 'success' ? 'ok' : 'danger'}
                          label={
                            entry.outcome === 'success'
                              ? isZh
                                ? '成功'
                                : 'Success'
                              : isZh
                                ? '失败'
                                : 'Failure'
                          }
                        />
                      </Td>
                      <Td muted>{entry.detail || '—'}</Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : (
              <EmptyState title={isZh ? '暂无审计日志记录' : 'No audit log entries'} />
            )}
          </Panel>
        </div>
      )}
    </div>
  );
};
