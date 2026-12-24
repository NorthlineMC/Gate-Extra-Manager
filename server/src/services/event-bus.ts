import type { ActivityEvent, WsOpsEvent } from '@gate-manager/shared';

export type OpsChannel = 'runtime' | 'metrics' | 'health' | 'players' | 'config';

export interface OpsBusEnvelope {
  channel: OpsChannel;
  event: WsOpsEvent;
}

export type OpsListener = (envelope: OpsBusEnvelope) => void;

export class EventBus {
  private listeners = new Set<OpsListener>();
  private recentEvents: ActivityEvent[] = [];
  private activitySeq = 1;
  private readonly maxRecent = 50;

  public subscribe(listener: OpsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public publish<T extends WsOpsEvent>(channel: OpsChannel, event: T): void {
    const envelope: OpsBusEnvelope = { channel, event };
    for (const listener of this.listeners) {
      try {
        listener(envelope);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  public emit(
    channel: OpsChannel,
    type: WsOpsEvent['type'],
    payload: unknown,
  ): void {
    const event = {
      type,
      timestamp: new Date().toISOString(),
      payload,
    } as WsOpsEvent;
    this.publish(channel, event);
  }

  public recordActivity(
    severity: 'info' | 'warn' | 'error',
    type: string,
    message: string,
  ): ActivityEvent {
    const evt: ActivityEvent = {
      id: `evt_${String(this.activitySeq++).padStart(4, '0')}`,
      timestamp: new Date().toISOString(),
      severity,
      type,
      message,
    };
    this.recentEvents.unshift(evt);
    if (this.recentEvents.length > this.maxRecent) {
      this.recentEvents.length = this.maxRecent;
    }
    return evt;
  }

  public getRecentEvents(limit = 10): ActivityEvent[] {
    return this.recentEvents.slice(0, limit);
  }
}
