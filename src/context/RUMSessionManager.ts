import { Logger, logs } from '@opentelemetry/api-logs';
import { AttributeNames as otelAttributeNames } from '@opentelemetry/instrumentation-user-interaction';
import type { RUMConfig } from '../config';
import { generateId, LocalStorageStore, hashId } from '../utils';
import { applyUserAttributes, getUserId } from '../utils/userAttributes';
import {
  EventListener,
  DOM_EVENT,
  ACTIVITY_EVENTS,
  rumLogger,
  LOGZIO_RUM_PROVIDER_NAME,
} from '../shared';
import { OpenTelemetryProvider } from '../openTelemetry/setup';
import {
  NavigationEventData,
  NavigationEventType,
  NavigationTracker,
} from '../instrumentation/trackers';
import { LogzioUserInteractionInstrumentation } from '../instrumentation/UserInteractions';
import { ATTR_SESSION_ID } from '../instrumentation';
import { RUMView } from './RUMView';
import type { ActiveViewInfo } from './types';

/**
 * This class represents the session manager for the RUM.
 * It starts and ends views, and manages the session.
 */
export class RUMSessionManager {
  private static readonly LOGZIO_SESSION_ID: string = 'logzio-rum-session-id';
  private static readonly LOGZIO_LAST_ACTIVITY: string = 'logzio-rum-last-activity';
  private static readonly LOGZIO_SESSION_END_LOCK: string = 'logzio-rum-session-end-lock';
  private static readonly LOGZIO_SESSION_USER: string = 'logzio-rum-session-user';
  private static readonly LOGZIO_SESSION_START: string = 'logzio-rum-session-start';
  private static readonly LAST_ACTIVITY_CHECK_INTERVAL: number = 10000; // 10 seconds
  private static readonly SESSION_END_EVENT_NAME = 'session_end';

  private sessionId: string | null = null;
  private startTime: number | null = null;
  private maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  private view: RUMView | null = null;
  private eventListeners: EventListener[] = [];
  private inactivityInterval: ReturnType<typeof setInterval> | null = null;
  private logsProvider: Logger = logs.getLogger(LOGZIO_RUM_PROVIDER_NAME);
  private hasEnded: boolean = false;
  /* Hash of the user identified in this session; kept after sign-out to detect a different user. */
  private sessionUserHash: string | null = null;
  private lastActivityWriteTime: number = 0;
  private static readonly ACTIVITY_WRITE_THROTTLE_MS: number = 2000;

  constructor(private readonly config: RUMConfig) {}

  /**
   * Starts a session.
   */
  public start(): void {
    this.init();
    rumLogger.debug(`Starting session ${this.getSessionId()}.`);
    this.setupEventsListeners();
    this.startView();
    this.updateActivityTime();
    this.scheduleInactivityTimeoutCheck();
  }

  /**
   * Renews a session with a new session id (max duration, or a different user signing in).
   * @param beforeNewView - runs after the old view and session ended and before the new view
   * starts (used to switch user attributes at the right moment).
   */
  private renewWithNewSessionId(beforeNewView?: () => void): void {
    this.view?.end();
    this.tryEmitSessionEndOnce();
    this.startNewSession();
    rumLogger.debug(`Starting a new session ${this.getSessionId()}.`);
    this.hasEnded = false;
    beforeNewView?.();
    this.carryUserIntoSession();
    this.resetDurationTimer();
    this.startView();
  }

  /**
   * Renews the session when the session changed in a different tab or was previously timed out.
   */
  public renew(): void {
    this.view?.end();
    this.init();
    this.hasEnded = false;
    rumLogger.debug(`Renewing session ${this.getSessionId()}.`);
    this.startView();
    // A timed-out tab stopped its inactivity check; watch the renewed session again.
    if (!this.inactivityInterval) this.scheduleInactivityTimeoutCheck();
  }

  /**
   * Initializes the session: continues the stored session if it is still alive (reload, next
   * page, another tab), otherwise ends it (emitting its session_end) and starts a new one.
   */
  private init(): void {
    const storedId = LocalStorageStore.get(RUMSessionManager.LOGZIO_SESSION_ID);
    if (storedId && this.isStoredSessionAlive()) {
      this.sessionId = storedId;
      this.startTime =
        Number(LocalStorageStore.get(RUMSessionManager.LOGZIO_SESSION_START)) || Date.now();
      this.syncSampling();
      this.restoreUser();
    } else {
      if (storedId) this.endExpiredStoredSession(storedId);
      this.startNewSession();
      this.carryUserIntoSession();
    }
    this.resetDurationTimer();
  }

  /**
   * Starts a fresh session: new id and start time (both stored), no stored user, and its own
   * sampling decision.
   */
  private startNewSession(): void {
    this.clearSessionUser();
    this.sessionId = this.generateNewSessionId();
    this.startTime = Date.now();
    LocalStorageStore.set(RUMSessionManager.LOGZIO_SESSION_START, String(this.startTime));
    // A new session is active now: other tabs reading it must not see a stale last activity.
    LocalStorageStore.set(RUMSessionManager.LOGZIO_LAST_ACTIVITY, String(this.startTime));
    this.lastActivityWriteTime = this.startTime;
    this.syncSampling();
  }

  /**
   * A stored session is alive if it had activity within the inactivity timeout and is
   * younger than the max duration. Without timestamps it can't be trusted, so it is not alive.
   */
  private isStoredSessionAlive(): boolean {
    const now = Date.now();
    const lastActivity = Number(LocalStorageStore.get(RUMSessionManager.LOGZIO_LAST_ACTIVITY));
    const start = Number(LocalStorageStore.get(RUMSessionManager.LOGZIO_SESSION_START));
    if (!lastActivity || !start) return false;
    if (now - lastActivity > this.config.session!.timeoutMs) return false;
    if (now - start > this.config.session!.maxDurationMs) return false;
    return true;
  }

  /**
   * The previous session ended while no tab was open (the usual case: the last tab was closed).
   * Emit its session_end now, under the cross-tab lock.
   */
  private endExpiredStoredSession(storedId: string): void {
    const lastActivity = Number(LocalStorageStore.get(RUMSessionManager.LOGZIO_LAST_ACTIVITY));
    const start = Number(LocalStorageStore.get(RUMSessionManager.LOGZIO_SESSION_START));
    const duration = lastActivity && start ? Math.max(0, lastActivity - start) : 0;
    this.syncSampling(storedId);
    this.tryEmitSessionEndOnce(storedId, duration);
  }

  /**
   * Applies the session's sampling decision (stored with the session id, rolled once per session).
   */
  private syncSampling(sessionId: string | null = this.sessionId): void {
    if (sessionId) OpenTelemetryProvider.getInstance(this.config).syncSampling(sessionId);
  }

  /**
   * Generates a new session id and stores it to notify other tabs about the new session.
   * @returns The new session id.
   */
  private generateNewSessionId(): string {
    const newSessionId = generateId();
    LocalStorageStore.set(RUMSessionManager.LOGZIO_SESSION_ID, newSessionId);
    return newSessionId;
  }

  /**
   * Starts a view.
   */
  private startView(): void {
    this.view = new RUMView(this.sessionId!, this.config);
    this.view.start();
  }

  /**
   * Ends the session gracefully.
   */
  public end(): void {
    rumLogger.debug(`Ending session ${this.getSessionId()}.`);
    this.view?.end();
    this.forceFlush();
    this.clearMaxDurationTimer();
  }

  /**
   * Tries to emit a session end event using a cross-tab lock to prevent duplicates.
   * Only the first tab to acquire the lock will emit the event.
   */
  private tryEmitSessionEndOnce(
    sessionId: string | null = this.sessionId,
    duration: number = this.getDuration(),
  ): void {
    if (!sessionId) return;

    try {
      const lockKey = RUMSessionManager.LOGZIO_SESSION_END_LOCK;
      const emitterId = generateId();
      const lockValue = `${sessionId}:${emitterId}`;

      // Try to acquire the lock
      const existingLock = LocalStorageStore.get(lockKey);

      // If lock exists and is for the same session, another tab already emitted
      if (existingLock && existingLock.startsWith(`${sessionId}:`)) {
        rumLogger.debug(`Session end already emitted by another tab for session ${sessionId}`);
        return;
      }

      // Set the lock
      LocalStorageStore.set(lockKey, lockValue);

      // Verify we won the race (best-effort lock)
      const verifyLock = LocalStorageStore.get(lockKey);
      if (verifyLock !== lockValue) {
        rumLogger.debug(`Lost race to emit session end for session ${sessionId}`);
        return;
      }

      // We won the lock, emit the event
      this.generateSessionEndEvent(sessionId, duration);
    } catch (error) {
      rumLogger.warn('Failed to acquire session end lock:', error);
      // On error, emit anyway to avoid losing the event
      this.generateSessionEndEvent(sessionId, duration);
    }
  }

  /**
   * Generates a session end event to indicate the session has ended.
   * This event is always called by the tab which started the session, since it started first.
   * Other tabs will not generate this event, since they will never timeout or reach max duration prior to the first tab.
   */
  private generateSessionEndEvent(sessionId: string, duration: number): void {
    if (this.config.enable?.viewEvents) {
      this.logsProvider.emit({
        severityText: 'INFO',
        attributes: {
          [ATTR_SESSION_ID]: sessionId,
          [otelAttributeNames.EVENT_TYPE]: RUMSessionManager.SESSION_END_EVENT_NAME,
          duration,
        },
      });
    }
  }

  /**
   * Resumes the session if was inactive for a while.
   * If the session was timed out, renews it.
   */
  public resume(): void {
    // Check before recording this activity, or it would revive a session that already expired.
    if (
      !LocalStorageStore.get(RUMSessionManager.LOGZIO_SESSION_ID) ||
      this.hasEnded ||
      !this.isStoredSessionAlive()
    ) {
      this.renew();
    }
    this.updateActivityTime();
  }

  /**
   * Resets the max session duration timer.
   */
  private resetDurationTimer(): void {
    this.clearMaxDurationTimer();
    const elapsed = this.startTime ? Date.now() - this.startTime : 0;
    this.maxDurationTimer = setTimeout(
      () => this.renewWithNewSessionId(),
      Math.max(0, this.config.session!.maxDurationMs - elapsed),
    );
  }

  /**
   * Clears the max duration timer.
   */
  private clearMaxDurationTimer(): void {
    if (this.maxDurationTimer) clearTimeout(this.maxDurationTimer);
    this.maxDurationTimer = null;
  }

  /**
   * Clears the session id (the session ended), and the user stored with it.
   */
  private clearSessionId(): void {
    LocalStorageStore.remove(RUMSessionManager.LOGZIO_SESSION_ID);
    this.clearSessionUser();
  }

  /**
   * Identifies the signed-in user. A different user than the one identified earlier in this session
   * (even after sign-out and a page load) starts a new session. Only the ID is stored, with the
   * session id, so it survives a reload; the name stays in memory.
   */
  public identifyUser(userId: string, name?: string): void {
    const hash = hashId(userId);
    const apply = () => applyUserAttributes(userId, name);
    if (this.sessionUserHash && this.sessionUserHash !== hash) {
      rumLogger.debug('A different user signed in: starting a new session.');
      this.renewWithNewSessionId(apply); // stores the user with the new session
    } else {
      apply();
      this.sessionUserHash = hash;
      this.storeUser({ sessionId: this.sessionId, userId, userHash: hash });
    }
  }

  /**
   * Sign-out: removes the user from future records and the stored ID. A hash of the ID is kept
   * until the session ends, so a different user signing in next starts a new session.
   */
  public forgetUser(): void {
    applyUserAttributes(null);
    if (this.sessionUserHash) {
      this.storeUser({ sessionId: this.sessionId, userHash: this.sessionUserHash });
    }
  }

  /**
   * Restores the user stored for the current session (page load, or a session change made by
   * another tab). The name is not stored, so it is not restored.
   */
  private restoreUser(): void {
    const stored = this.readStoredUser();
    this.sessionUserHash = stored?.userHash ?? null;
    applyUserAttributes(stored?.userId ?? null);
  }

  /**
   * A new session started while the app is still signed in (inactivity, max duration): the
   * in-memory user carries over to it.
   */
  private carryUserIntoSession(): void {
    const userId = getUserId();
    if (!userId) return;
    this.sessionUserHash = hashId(userId);
    this.storeUser({ sessionId: this.sessionId, userId, userHash: this.sessionUserHash });
  }

  private readStoredUser(): { userId?: string; userHash: string } | null {
    try {
      const stored = JSON.parse(
        LocalStorageStore.get(RUMSessionManager.LOGZIO_SESSION_USER) || 'null',
      );
      if (stored && stored.sessionId === this.sessionId && typeof stored.userHash === 'string') {
        return {
          userHash: stored.userHash,
          userId: typeof stored.userId === 'string' ? stored.userId : undefined,
        };
      }
    } catch (error) {
      rumLogger.debug('Ignoring malformed stored user:', error);
    }
    return null;
  }

  private storeUser(value: { sessionId: string | null; userId?: string; userHash: string }): void {
    LocalStorageStore.set(RUMSessionManager.LOGZIO_SESSION_USER, JSON.stringify(value));
  }

  private clearSessionUser(): void {
    this.sessionUserHash = null;
    LocalStorageStore.remove(RUMSessionManager.LOGZIO_SESSION_USER);
  }

  /**
   * Clears the last activity time.
   */
  private clearLastActivityTime(): void {
    LocalStorageStore.remove(RUMSessionManager.LOGZIO_LAST_ACTIVITY);
  }

  /**
   * Times out the session.
   */
  private timeoutSession(): void {
    this.tryEmitSessionEndOnce();
    this.end();
    this.clearInactivityTimeoutInterval();
    this.clearSessionId();
    this.sessionId = null;
    this.hasEnded = true;
  }

  /**
   * Sets up the event listeners.
   */
  private setupEventsListeners(): void {
    this.setupVisibilityListener();
    this.setupUnloadListener();
    this.setupSessionIdChangeListener();
    this.setupNavigationListener();
    this.setupActivityListeners();
  }

  /**
   * Sets up the visibility listener.
   * To follow tab visibility and flush the data when the tab is hidden.
   */
  private setupVisibilityListener(): void {
    const eventListener = new EventListener();
    eventListener.set(document, DOM_EVENT.VISIBILITY_CHANGE, () => {
      if (document.hidden) this.flushOnHide();
      else this.resume();
    });
    this.eventListeners.push(eventListener);
  }

  /**
   * Sets up the unload listener.
   * `pagehide` fires reliably on mobile and doesn't block the back/forward cache, unlike
   * `beforeunload`. A page going into the cache (persisted) may come back, so it only flushes.
   */
  private setupUnloadListener(): void {
    const eventListener = new EventListener<PageTransitionEvent>();
    eventListener.set(window, DOM_EVENT.PAGE_HIDE, (event) => {
      if (event.persisted) {
        this.flushOnHide();
      } else {
        this.end(); // ends the view; the session continues on the next page load
      }
    });
    this.eventListeners.push(eventListener);
  }

  /**
   * Sets up the session id change listener.
   * To correlate the active session with other tabs.
   */
  private setupSessionIdChangeListener(): void {
    const eventListener = new EventListener<StorageEvent>();
    eventListener.set(window, DOM_EVENT.STORAGE, (e) => {
      if (e.key === RUMSessionManager.LOGZIO_SESSION_ID) {
        if (e.newValue === null) this.end();
        else if (e.newValue !== this.sessionId) this.renew();
      }
    });
    this.eventListeners.push(eventListener);
  }

  /**
   * Sets up the navigation listener.
   * To start a new view when a navigation event occurs.
   */
  private setupNavigationListener(): void {
    const navigationTracker = NavigationTracker.getInstance();
    if (this.config.enable!.navigation) {
      const boundNavigationListener = this.onNavigation.bind(this);
      navigationTracker.subscribe(NavigationEventType.STARTED, boundNavigationListener);
    }
  }

  /**
   * Sets up the activity listeners.
   * To update the last user activity time.
   */
  private setupActivityListeners(): void {
    ACTIVITY_EVENTS.forEach((event) => {
      const eventListener = new EventListener();
      eventListener.set(window, event, () => {
        this.updateActivityTime();
      });
      this.eventListeners.push(eventListener);
    });
  }

  /**
   * Starts a new view when a navigation event occurs.
   * If the session has ended or is invalid, renew it first.
   */
  private onNavigation(event?: NavigationEventData): void {
    const previous = this.view;
    if (this.hasEnded || !this.sessionId) {
      rumLogger.debug('Session invalid during navigation, renewing session');
      this.renew(); // renew() calls startView()
    } else if (!previous || isNewRoute(new URL(previous.getUrl()), window.location)) {
      previous?.end();
      this.startView();
    } else {
      return;
    }
    this.view?.emitRouteChange(previous, event?.type);
  }

  /**
   * Schedules the inactivity timeout check.
   */
  public scheduleInactivityTimeoutCheck(): void {
    this.inactivityInterval = setInterval(() => {
      const lastActivity = LocalStorageStore.get(RUMSessionManager.LOGZIO_LAST_ACTIVITY);
      if (
        lastActivity &&
        Date.now() - parseInt(lastActivity, 10) > this.config.session!.timeoutMs
      ) {
        this.timeoutSession();
      }
    }, RUMSessionManager.LAST_ACTIVITY_CHECK_INTERVAL);
  }

  /**
   * Clears the inactivity interval.
   */
  private clearInactivityTimeoutInterval(): void {
    if (this.inactivityInterval) clearInterval(this.inactivityInterval);
    this.inactivityInterval = null;
  }

  /**
   * Updates the last activity time.
   * Throttled to avoid excessive localStorage writes from high-frequency events (e.g. scroll).
   */
  private updateActivityTime(): void {
    const now = Date.now();
    if (now - this.lastActivityWriteTime < RUMSessionManager.ACTIVITY_WRITE_THROTTLE_MS) return;
    this.lastActivityWriteTime = now;
    LocalStorageStore.set(RUMSessionManager.LOGZIO_LAST_ACTIVITY, now.toString());
  }

  /**
   * Emits the view's web vitals so far, then flushes. The page hiding is the last reliable moment
   * on mobile.
   */
  private flushOnHide(): void {
    try {
      this.view?.flushWebVitals();
    } catch (error) {
      rumLogger.debug('Failed to flush web vitals:', error);
    }
    this.forceFlush();
  }

  /**
   * Forces a flush of the data.
   */
  private forceFlush(): void {
    // End open clicks first, so their spans go out with this flush. Never skip the flush itself.
    try {
      LogzioUserInteractionInstrumentation.finalizeOpenClicks();
    } finally {
      OpenTelemetryProvider.getInstance(this.config).forceFlush();
    }
  }

  /**
   * Returns the session id.
   * @returns The session id.
   */
  public getSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * Returns the duration of the session.
   * @returns The duration of the session in milliseconds.
   */
  public getDuration(): number {
    // prettier-ignore
    return this.startTime
            ? Date.now() - this.startTime
            : 0;
  }

  /**
   * Returns the current active view information as an immutable snapshot.
   * @returns The active view info or null if no view is active.
   */
  public getActiveView(): ActiveViewInfo | null {
    if (!this.view) {
      return null;
    }

    return {
      id: this.view.getViewId(),
      url: this.view.getUrl(),
      startedAt: this.view.getStartTime() || Date.now(),
      durationMs: this.view.getDuration(),
    };
  }

  /**
   * Returns the view that was active at a specific timestamp.
   * For now, this returns the current view if it covers the timestamp,
   * or null otherwise. Future enhancement could maintain a view timeline.
   * @param timestamp - The timestamp to check (milliseconds since epoch)
   * @returns The view info that was active at the timestamp, or null if no view is active.
   */
  public getActiveViewAt(timestamp: number): ActiveViewInfo | null {
    const currentView = this.getActiveView();
    if (!currentView) {
      return null;
    }

    if (timestamp >= currentView.startedAt) {
      return currentView;
    }

    return null;
  }

  /**
   * Shuts down the session manager gracefully.
   */
  public shutdown(): void {
    this.end();
    this.clearInactivityTimeoutInterval();
    this.clearSessionId();
    this.clearLastActivityTime();

    this.eventListeners.forEach((eventListener) => {
      eventListener.remove();
    });
    this.eventListeners = [];
  }
}

/**
 * Same rule as Datadog RUM: a new view when the path changes, or when the hash changes and is a
 * route (`#/cart`), not an in-page anchor (`#reviews` matching an element id). Query-only changes
 * stay in the view.
 */
export function isNewRoute(previous: URL, current: Location): boolean {
  const hashPath = (hash: string) => hash.split('?')[0];
  const id = current.hash.substring(1);
  const isAnchor = id !== '' && !!document.getElementById(id);
  return (
    previous.pathname !== current.pathname ||
    (!isAnchor && hashPath(previous.hash) !== hashPath(current.hash))
  );
}
