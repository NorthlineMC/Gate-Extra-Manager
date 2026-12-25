import type {
  ManagerSettings,
  ManagerSettingsUpdateRequest,
  RuntimeMode,
} from '@gate-manager/shared';
import { LiveRuntimeAdapter } from '../adapters/live-adapter.js';
import type { IGateRuntimeAdapter } from '../adapters/types.js';
import type { ConfigStore } from './config-store.js';
import type { EventBus } from './event-bus.js';
import { ListenerManager } from './listener-manager.js';
import type { LogBuffer } from './log-buffer.js';

export interface RuntimeManagerOptions {
  enableBackgroundTimers?: boolean;
  webPanelPort?: number;
  webPanelHost?: string;
}

export class RuntimeManager {
  public readonly configStore: ConfigStore;
  public readonly logBuffer: LogBuffer;
  public readonly eventBus: EventBus;
  public readonly listenerManager: ListenerManager;
  private readonly adapter: IGateRuntimeAdapter;
  private shutdownPromise: Promise<void> | null = null;

  constructor(
    configStore: ConfigStore,
    logBuffer: LogBuffer,
    eventBus: EventBus,
    options: RuntimeManagerOptions = {},
  ) {
    this.configStore = configStore;
    this.logBuffer = logBuffer;
    this.eventBus = eventBus;
    this.adapter = new LiveRuntimeAdapter(configStore, logBuffer, eventBus, {
      enableBackgroundTimers: options.enableBackgroundTimers ?? true,
    });
    this.listenerManager = new ListenerManager(
      configStore,
      this.adapter,
      logBuffer,
      eventBus,
      {
        webPanelPort: options.webPanelPort,
        webPanelHost: options.webPanelHost,
      },
    );
  }

  public async init(): Promise<void> {
    await this.adapter.init();
    await this.listenerManager.init();
  }

  public getAdapter(): IGateRuntimeAdapter {
    return this.adapter;
  }

  public getListenerManager(): ListenerManager {
    return this.listenerManager;
  }

  public getRuntimeMode(): RuntimeMode {
    return this.configStore.getStoredManagerSettings().runtimeMode;
  }

  public getManagerSettings(): ManagerSettings {
    return this.configStore.getManagerSettings();
  }

  public async updateManagerSettings(
    patch: ManagerSettingsUpdateRequest,
  ): Promise<ManagerSettings> {
    const prevMode = this.getRuntimeMode();
    await this.configStore.updateManagerSettings(patch);
    const nextMode = this.getRuntimeMode();

    await this.adapter.onSettingsUpdated();
    await this.listenerManager.onSettingsUpdated();

    if (nextMode !== prevMode) {
      this.logBuffer.emit('INFO', 'manager', `Switched Gate runtime mode to "${nextMode}"`);
      this.eventBus.recordActivity(
        'info',
        'manager.mode_changed',
        `Switched Gate runtime mode to ${nextMode.toUpperCase()}`,
      );
    }

    this.eventBus.emit('runtime', 'runtime.status', await this.adapter.getStatus());
    return this.getManagerSettings();
  }

  public async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.shutdownPromise = (async () => {
      await this.listenerManager.dispose();
      await this.adapter.dispose();
      await this.logBuffer.flush();
    })();
    try {
      await this.shutdownPromise;
    } finally {
      this.shutdownPromise = null;
    }
  }
}
