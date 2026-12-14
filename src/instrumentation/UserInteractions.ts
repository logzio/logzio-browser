import { InstrumentationBase } from '@opentelemetry/instrumentation';
import { trace, Span, context } from '@opentelemetry/api';
import {
  AttributeNames as otelAttributeNames,
  UserInteractionInstrumentationConfig,
  EventName,
  ShouldPreventSpanCreation,
} from '@opentelemetry/instrumentation-user-interaction';
import { getElementXPath } from '@opentelemetry/sdk-trace-web';
import { getActionName } from '../utils/actionName';
import { TimeBoundQueue } from '../utils';
import { EventMonitor, EventsCounter } from '../utils/EventCounter';
import { isPassiveInteractiveControl, findActionableAncestor } from '../utils/domInteractivity';
import {
  DOM_EVENT,
  EventListener,
  rumLogger,
  CLICK_ACTIVITY_EVENTS,
  DEAD_CLICK_FINALIZATION_DELAY_MS,
  DEAD_CLICK_IDLE_WINDOW_MS,
  ACTION_MAX_PENDING_REQUESTS_MS,
} from '../shared';
import { RUMConfig } from '../config';
import {
  ATTR_FRUSTRATION_RAGE_CLICKS_COUNT,
  ATTR_FRUSTRATION_TYPE,
  ATTR_TARGET_ARIA_LABEL,
  ATTR_TARGET_TEXT,
  ATTR_TARGET_NAME_SOURCE,
  ATTR_TARGET_ROUTE,
  ATTR_ACTION_PENDING_REQUESTS_TIMED_OUT,
  ATTR_CLICK_HAS_ACTIVITY,
  ATTR_ACTION_ID,
  FrustrationType,
  SpanName,
} from './semconv';
import {
  NavigationTracker,
  NavigationEventType,
  NavigationEventData,
  MutationObserverTracker,
} from './trackers';

const NAVIGATION_CLICK_THRESHOLD_MS = 100;

/* If we want to support monitoring other events in the future. */
const DEFAULT_INSTRUMENTED_EVENTS: EventName[] = [DOM_EVENT.CLICK];

// All events we can potentially track - setup listeners for all, filter at runtime
// Currently the _eventNames is not configurable in the config so we can monitor only the filtered events
const ALL_TRACKABLE_USER_EVENTS: EventName[] = [
  DOM_EVENT.CLICK,
  // DOM_EVENT.MOUSE_DOWN,
  // DOM_EVENT.MOUSE_UP,
  // DOM_EVENT.KEY_DOWN,
  // DOM_EVENT.KEY_UP,
  // DOM_EVENT.FOCUS,
  // DOM_EVENT.BLUR,
  // DOM_EVENT.SUBMIT,
  // DOM_EVENT.TOUCH_START,
];

interface HistoryClick {
  timestamp: number;
  targetElement: string;
}

interface ClickEvent {
  span: Span;
  /** Internal kind marker: `click`, or `Navigation: <route>` when the click changed the route. */
  spanName: string;
  startTime: number;
  targetElement: string;
  targetElementRef: HTMLElement; // Keep reference to actual element for passive control check
  frustrationTypes: FrustrationType[];
  counter: EventMonitor;
  finalizationTimeout?: NodeJS.Timeout;
  idleTimeout?: NodeJS.Timeout;
  lastActivityTime: number;
  pendingRequests: number;
  requestCount: number;
  finalized: boolean;
}

function defaultShouldPreventSpanCreation() {
  return false;
}

interface LogzioUserInteractionInstrumentationConfig extends UserInteractionInstrumentationConfig {
  frustrationThresholds: RUMConfig['frustrationThresholds'];
  trackNavigation?: boolean;
}

export class LogzioUserInteractionInstrumentation extends InstrumentationBase<LogzioUserInteractionInstrumentationConfig> {
  private static readonly NAME = 'user-interactions';
  private static readonly VERSION = '1.0.0';
  /* The enabled instrumentation, so span processors and the session manager can reach open clicks. */
  private static active: LogzioUserInteractionInstrumentation | null = null;

  private _eventNames: Set<EventName> = new Set(DEFAULT_INSTRUMENTED_EVENTS);
  private _shouldPreventSpanCreation: ShouldPreventSpanCreation;

  private readonly RAGE_CLICK_THRESHOLD_COUNT: number;
  private readonly RAGE_CLICK_THRESHOLD_INTERVAL_MS: number;

  private eventListeners: EventListener[] = [];
  private clickHistory: TimeBoundQueue<HistoryClick> | null = null;
  private navigationUnsubscribe: (() => void) | null = null;
  private trackNavigation?: boolean;
  private navEvent: NavigationEventData | null = null;
  private pendingClick: ClickEvent | null = null;
  private openClicks: Map<string, ClickEvent> = new Map();

  constructor(config: LogzioUserInteractionInstrumentationConfig) {
    super(
      LogzioUserInteractionInstrumentation.NAME,
      LogzioUserInteractionInstrumentation.VERSION,
      config,
    );

    this._eventNames = new Set(config?.eventNames ?? DEFAULT_INSTRUMENTED_EVENTS);
    this._shouldPreventSpanCreation =
      typeof config?.shouldPreventSpanCreation === 'function'
        ? config.shouldPreventSpanCreation
        : defaultShouldPreventSpanCreation;

    this.RAGE_CLICK_THRESHOLD_COUNT = config.frustrationThresholds!.rageClickCount;
    this.RAGE_CLICK_THRESHOLD_INTERVAL_MS = config.frustrationThresholds!.rageClickIntervalMs;

    this.trackNavigation = config.trackNavigation;
    this.clickHistory = new TimeBoundQueue<HistoryClick>(this.RAGE_CLICK_THRESHOLD_INTERVAL_MS);
  }

  public init(): void {
    // This method is called during instrumentation registration
    // The actual setup happens in enable()
  }

  public enable(): void {
    LogzioUserInteractionInstrumentation.active = this;
    this.setupEventListeners();

    const navigationTracker = NavigationTracker.getInstance();
    this.navigationUnsubscribe = navigationTracker.subscribe(
      NavigationEventType.STARTED,
      this.onNavigation.bind(this),
    );
  }

  public disable(): void {
    if (LogzioUserInteractionInstrumentation.active === this) {
      LogzioUserInteractionInstrumentation.finalizeOpenClicks(); // also clears their timers
      LogzioUserInteractionInstrumentation.active = null;
    }
    this.removeEventsListeners();
    this.unsubscribeFromNavigation();
    MutationObserverTracker.shutdown();
  }

  /**
   * Sets up the event listeners.
   * OTEL pattern: Setup listeners for ALL trackable events to avoid constructor timing issues.
   * Configuration filtering happens at event handling time.
   */
  private setupEventListeners(): void {
    // Ensure eventListeners is initialized (defensive programming for constructor timing)
    if (!this.eventListeners) {
      this.eventListeners = [];
    }

    ALL_TRACKABLE_USER_EVENTS.forEach((eventName) => {
      const eventListener = new EventListener<Event>();
      eventListener.set(window, eventName as DOM_EVENT, this.onClick.bind(this), { capture: true });
      this.eventListeners.push(eventListener);
    });
  }

  /**
   * Removes the event listeners.
   */
  private removeEventsListeners(): void {
    this.eventListeners.forEach((eventListener) => {
      eventListener.remove();
    });
    this.eventListeners = [];
  }

  /**
   * Unsubscribes from the navigation tracker.
   */
  private unsubscribeFromNavigation(): void {
    if (this.navigationUnsubscribe) {
      this.navigationUnsubscribe();
      this.navigationUnsubscribe = null;
    }
  }

  /**
   * Starts a new span if the provided event should create one.
   * @param element the interacted element
   * @param eventName the name of the event that triggered the span
   * @param startTime epoch ms of the click, same clock as the end time set in finalizeClick
   * @returns the generated span or undefined if no span started.
   */
  private createSpan(
    element: EventTarget | null | undefined,
    eventName: EventName,
    startTime: number,
  ): Span | undefined {
    if (!(element instanceof HTMLElement)) {
      return undefined;
    }
    if (!element.getAttribute) {
      return undefined;
    }
    if (element.hasAttribute('disabled')) {
      return undefined;
    }
    if (!this._eventNames.has(eventName)) {
      return undefined;
    }

    // Find the actionable element - either the target itself or closest actionable ancestor
    const actionableElement = findActionableAncestor(element);
    if (!actionableElement) {
      return undefined;
    }

    let url = window.location.href;
    if (this.navEvent) {
      url = this.navEvent.oldUrl;
      this.navEvent = null;
    }

    try {
      const xpath = getElementXPath(actionableElement, true);
      const actionName = getActionName(actionableElement);
      // Masked elements send no text at all, aria-label included.
      const ariaLabel = actionName?.source === 'mask' ? null : actionableElement.ariaLabel;
      // Route-change clicks are named by what the user clicked too; the route goes in target_route.
      const displayName = actionName ? `click on "${actionName.name}"` : SpanName.CLICK;

      const attributes: Record<string, any> = {
        [otelAttributeNames.EVENT_TYPE]: eventName,
        [otelAttributeNames.TARGET_ELEMENT]: actionableElement.tagName,
        [otelAttributeNames.TARGET_XPATH]: xpath,
        [otelAttributeNames.HTTP_URL]: url,
      };
      if (ariaLabel) {
        attributes[ATTR_TARGET_ARIA_LABEL] = ariaLabel;
      }
      if (actionName) {
        attributes[ATTR_TARGET_TEXT] = actionName.name;
        attributes[ATTR_TARGET_NAME_SOURCE] = actionName.source;
      }

      // A click starts its own trace; its requests get their own traces, linked by action_id.
      const span = this.tracer.startSpan(
        displayName,
        { attributes, startTime },
        trace.deleteSpan(context.active()),
      );
      span.setAttribute(ATTR_ACTION_ID, span.spanContext().spanId);

      // Ensure _shouldPreventSpanCreation is initialized (defensive programming for constructor timing)
      if (!this._shouldPreventSpanCreation) {
        this._shouldPreventSpanCreation = defaultShouldPreventSpanCreation;
      }

      if (this._shouldPreventSpanCreation(eventName, actionableElement, span) === true) {
        return undefined;
      }

      return span;
    } catch (e) {
      rumLogger.error('failed to start create new user interaction span', e);
    }
    return undefined;
  }

  /**
   * Handles the click event.
   * @param event the click event.
   */
  private onClick(event: Event): void {
    if (!this._eventNames.has(event.type as EventName)) {
      return;
    }

    const now = Date.now();
    const target = event?.target;

    // Clear any existing pending click that's too old
    if (this.pendingClick && now - this.pendingClick.startTime > NAVIGATION_CLICK_THRESHOLD_MS) {
      this.pendingClick = null;
    }

    let route: string | undefined;
    if (this.navEvent) {
      route = this.formatUrlForNavigation(this.navEvent.newUrl);
      // Clear the nav event after using it
      this.navEvent = null;
    }
    const spanName: string = route ? `${SpanName.NAVIGATION}: ${route}` : SpanName.CLICK;

    const span = this.createSpan(target, SpanName.CLICK, now);
    if (!span) {
      return;
    }

    if (route) span.setAttribute(ATTR_TARGET_ROUTE, route);

    const click = this.createNewClickEvent(span, spanName, target as HTMLElement, now);
    this.addClickToHistory(click);
    this.isRageClick(click);

    // If this click did not already follow a route change, it may cause one: track it as pending
    if (spanName === SpanName.CLICK && this.trackNavigation) {
      this.pendingClick = click;
    }

    // Start idle window logic for finalization
    this.scheduleClickFinalization(click);
  }

  /**
   * Creates a new click event structure.
   * @param span the span representing the click event.
   * @param spanName internal kind marker (`click` or `Navigation: <route>`), not the span name.
   * @param target the target element of the click event.
   * @param startTime the start time of the click event.
   * @returns new click event.
   */
  private createNewClickEvent(
    span: Span,
    spanName: string,
    target: HTMLElement,
    startTime: number,
  ): ClickEvent {
    const click: ClickEvent = {
      span,
      spanName: spanName,
      startTime: startTime,
      targetElement: target.tagName,
      targetElementRef: target, // Store reference to actual element
      frustrationTypes: [],
      counter: new EventMonitor(CLICK_ACTIVITY_EVENTS),
      lastActivityTime: startTime,
      pendingRequests: 0,
      requestCount: 0,
      finalized: false,
    };

    // While the click is open, requests that start are stamped with its action_id.
    this.openClicks.set(span.spanContext().spanId, click);

    // Set up activity callback for idle window logic
    click.counter.setActivityCallback(() => {
      this.onClickActivity(click);
    });

    return click;
  }

  /**
   * Adds a click to the click history.
   * @param click the click event to add to the history.
   */
  private addClickToHistory(click: ClickEvent): void {
    const clickEntry: HistoryClick = {
      timestamp: click.startTime,
      targetElement: click.targetElement,
    };
    this.clickHistory?.push(clickEntry);
  }

  /**
   * Indicates to the active span that it caused a navigation.
   * @param event the navigation event details.
   */
  private onNavigation(event: NavigationEventData): void {
    if (!this.trackNavigation) {
      return;
    }

    const now = Date.now();

    // Check if we have a recent pending click that likely triggered this navigation
    if (this.pendingClick && now - this.pendingClick.startTime <= NAVIGATION_CLICK_THRESHOLD_MS) {
      // Mark the pending click as the one that changed the route (its name stays readable)
      const formattedUrl = this.formatUrlForNavigation(event.newUrl);
      this.pendingClick.span.setAttribute(ATTR_TARGET_ROUTE, formattedUrl);
      this.pendingClick.spanName = `${SpanName.NAVIGATION}: ${formattedUrl}`;

      // Update the URL attribute to use the old URL (where the click happened)
      this.pendingClick.span.setAttribute('http.url', event.oldUrl);

      // Clear the pending click since we've processed it
      this.pendingClick = null;
    } else {
      // No recent pending click, store the nav event for the next click
      this.navEvent = event;
    }
  }

  /**
   * Marks the given click as a rage click if the counters indicate a rage click.
   * @param click the click event to check.
   */
  private isRageClick(click: ClickEvent): void {
    const recentClicks = this.clickHistory
      ?.values()
      .filter(
        (c) =>
          click.startTime - c.timestamp <= this.RAGE_CLICK_THRESHOLD_INTERVAL_MS &&
          c.targetElement === click.targetElement,
      );

    if (recentClicks && recentClicks.length >= this.RAGE_CLICK_THRESHOLD_COUNT) {
      click.frustrationTypes.push(FrustrationType.RAGE_CLICK);
      click.span.setAttribute(ATTR_FRUSTRATION_RAGE_CLICKS_COUNT, recentClicks.length);
    }
  }

  /**
   * Marks the given click as an error click if the counters indicate an error.
   * @param click the click event to check.
   * @param counters the counters of the click event.
   */
  private isErrorClick(click: ClickEvent, counters: EventsCounter): void {
    if (counters.errors > 0) {
      click.frustrationTypes.push(FrustrationType.ERROR_CLICK);
    }
  }

  /**
   * Schedules click finalization using idle window logic.
   * @param click the click event to schedule finalization for.
   */
  private scheduleClickFinalization(click: ClickEvent): void {
    // Set maximum finalization delay. If API calls are still running, wait for them, up to a cap.
    click.finalizationTimeout = setTimeout(() => {
      if (click.pendingRequests > 0) {
        click.finalizationTimeout = setTimeout(() => {
          click.span.setAttribute(ATTR_ACTION_PENDING_REQUESTS_TIMED_OUT, true);
          this.finalizeClick(click);
        }, ACTION_MAX_PENDING_REQUESTS_MS - DEAD_CLICK_FINALIZATION_DELAY_MS);
        return;
      }
      this.finalizeClick(click);
    }, DEAD_CLICK_FINALIZATION_DELAY_MS);

    // Start idle window - finalize if no activity for DEAD_CLICK_IDLE_WINDOW_MS
    this.scheduleIdleFinalization(click);
  }

  /**
   * Schedules idle finalization - finalizes click if no activity occurs within idle window.
   * @param click the click event to schedule idle finalization for.
   */
  private scheduleIdleFinalization(click: ClickEvent): void {
    // Clear existing idle timeout
    if (click.idleTimeout) {
      clearTimeout(click.idleTimeout);
    }

    // Schedule finalization after idle period; an API call still running keeps the click open.
    click.idleTimeout = setTimeout(() => {
      if (click.pendingRequests === 0) this.finalizeClick(click);
    }, DEAD_CLICK_IDLE_WINDOW_MS);
  }

  /**
   * Called when activity is detected for a click - extends the idle window.
   * @param click the click event that had activity.
   */
  private onClickActivity(click: ClickEvent): void {
    if (click.finalized) return;
    click.lastActivityTime = Date.now();
    // Extend the idle window since we detected activity
    this.scheduleIdleFinalization(click);
  }

  /**
   * Marks the given click as a dead click if the counters indicate a dead click.
   * @param click the click event to check.
   * @param counters the counters of the click event.
   */
  private isDeadClick(click: ClickEvent, counters: EventsCounter): void {
    // Early guard: passive interactive controls should never be considered dead
    // These elements provide immediate feedback (focus, selection) even without DOM mutations
    if (this.isPassiveInteractiveControl(click.targetElementRef)) {
      return;
    }

    // A click is dead if it produces no activity:
    // - No DOM mutations (most important for React state changes)
    // - No network requests (fetch/xhr)
    // - No form submissions
    // - No input changes
    // - No focus/blur events (for interactive elements)
    if (!hasActivity(click, counters)) {
      rumLogger.debug('Click recognized as dead - no activities detected');
      click.frustrationTypes.push(FrustrationType.DEAD_CLICK);
    }
  }

  /**
   * Finalizes the click event. which includes:
   * 1. checking and setting frustration signs
   * 2. ending the span
   * @param click the click event to finalize.
   */
  private finalizeClick(click: ClickEvent, pageHidden = false): void {
    if (click.finalized) return;
    click.finalized = true;
    this.openClicks.delete(click.span.spanContext().spanId);

    // Clear both timeouts if they exist
    if (click.finalizationTimeout) {
      clearTimeout(click.finalizationTimeout);
      click.finalizationTimeout = undefined;
    }
    if (click.idleTimeout) {
      clearTimeout(click.idleTimeout);
      click.idleTimeout = undefined;
    }

    // Clear pending click reference if this is the pending click
    if (this.pendingClick === click) {
      this.pendingClick = null;
    }

    const counters = click.counter.stop();
    this.isErrorClick(click, counters);
    // A click cut short by the page hiding/unloading (e.g. a link to another page) is not dead.
    if (click.spanName === SpanName.CLICK && !pageHidden) {
      this.isDeadClick(click, counters);
    }

    if (click.frustrationTypes.length > 0) {
      click.span.setAttribute(ATTR_FRUSTRATION_TYPE, click.frustrationTypes);
    }

    // Duration = click to last activity (last request end / DOM change); the idle wait after it
    // is not counted. No activity: duration 0 and has_activity=false, so Apdex can skip it.
    // A click cut at the 10 s cap still has requests running: it ends now.
    click.span.setAttribute(ATTR_CLICK_HAS_ACTIVITY, hasActivity(click, counters));
    click.span.end(click.pendingRequests > 0 ? Date.now() : click.lastActivityTime);
  }

  /**
   * The action a request or log starting now belongs to: the latest click still open, if any.
   */
  public static currentAction(): { id: string; name: string } | undefined {
    let click: ClickEvent | undefined;
    // Maps keep insertion order, so the last entry is the latest click (usually 0-2 entries).
    LogzioUserInteractionInstrumentation.active?.openClicks.forEach((open) => (click = open));
    return click
      ? { id: click.span.spanContext().spanId, name: (click.span as any).name ?? 'click' }
      : undefined;
  }

  /**
   * A request of this action started: it counts as activity (not a dead click), and the click
   * stays open until the request ends (up to the cap).
   */
  public static onRequestStart(actionId: string): void {
    const click = LogzioUserInteractionInstrumentation.findOpenClick(actionId);
    if (!click) return;
    click.pendingRequests++;
    click.requestCount++;
    LogzioUserInteractionInstrumentation.active!.onClickActivity(click);
  }

  /**
   * A request of this action ended: the click finalizes once its last request is done and its
   * idle window has passed.
   */
  public static onRequestEnd(actionId: string): void {
    const click = LogzioUserInteractionInstrumentation.findOpenClick(actionId);
    if (!click) return;
    click.pendingRequests = Math.max(0, click.pendingRequests - 1);
    LogzioUserInteractionInstrumentation.active!.onClickActivity(click);
  }

  private static findOpenClick(actionId: string): ClickEvent | undefined {
    return LogzioUserInteractionInstrumentation.active?.openClicks.get(actionId);
  }

  /**
   * Ends every open click now. Called when the page is hidden or unloaded, so the spans
   * are exported with the final flush instead of being lost.
   */
  public static finalizeOpenClicks(): void {
    const instance = LogzioUserInteractionInstrumentation.active;
    if (!instance) return;
    Array.from(instance.openClicks.values()).forEach((click) => {
      try {
        instance.finalizeClick(click, true);
      } catch (error) {
        rumLogger.debug('Failed to finalize open click:', error);
      }
    });
  }

  /**
   * Determines if an element is a passive interactive control that should never be considered dead.
   * These are elements where clicking provides immediate feedback (focus, selection) even without DOM mutations.
   * @param element the HTML element to check
   * @returns true if the element is a passive interactive control
   */
  private isPassiveInteractiveControl(element: HTMLElement): boolean {
    return isPassiveInteractiveControl(element);
  }

  /**
   * Formats a full URL to match OTEL's navigation URL format.
   * @param fullUrl the full URL to format
   * @returns formatted URL in OTEL format: pathname + hash + search
   */
  private formatUrlForNavigation(fullUrl: string): string {
    try {
      const url = new URL(fullUrl);
      return `${url.pathname}${url.hash}${url.search}`;
    } catch (_error) {
      // Fallback to original URL if parsing fails
      return fullUrl;
    }
  }
}

/** A DOM change, input/focus/form event, or request since the click. */
function hasActivity(click: ClickEvent, counters: EventsCounter): boolean {
  return (counters.activities || 0) > 0 || click.requestCount > 0;
}
