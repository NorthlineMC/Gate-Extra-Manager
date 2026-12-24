import type {
  ListenerSaveResponse,
  ListenersState,
  ListenerValidationResult,
  PortSummaryItem,
  ProxyLineInput,
  QuickForwardRequest,
  QuickForwardResponse,
} from '@gate-manager/shared';
import { request } from './api';

export interface ValidateListenersPayload {
  line?: ProxyLineInput;
  lines?: ProxyLineInput[];
  excludeLineId?: string;
}

export const listenersApi = {
  getListeners: (refresh = false) =>
    request<ListenersState>(refresh ? '/listeners?refresh=true' : '/listeners'),

  createListener: (payload: ProxyLineInput) =>
    request<ListenerSaveResponse>('/listeners', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateListener: (id: string, payload: ProxyLineInput) =>
    request<ListenerSaveResponse>(`/listeners/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  enableListener: (id: string) =>
    request<ListenerSaveResponse>(`/listeners/${encodeURIComponent(id)}/enable`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  disableListener: (id: string) =>
    request<ListenerSaveResponse>(`/listeners/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  deleteListener: (id: string) =>
    request<ListenerSaveResponse>(`/listeners/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  validateListeners: (payload: ValidateListenersPayload) =>
    request<ListenerValidationResult>('/listeners/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  quickForward: (payload: QuickForwardRequest) =>
    request<QuickForwardResponse>('/listeners/quick-forward', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPorts: async (): Promise<PortSummaryItem[]> => {
    const res = await request<PortSummaryItem[] | { ports: PortSummaryItem[] }>('/ports');
    if (Array.isArray(res)) return res;
    return res?.ports ?? [];
  },
};
