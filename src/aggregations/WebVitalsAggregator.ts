import {
  CLSAttribution,
  FCPAttribution,
  LCPAttribution,
  TTFBAttribution,
  INPAttribution,
  MetricWithAttribution,
  onFCP,
  onLCP,
  onTTFB,
  onCLS,
  onINP,
} from 'web-vitals/attribution';
import { context, trace, Tracer } from '@opentelemetry/api';
import { AttributeNames as otelAttributeNames } from '@opentelemetry/instrumentation-user-interaction';
import { LOGZIO_RUM_PROVIDER_NAME, rumLogger } from '../shared';
import {
  ATTR_SESSION_ID,
  ATTR_VIEW_ID,
  ATTR_REQUEST_PATH,
  ATTR_WEB_VITAL_NAME,
  ATTR_WEB_VITAL_VALUE,
  ATTR_WEB_VITAL_DELTA,
  ATTR_WEB_VITAL_RATING,
  ATTR_WEB_VITAL_ID,
  ATTR_WEB_VITAL_NAVIGATION_TYPE,
} from '../instrumentation';

/**
 * web-vitals has no way to unregister, so its callbacks are registered once per page and feed
 * whichever view's aggregator is current, instead of piling up one set per view.
 */
const MEASURED_AT_VALUE = new Set(['FCP', 'LCP', 'TTFB']);
let observersRegistered = false;
/**
 * The aggregator of the hard page load. web-vitals measures every vital once per hard load (INP
 * and CLS over the page's whole life), so all vitals are filed under that view and path, even
 * when they are reported after a soft navigation.
 */
let pageLoad: WebVitalsAggregator | null = null;

function registerObserversOnce(owner: WebVitalsAggregator): void {
  if (observersRegistered) return;
  observersRegistered = true;
  pageLoad = owner;
  const collect = (metric: MetricWithAttribution) => WebVitalsAggregator.current?.collect(metric);
  onFCP(collect);
  onLCP(collect);
  onTTFB(collect);
  onCLS(collect);
  onINP(collect);
}

/**
 * Collects Core Web Vitals and emits one zero-duration span per vital.
 * Attribute names follow the OTel `browser.web_vital` event semantic conventions, so a later
 * move to upstream's log events maps 1:1. Attribution is limited to what RUM screens use:
 * LCP and INP sub-parts, the CLS culprit, and the TTFB breakdown.
 */
export class WebVitalsAggregator {
  /** The aggregator of the current view; the only one web-vitals callbacks feed. */
  static current: WebVitalsAggregator | null = null;
  private collectedMetrics: Record<string, MetricWithAttribution> = {};
  private tracer: Tracer = trace.getTracer(LOGZIO_RUM_PROVIDER_NAME);
  private readonly path: string = window.location.pathname;

  constructor(
    private readonly sessionId: string,
    private readonly viewId: string,
  ) {}

  /**
   * Starts the web vitals aggregator.
   */
  public start(): void {
    this.collectedMetrics = {};
    WebVitalsAggregator.current = this;
    registerObserversOnce(this);
  }

  /** Keeps the latest report of each vital until the next flush. */
  public collect(metric: MetricWithAttribution): void {
    this.collectedMetrics[metric.name] = metric;
  }

  /**
   * Emits the collected vitals as spans and clears them. Called when the view ends and when
   * the page is hidden (the last reliable moment on mobile). A vital reported again after the
   * page comes back is emitted again with the same `browser.web_vital.id`; consumers keep the
   * latest value per id.
   */
  public flushWebVitals(): void {
    const metrics = Object.values(this.collectedMetrics);
    this.collectedMetrics = {};
    if (metrics.length === 0) return;

    rumLogger.debug(`emitting ${metrics.length} web vitals`);
    metrics.forEach((metric) => {
      try {
        this.emitWebVitalSpan(metric);
      } catch (error) {
        rumLogger.debug(`Failed to emit web vital ${metric.name}:`, error);
      }
    });
  }

  /**
   * Stops the aggregator and drops anything collected but not yet emitted.
   */
  public stop(): void {
    this.collectedMetrics = {};
    if (WebVitalsAggregator.current === this) WebVitalsAggregator.current = null;
  }

  /**
   * Returns the collected metrics.
   */
  public getCollectedMetrics(): Record<string, MetricWithAttribution> {
    return { ...this.collectedMetrics };
  }

  private emitWebVitalSpan(metric: MetricWithAttribution): void {
    const page = pageLoad ?? this;
    const attributes: Record<string, string | number | boolean> = {
      [otelAttributeNames.EVENT_TYPE]: 'web_vital',
      [ATTR_WEB_VITAL_NAME]: metric.name.toLowerCase(),
      [ATTR_WEB_VITAL_VALUE]: metric.value,
      [ATTR_WEB_VITAL_DELTA]: metric.delta,
      [ATTR_WEB_VITAL_ID]: metric.id,
      [ATTR_WEB_VITAL_RATING]: metric.rating,
      [ATTR_WEB_VITAL_NAVIGATION_TYPE]: metric.navigationType || 'unknown',
      [ATTR_SESSION_ID]: page.sessionId,
      [ATTR_VIEW_ID]: page.viewId,
      [ATTR_REQUEST_PATH]: page.path,
      ...WebVitalsAggregator.getAttributionAttributes(metric),
    };

    // A vital is a fact about the page, never a child of whatever click happens to be open.
    // FCP, LCP and TTFB values are times since navigation start: the span starts when measured.
    // ponytail: INP and CLS start at flush time; use their attribution times if a screen needs it.
    const measuredAt = MEASURED_AT_VALUE.has(metric.name)
      ? performance.timeOrigin + metric.value
      : undefined;
    const span = this.tracer.startSpan(
      metric.name,
      { attributes, startTime: measuredAt },
      trace.deleteSpan(context.active()),
    );
    span.end();
  }

  /**
   * The attribution fields RUM screens use (PRD: vitals sub-parts, slowest element).
   */
  private static getAttributionAttributes(
    metric: MetricWithAttribution,
  ): Record<string, string | number> {
    const result: Record<string, string | number> = {};
    if (!metric.attribution) return result;
    const prefix = `browser.web_vital.${metric.name.toLowerCase()}`;

    switch (metric.name) {
      case 'LCP': {
        const a = metric.attribution as LCPAttribution;
        put(result, `${prefix}.target`, a.target);
        put(result, `${prefix}.url`, a.url);
        put(result, `${prefix}.time_to_first_byte`, a.timeToFirstByte);
        put(result, `${prefix}.resource_load_delay`, a.resourceLoadDelay);
        put(result, `${prefix}.resource_load_duration`, a.resourceLoadDuration);
        put(result, `${prefix}.element_render_delay`, a.elementRenderDelay);
        break;
      }
      case 'INP': {
        const a = metric.attribution as INPAttribution;
        put(result, `${prefix}.target`, a.interactionTarget);
        put(result, `${prefix}.interaction_type`, a.interactionType);
        put(result, `${prefix}.input_delay`, a.inputDelay);
        put(result, `${prefix}.processing_duration`, a.processingDuration);
        put(result, `${prefix}.presentation_delay`, a.presentationDelay);
        break;
      }
      case 'CLS': {
        const a = metric.attribution as CLSAttribution;
        put(result, `${prefix}.target`, a.largestShiftTarget);
        put(result, `${prefix}.largest_shift_value`, a.largestShiftValue);
        break;
      }
      case 'FCP': {
        const a = metric.attribution as FCPAttribution;
        put(result, `${prefix}.time_to_first_byte`, a.timeToFirstByte);
        put(result, `${prefix}.first_byte_to_fcp`, a.firstByteToFCP);
        break;
      }
      case 'TTFB': {
        const a = metric.attribution as TTFBAttribution;
        put(result, `${prefix}.waiting_duration`, a.waitingDuration);
        put(result, `${prefix}.cache_duration`, a.cacheDuration);
        put(result, `${prefix}.dns_duration`, a.dnsDuration);
        put(result, `${prefix}.connection_duration`, a.connectionDuration);
        put(result, `${prefix}.request_duration`, a.requestDuration);
        break;
      }
    }
    return result;
  }
}

/** Sets a value if present, keeping numbers as numbers so RUM screens can compute p75 on them. */
function put(target: Record<string, string | number>, key: string, value: unknown): void {
  if (typeof value === 'number' && Number.isFinite(value)) target[key] = value;
  else if (typeof value === 'string' && value) target[key] = value;
}
