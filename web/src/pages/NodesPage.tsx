import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Edit3,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  NodeConfigInput,
  NodeSummary,
  NodeTestResult,
} from '@gate-manager/shared';
import { ApiClientError } from '../lib/api';
import { insightsApi } from '../lib/insights-api';
import { formatBytes, formatDateTime } from '../lib/cn';
import { useI18n } from '../i18n';
import { useToast } from '../context/ToastContext';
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
  Skeleton,
  StatusDot,
  Switch,
  Td,
  Th,
  type StatusTone,
} from '../components/ui/Primitives';

interface NodeDraft {
  name: string;
  apiUrl: string;
  authToken: string;
  tagsText: string;
  enabled: boolean;
}

function createNodeDraft(node?: NodeSummary | null): NodeDraft {
  if (!node) {
    return {
      name: '',
      apiUrl: 'http://127.0.0.1:9090',
      authToken: '',
      tagsText: '',
      enabled: true,
    };
  }
  return {
    name: node.name,
    apiUrl: node.apiUrl,
    authToken: '',
    tagsText: (node.tags ?? []).join(', '),
    enabled: node.enabled,
  };
}

function nodeStatusTone(status: NodeSummary['status']): StatusTone {
  if (status === 'online') return 'ok';
  if (status === 'degraded' || status === 'reconnecting') return 'warn';
  return 'danger';
}

export const NodesPage: React.FC = () => {
  const { locale, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const toast = useToast();
  const navigate = useNavigate();

  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Add / Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingNode, setEditingNode] = useState<NodeSummary | null>(null);
  const [draft, setDraft] = useState<NodeDraft>(() => createNodeDraft());
  const [saving, setSaving] = useState(false);

  // Test connection
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<NodeTestResult | null>(null);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<NodeSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadNodes = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setRefreshing(true);
      try {
        const res = await insightsApi.listNodes();
        setNodes(res.nodes ?? []);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof ApiClientError ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadNodes(false);
  }, [loadNodes]);

  const openAdd = () => {
    setEditingNode(null);
    setDraft(createNodeDraft(null));
    setModalOpen(true);
  };

  const openEdit = (node: NodeSummary) => {
    setEditingNode(node);
    setDraft(createNodeDraft(node));
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.apiUrl.trim()) return;
    setSaving(true);
    try {
      const tags = draft.tagsText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (editingNode) {
        const payload: Partial<NodeConfigInput> = {
          name: draft.name.trim(),
          apiUrl: draft.apiUrl.trim(),
          tags,
          enabled: draft.enabled,
          ...(draft.authToken.trim() ? { authToken: draft.authToken.trim() } : {}),
        };
        await insightsApi.updateNode(editingNode.id, payload);
        toast.success(t('toast.saved'));
      } else {
        const payload: NodeConfigInput = {
          name: draft.name.trim(),
          kind: 'remote',
          apiUrl: draft.apiUrl.trim(),
          authToken: draft.authToken.trim() || undefined,
          tags,
          enabled: draft.enabled,
        };
        await insightsApi.createNode(payload);
        toast.success(isZh ? '已添加远程节点' : 'Remote node added');
      }
      setModalOpen(false);
      await loadNodes(true);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (node: NodeSummary) => {
    setTestingId(node.id);
    setTestResult(null);
    try {
      const res = await insightsApi.testNode(node.id);
      setTestResult(res);
      if (res.reachable && res.authenticated) {
        toast.success(
          isZh ? `节点 ${node.name} 连接正常` : `Node ${node.name} reachable`,
          res.latencyMs !== null ? `${Math.round(res.latencyMs)} ms` : undefined,
        );
      } else {
        toast.warn(
          isZh ? `节点 ${node.name} 连接异常` : `Node ${node.name} check failed`,
          res.error || undefined,
        );
      }
      await loadNodes(false);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await insightsApi.deleteNode(deleteTarget.id);
      setDeleteTarget(null);
      toast.success(isZh ? '已删除节点' : 'Node removed');
      await loadNodes(false);
    } catch (err) {
      toast.error(t('toast.error'), err instanceof ApiClientError ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const statusText = (s: NodeSummary['status']) => {
    switch (s) {
      case 'online':
        return isZh ? '在线' : 'Online';
      case 'degraded':
        return isZh ? '波动' : 'Degraded';
      case 'reconnecting':
        return isZh ? '重连中' : 'Reconnecting';
      default:
        return isZh ? '离线' : 'Offline';
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('nodes.title')}
        subtitle={t('nodes.subtitle')}
        actions={
          <>
            <Button
              size="sm"
              variant="secondary"
              loading={refreshing}
              onClick={() => void loadNodes(true)}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              {t('action.refresh')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={openAdd}
              leftIcon={<Plus className="h-3.5 w-3.5" />}
            >
              {t('nodes.addRemote')}
            </Button>
          </>
        }
      />

      {loadError && (
        <InlineAlert variant="danger" compact>
          {loadError}
        </InlineAlert>
      )}

      {testResult && (
        <InlineAlert
          compact
          variant={testResult.reachable && testResult.authenticated ? 'ok' : 'danger'}
          onDismiss={() => setTestResult(null)}
          title={
            testResult.reachable && testResult.authenticated
              ? isZh
                ? '节点连通性测试通过'
                : 'Node connection test passed'
              : isZh
                ? '节点连通性测试失败'
                : 'Node connection test failed'
          }
        >
          <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[12px]">
            <span>
              {isZh ? '延迟' : 'Latency'}:{' '}
              {testResult.latencyMs !== null ? `${Math.round(testResult.latencyMs)} ms` : '—'}
            </span>
            <span>
              {isZh ? '认证' : 'Auth'}:{' '}
              {testResult.authenticated ? (isZh ? '通过' : 'OK') : isZh ? '失败' : 'Failed'}
            </span>
            {testResult.version && (
              <span>
                {isZh ? '版本' : 'Version'}: {testResult.version}
              </span>
            )}
            {testResult.engine && <span>{testResult.engine}</span>}
            {testResult.error && (
              <span className="text-[var(--status-danger)]">{testResult.error}</span>
            )}
          </div>
        </InlineAlert>
      )}

      <Panel padding="none">
        {loading ? (
          <div className="space-y-2.5 p-4">
            <Skeleton height={28} />
            <Skeleton height={28} />
          </div>
        ) : nodes.length > 0 ? (
          <DataTable>
            <thead>
              <tr>
                <Th>{isZh ? '状态' : 'Status'}</Th>
                <Th>{isZh ? '节点名称' : 'Node'}</Th>
                <Th>{isZh ? 'API 地址' : 'API URL'}</Th>
                <Th>{isZh ? '版本 / 引擎' : 'Version / Engine'}</Th>
                <Th align="right">{isZh ? '活跃连接' : 'Active Conns'}</Th>
                <Th align="right">{isZh ? '累计流量 (↓/↑)' : 'Traffic (↓/↑)'}</Th>
                <Th>{isZh ? '最后在线' : 'Last Seen'}</Th>
                <Th align="right">{t('routing.colActions')}</Th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((node) => (
                <tr key={node.id}>
                  <Td nowrap>
                    <div className="flex flex-col gap-0.5">
                      <StatusDot
                        size="sm"
                        tone={nodeStatusTone(node.status)}
                        pulse={node.status === 'reconnecting'}
                        label={statusText(node.status)}
                      />
                      {node.reconnectAttempts > 0 && node.status !== 'online' && (
                        <MonoText size="xs" muted>
                          {isZh ? `重试 ${node.reconnectAttempts} 次` : `retry #${node.reconnectAttempts}`}
                        </MonoText>
                      )}
                      {node.lastError && (
                        <span
                          className="max-w-[160px] truncate text-[11px] text-[var(--status-danger)]"
                          title={node.lastError}
                        >
                          {node.lastError}
                        </span>
                      )}
                    </div>
                  </Td>
                  <Td nowrap>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-[var(--text-primary)]">{node.name}</span>
                      <Badge variant={node.kind === 'local' ? 'accent' : 'neutral'}>
                        {node.kind === 'local'
                          ? isZh
                            ? '本地'
                            : 'Local'
                          : isZh
                            ? '远程'
                            : 'Remote'}
                      </Badge>
                      {node.draining && (
                        <Badge variant="warn">{isZh ? '排空中' : 'Draining'}</Badge>
                      )}
                      {node.tags.map((tag) => (
                        <Badge key={tag} variant="default" mono>
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  </Td>
                  <Td mono nowrap>
                    <div className="flex items-center gap-1.5">
                      <span>{node.apiUrl}</span>
                      {node.hasAuthToken && (
                        <Badge variant="default" mono title="Bearer Token">
                          Bearer ••••
                        </Badge>
                      )}
                    </div>
                  </Td>
                  <Td mono muted nowrap>
                    {node.version || '—'}
                    {node.engine ? ` · ${node.engine}` : ''}
                  </Td>
                  <Td mono align="right" nowrap>
                    {node.activeConnections !== null ? node.activeConnections : '—'}
                  </Td>
                  <Td mono muted align="right" nowrap>
                    {node.totalIngressBytes !== null && node.totalEgressBytes !== null
                      ? `↓${formatBytes(node.totalIngressBytes)} ↑${formatBytes(node.totalEgressBytes)}`
                      : '—'}
                  </Td>
                  <Td mono muted nowrap>
                    {formatDateTime(node.lastSeenAt)}
                  </Td>
                  <Td align="right" nowrap>
                    <div className="inline-flex items-center gap-1">
                      <Button
                        size="xs"
                        variant="secondary"
                        loading={testingId === node.id}
                        onClick={() => void handleTest(node)}
                        title={isZh ? '测试连接' : 'Test Connection'}
                      >
                        <Radio className="h-3 w-3" />
                        {isZh ? '测试' : 'Test'}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          navigate(
                            node.kind === 'local'
                              ? '/insights'
                              : `/insights?nodeId=${encodeURIComponent(node.id)}`,
                          )
                        }
                        title={isZh ? '查看监控' : 'View Insights'}
                      >
                        <Activity className="h-3.5 w-3.5" />
                      </Button>
                      {node.kind === 'remote' && (
                        <>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => openEdit(node)}
                            title={t('action.edit')}
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                            onClick={() => setDeleteTarget(node)}
                            title={t('action.delete')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : (
          <EmptyState
            title={isZh ? '暂无已注册节点' : 'No nodes registered'}
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={openAdd}
                leftIcon={<Plus className="h-3.5 w-3.5" />}
              >
                {t('nodes.addRemote')}
              </Button>
            }
          />
        )}
      </Panel>

      {/* Add / Edit Remote Node Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={
          editingNode
            ? isZh
              ? `编辑节点 — ${editingNode.name}`
              : `Edit Node — ${editingNode.name}`
            : t('nodes.addRemote')
        }
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              {t('action.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!draft.name.trim() || !draft.apiUrl.trim()}
              onClick={(e) => void handleSave(e)}
            >
              {t('action.save')}
            </Button>
          </div>
        }
      >
        <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
          <FormRow layout="top" required label={isZh ? '节点名称' : 'Node Name'}>
            <Input
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder={isZh ? '例如：香港入口节点-01' : 'e.g. hk-edge-01'}
              required
            />
          </FormRow>

          <FormRow
            layout="top"
            required
            label={isZh ? 'Gate Extra API 地址' : 'Gate Extra API URL'}
            hint={isZh ? '例如 http://10.0.0.2:9090' : 'e.g. http://10.0.0.2:9090'}
          >
            <Input
              mono
              value={draft.apiUrl}
              onChange={(e) => setDraft((d) => ({ ...d, apiUrl: e.target.value }))}
              placeholder="http://10.0.0.2:9090"
              required
            />
          </FormRow>

          <FormRow
            layout="top"
            label={isZh ? 'API 认证令牌 (Bearer Token)' : 'API Bearer Token'}
            hint={
              editingNode?.hasAuthToken
                ? isZh
                  ? '已配置令牌；留空则保持原令牌不变'
                  : 'Token configured; leave blank to keep unchanged'
                : isZh
                  ? '当远程节点启用 extra.apiAuth 时必填'
                  : 'Required when remote node has extra.apiAuth enabled'
            }
          >
            <Input
              mono
              type="password"
              autoComplete="new-password"
              value={draft.authToken}
              onChange={(e) => setDraft((d) => ({ ...d, authToken: e.target.value }))}
              placeholder={editingNode?.hasAuthToken ? '••••••••••••' : ''}
            />
          </FormRow>

          <FormRow
            layout="top"
            label={isZh ? '标签（逗号分隔，可选）' : 'Tags (comma-separated, optional)'}
          >
            <Input
              mono
              value={draft.tagsText}
              onChange={(e) => setDraft((d) => ({ ...d, tagsText: e.target.value }))}
              placeholder="hk, bgp, edge"
            />
          </FormRow>

          <Switch
            checked={draft.enabled}
            onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))}
            label={isZh ? '启用节点轮询与管理' : 'Enable node polling & management'}
          />
        </form>
      </Modal>

      {/* Delete Confirmation */}
      <ConfirmModal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        danger
        loading={deleting}
        title={isZh ? '删除远程节点' : 'Remove Remote Node'}
        description={
          isZh
            ? `确定从管理列表移除节点「${deleteTarget?.name ?? ''}」？此操作不会停止远程 Gate 进程。`
            : `Remove "${deleteTarget?.name ?? ''}" from the manager? This will not stop the remote Gate process.`
        }
        confirmLabel={t('action.delete')}
        cancelLabel={t('action.cancel')}
      />
    </div>
  );
};
