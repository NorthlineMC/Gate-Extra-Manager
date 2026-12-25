import type {
  AuditCategory,
  AuditLogQueryResponse,
  DrainStateResponse,
  DrainUpdateRequest,
  ExtraBackendsHealthResponse,
  InsightsConnectionsResponse,
  InsightsHistoryResponse,
  InsightsOverviewResponse,
  InsightsRange,
  NetworkDiagnosticReport,
  NetworkDiagnosticRequest,
  NodeConfigInput,
  NodesListResponse,
  NodeSummary,
  NodeTestResult,
  RouteBenchmarkRequest,
  RouteBenchmarkResponse,
  SecurityEventsResponse,
} from '@gate-manager/shared';
import { request } from './api';

function withQuery(path: string, params: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      qs.set(k, String(v));
    }
  }
  const suffix = qs.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export const insightsApi = {
  // Network Insights
  getOverview: (nodeId?: string) =>
    request<InsightsOverviewResponse>(withQuery('/insights/overview', { nodeId })),

  getConnections: (nodeId?: string) =>
    request<InsightsConnectionsResponse>(withQuery('/insights/connections', { nodeId })),

  getHistory: (range: InsightsRange = '1h', nodeId?: string) =>
    request<InsightsHistoryResponse>(withQuery('/insights/history', { range, nodeId })),

  // Route Benchmark & Diagnostics
  runBenchmark: (payload: RouteBenchmarkRequest, nodeId?: string) =>
    request<RouteBenchmarkResponse>(withQuery('/routing/benchmark', { nodeId }), {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runDiagnostics: (payload: NetworkDiagnosticRequest, nodeId?: string) =>
    request<NetworkDiagnosticReport>(withQuery('/listeners/diagnostics', { nodeId }), {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // High Availability: Backend Health & Draining
  getBackendsHealth: (nodeId?: string) =>
    request<ExtraBackendsHealthResponse>(withQuery('/health/backends', { nodeId })),

  getDraining: (nodeId?: string) =>
    request<DrainStateResponse>(withQuery('/draining', { nodeId })),

  setDraining: (payload: DrainUpdateRequest, nodeId?: string) =>
    request<DrainStateResponse>(withQuery('/draining', { nodeId }), {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Security Events & Management Audit Logs
  getSecurityEvents: (nodeId?: string) =>
    request<SecurityEventsResponse>(withQuery('/security/events', { nodeId })),

  getAuditLogs: (params?: { category?: AuditCategory | ''; limit?: number; nodeId?: string }) =>
    request<AuditLogQueryResponse>(
      withQuery('/audit', {
        category: params?.category || undefined,
        limit: params?.limit,
        nodeId: params?.nodeId,
      }),
    ),

  // Multi-Node Management
  listNodes: () => request<NodesListResponse>('/nodes'),

  createNode: (payload: NodeConfigInput) =>
    request<NodeSummary>('/nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateNode: (id: string, payload: Partial<NodeConfigInput>) =>
    request<NodeSummary>(`/nodes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteNode: (id: string) =>
    request<{ deleted: string }>(`/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testNode: (id: string) =>
    request<NodeTestResult>(`/nodes/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getNodeStatus: (id: string) =>
    request<NodeSummary>(`/nodes/${encodeURIComponent(id)}/status`),
};
