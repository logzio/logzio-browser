import { RUMConfig } from './config';
import { RUMConfigOptions } from './config/types';
import { RUMSessionManager } from './context/RUMSessionManager';
import { LogzioContextManager } from './context/LogzioContextManager';
import { rumLogger } from './shared';
import { withoutUserAttributes, userAttributesOf } from './utils/userAttributes';
import { OpenTelemetryProvider } from './openTelemetry/setup';
import { NavigationTracker, MutationObserverTracker } from './instrumentation/trackers';

/**
 * This class represents the Logzio RUM SDK.
 * It initializes the RUM SDK and provides methods to get the configuration and shutdown the SDK.
 */
export class LogzioRUM {
  private static session: RUMSessionManager | null = null;
  private static instance: LogzioRUM | null = null;

  private constructor(private readonly config: RUMConfig) {}

  /**
   * Initializes and starts the Logzio RUM SDK.
   * @param config - The configuration for the RUM SDK.
   */
  public static init(config: Partial<RUMConfigOptions>): void {
    if (LogzioRUM.instance) {
      rumLogger.warn('LogzioRUM is already initialized.');
      return;
    }

    try {
      const rumConfig = new RUMConfig(config);
      const sdk = new LogzioRUM(rumConfig);
      LogzioRUM.instance = sdk;
      sdk.start();
    } catch (error) {
      rumLogger.error('Failed to initialize LogzioRUM due to error: ', error);
    }
  }

  /**
   * Starts the Logzio RUM SDK and registers the instrumentations.
   */
  private start(): void {
    try {
      this.initComponents();
      rumLogger.debug('Initializing LogzioRUM');
      const openTelemetryProvider = OpenTelemetryProvider.getInstance(this.config);
      openTelemetryProvider.registerProviders();
      this.startSession(openTelemetryProvider);
      openTelemetryProvider.registerInstrumentations();
      rumLogger.info('LogzioRUM initialized');
    } catch (error) {
      // Never hand a half-started SDK to setUser/setAttributes, and let init() be retried.
      LogzioRUM.session = null;
      LogzioRUM.instance = null;
      // The provider singleton holds this attempt's config; a retry must build a new one.
      OpenTelemetryProvider.shutdown().catch(() => {});
      rumLogger.error('Failed to start LogzioRUM due to error: ', error);
    }
  }

  private initComponents(): void {
    rumLogger.setLevel(this.config.logLevel);
    NavigationTracker.getInstance().init();

    // Initialize MutationObserver early for dead click detection
    if (this.config.enable?.frustrationDetection) {
      MutationObserverTracker.getInstance().init();
    }
  }

  /**
   * Starts the session and wires the session manager to the opentelemetry processors.
   */
  private startSession(openTelemetryProvider: OpenTelemetryProvider): void {
    LogzioRUM.session = new RUMSessionManager(this.config);
    LogzioRUM.session.start();
    openTelemetryProvider.setSessionManager(LogzioRUM.session);
  }

  /**
   * Returns the configuration for the RUM SDK.
   * @returns The configuration for the RUM SDK.
   */
  public getConfig(): RUMConfig {
    return this.config;
  }

  /**
   * Gets a copy of the current custom attributes.
   * @returns The current custom attributes or undefined if not initialized.
   */
  public static getAttributes(): Record<string, any> | undefined {
    if (!LogzioRUM.instance) return undefined;

    const contextManager = LogzioContextManager.getInstance();
    return contextManager.getCurrentCustomAttributes();
  }

  /**
   * Sets custom attributes that will be applied to all future spans and logs.
   * Replaces the entire custom attributes map.
   * @param attributes - The custom attributes to set.
   */
  public static setAttributes(attributes: Record<string, any>): void {
    if (!LogzioRUM.instance) {
      rumLogger.warn('LogzioRUM not initialized. Call init() first.');
      return;
    }

    const contextManager = LogzioContextManager.getInstance();
    // The user set by setUser() is managed separately and survives setAttributes().
    contextManager.setCustomAttributes({
      ...withoutUserAttributes(attributes),
      ...userAttributesOf(contextManager.getCurrentCustomAttributes()),
    });
  }

  /**
   * Identifies the signed-in user on all future spans and logs (`enduser.id`, `enduser.name`).
   * Call after sign-in; call `clearUser()` on sign-out. The ID is stored with the session so it
   * survives a reload; the name is kept in memory only (pass it again on each page load). A
   * different user than the one identified earlier in this session starts a new session.
   * @param user - The user ID, and optionally a display name.
   */
  public static setUser(user: { id: string; name?: string }): void {
    if (!LogzioRUM.instance || !LogzioRUM.session) {
      rumLogger.warn('LogzioRUM not initialized. Call init() first.');
      return;
    }
    if (typeof user?.id !== 'string' || !user.id) {
      rumLogger.warn('setUser requires a non-empty string id.');
      return;
    }
    try {
      LogzioRUM.session.identifyUser(user.id, user.name);
    } catch (error) {
      rumLogger.error('Failed to set user:', error);
    }
  }

  /**
   * Sign-out: removes the user set by `setUser` from all future spans and logs, and from storage.
   */
  public static clearUser(): void {
    if (!LogzioRUM.instance || !LogzioRUM.session) return;
    try {
      LogzioRUM.session.forgetUser();
    } catch (error) {
      rumLogger.error('Failed to clear user:', error);
    }
  }

  /**
   * Gets the current session manager instance.
   * @returns The session manager or null if not initialized.
   */
  public static getSession(): RUMSessionManager | null {
    return LogzioRUM.session;
  }

  /**
   * Shuts down the Logzio RUM SDK.
   */
  public static async shutdown(): Promise<void> {
    try {
      if (LogzioRUM.session) {
        LogzioRUM.session.shutdown();
        LogzioRUM.session = null;
      }

      await OpenTelemetryProvider.shutdown();
      NavigationTracker.shutdown();
      LogzioContextManager.getInstance().disable();

      rumLogger.debug('LogzioRUM shutdown completed');
    } catch (error) {
      rumLogger.error('Error during LogzioRUM shutdown:', error);
    } finally {
      // Always clear static state, even if shutdown fails
      LogzioRUM.instance = null;
    }
  }
}

// Make LogzioRUM available globally for browser usage
if (typeof window !== 'undefined') {
  (window as any).LogzioRUM = LogzioRUM;
}
