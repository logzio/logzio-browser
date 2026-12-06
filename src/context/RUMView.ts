import { Logger, logs } from '@opentelemetry/api-logs';
import { AttributeNames as otelAttributeNames } from '@opentelemetry/instrumentation-user-interaction';
import { ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { context, trace } from '@opentelemetry/api';
import {
  ATTR_SESSION_ID,
  ATTR_VIEW_ID,
  ATTR_REQUEST_PATH,
  ATTR_NAVIGATION_TYPE,
  ATTR_PREVIOUS_ROUTE,
  ATTR_PREVIOUS_VIEW_ID,
  SpanName,
} from '../instrumentation/semconv';
import type { NavigationType } from '../instrumentation/trackers';
import { WebVitalsAggregator } from '../aggregations/WebVitalsAggregator';
import type { RUMConfig } from '../config';
import { generateId } from '../utils';
import { LOGZIO_RUM_PROVIDER_NAME, rumLogger } from '../shared';
import { rumContextManager } from './LogzioContextManager';

/**
 * This class represents a view for the RUM.
 * It manages view lifecycle through context updates and log events.
 */
export class RUMView {
  private static readonly VIEW_END_EVENT_NAME = 'view_end';
  private static readonly VIEW_START_EVENT_NAME = 'view_start';

  private viewId: string;
  private url: string;
  private startTime: number | null = null;
  private aggregator: WebVitalsAggregator | null = null;
  private logsProvider: Logger = logs.getLogger(LOGZIO_RUM_PROVIDER_NAME);
  private isActive: boolean = false;

  constructor(
    private readonly sessionId: string,
    private readonly config: RUMConfig,
  ) {
    this.viewId = generateId();
    this.url = window.location.href;
  }

  /**
   * Starts a view.
   */
  public start(): void {
    this.isActive = true;
    rumLogger.debug(`Starting view ${this.viewId}.`);
    this.startTime = Date.now();
    rumContextManager.setViewContext(this.sessionId, this.viewId);
    this.generateStartEvent();
    this.startMetricAggregation();
  }

  /**
   * Ends a view.
   */
  public end(): void {
    if (this.isActive) {
      rumLogger.debug(`Ending view ${this.viewId}.`);
      this.aggregator?.flushWebVitals();
      this.generateEndEvent();
      this.isActive = false;
    }
  }

  /**
   * Emits the web vitals collected so far. Called when the page is hidden, since the view
   * may never get a clean end (mobile browsers often skip unload events).
   * Also runs after end(): on a page unload, pagehide (which ends the view) fires before
   * visibilitychange, and web-vitals reports INP/CLS only on that visibilitychange.
   */
  public flushWebVitals(): void {
    this.aggregator?.flushWebVitals();
  }

  /**
   * Generates a start event to indicate the view has started.
   */
  private generateStartEvent(): void {
    if (this.config.enable?.viewEvents) {
      this.logsProvider.emit({
        severityText: 'INFO',
        attributes: {
          ...this.getAttributes(RUMView.VIEW_START_EVENT_NAME),
        },
      });
    }
  }

  /**
   * Starts the web vitals aggregation.
   */
  private startMetricAggregation(): void {
    if (this.config.enable?.webVitals) {
      this.aggregator = new WebVitalsAggregator(this.sessionId, this.viewId);
      this.aggregator.start();
    }
  }

  /**
   * Generates an end event to indicate the view has ended.
   */
  private generateEndEvent(): void {
    if (this.config.enable?.viewEvents) {
      this.logsProvider.emit({
        severityText: 'INFO',
        attributes: {
          ...this.getAttributes(RUMView.VIEW_END_EVENT_NAME),
          duration: this.getDuration(),
        },
      });
    }
  }

  /**
   * Returns the attributes to add to the view event.
   * @param eventType - The type of event.
   * @returns The attributes to add to the view event.
   */
  private getAttributes(eventType: string): Record<string, any> {
    const urlObj = new URL(this.url);
    return {
      [ATTR_URL_PATH]: this.url,
      [ATTR_REQUEST_PATH]: urlObj.pathname,
      startTime: this.startTime,
      [ATTR_SESSION_ID]: this.sessionId,
      [ATTR_VIEW_ID]: this.viewId,
      [otelAttributeNames.EVENT_TYPE]: eventType,
    };
  }

  /**
   * Emits a zero-length `routeChange` span marking the start of this view after an in-app
   * navigation, so page views = documentLoad + routeChange. Not an action: no click, no Apdex.
   */
  public emitRouteChange(previous: RUMView | null, type: NavigationType = 'push'): void {
    const attributes: Record<string, string> = {
      [ATTR_SESSION_ID]: this.sessionId,
      [ATTR_VIEW_ID]: this.viewId,
      [ATTR_REQUEST_PATH]: this.getPath(),
      'http.url': this.url,
      [ATTR_NAVIGATION_TYPE]: type,
    };
    if (previous) {
      attributes[ATTR_PREVIOUS_ROUTE] = previous.getPath();
      attributes[ATTR_PREVIOUS_VIEW_ID] = previous.getViewId();
    }
    const at = Date.now();
    trace
      .getTracer(LOGZIO_RUM_PROVIDER_NAME)
      .startSpan(
        SpanName.ROUTE_CHANGE,
        { attributes, startTime: at },
        trace.deleteSpan(context.active()),
      )
      .end(at);
  }

  /** The path of the page this view is on. */
  public getPath(): string {
    return new URL(this.url).pathname;
  }

  /**
   * Returns the view id.
   * @returns The view id.
   */
  public getViewId(): string {
    return this.viewId;
  }

  /**
   * Returns the url of the view.
   * @returns The url of the view.
   */
  public getUrl(): string {
    return this.url;
  }

  /**
   * Returns the start time of the view.
   * @returns The start time in milliseconds since epoch, or null if not started.
   */
  public getStartTime(): number | null {
    return this.startTime;
  }

  /**
   * Returns the duration of the view.
   * @returns The duration of the view in milliseconds.
   */
  public getDuration(): number {
    // prettier-ignore
    return this.startTime
            ? Date.now() - this.startTime
            : 0;
  }
}
