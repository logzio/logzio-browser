import {
  CLSThresholds,
  FCPAttribution,
  INPThresholds,
  LCPAttribution,
  TTFBAttribution,
  MetricWithAttribution,
  onFCP,
  onLCP,
  onTTFB,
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
 * The aggregator of the hard page load. web-vitals measures FCP, LCP and TTFB once per hard load,
 * so they are filed under that view and path, even when reported after a soft navigation.
 */
let pageLoad: WebVitalsAggregator | null = null;
/** The current view and the one before it (an interaction can be reported after the view ended). */
const recentViews: WebVitalsAggregator[] = [];
/** Layout Instability API present (Chromium only); otherwise no CLS, as with web-vitals. */
let clsSupported = false;
const observers: Array<{ po: PerformanceObserver; handle: (entries: PerformanceEntry[]) => void }> =
  [];

function registerObserversOnce(owner: WebVitalsAggregator): void {
  if (observersRegistered) return;
  observersRegistered = true;
  pageLoad = owner;
  const collect = (metric: MetricWithAttribution) => WebVitalsAggregator.current?.collect(metric);
  onFCP(collect);
  onLCP(collect);
  onTTFB(collect);
  // INP and CLS are measured per view, as Datadog RUM does: web-vitals only measures them over the
  // whole page life. ponytail: durationThreshold 16 (the minimum) so fast views still get an INP;
  // interactions under 16 ms are not seen.
  const onInteraction = (entries: PerformanceEntry[]) =>
    entries.forEach((e) => viewAt(e.startTime)?.addInteraction(e as PerformanceEventTiming));
  const onShift = (entries: PerformanceEntry[]) =>
    entries.forEach((e) => viewAt(e.startTime)?.addLayoutShift(e as LayoutShift));
  observe('event', onInteraction, { durationThreshold: 16 });
  observe('first-input', onInteraction);
  clsSupported = observe('layout-shift', onShift);
}

function observe(
  type: string,
  handle: (entries: PerformanceEntry[]) => void,
  options: Record<string, unknown> = {},
): boolean {
  try {
    const po = new PerformanceObserver((list) => handle(list.getEntries()));
    po.observe({ type, buffered: true, ...options } as PerformanceObserverInit);
    observers.push({ po, handle });
    return true;
  } catch {
    // Entry type not supported by this browser (e.g. Safari and Firefox have no layout-shift).
    return false;
  }
}

/** Entries are delivered after the next paint; take the queued ones before emitting. */
function takePendingEntries(): void {
  observers.forEach(({ po, handle }) => handle(po.takeRecords()));
}

/** The view that was showing at a performance timestamp. */
function viewAt(time: number): WebVitalsAggregator | undefined {
  for (let i = recentViews.length - 1; i >= 0; i--) {
    if (recentViews[i].startedAt <= time) return recentViews[i];
  }
  return undefined;
}

interface LayoutShift extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
  sources?: Array<{ node?: Node | null }>;
}

interface Interaction {
  id: number;
  duration: number;
  target: string;
  type: string;
  inputDelay: number;
  processingDuration: number;
  presentationDelay: number;
}

/** Same selector as web-vitals attribution (lib/getSelector.ts, Apache-2.0). */
function getSelector(node: Node | null | undefined): string {
  let sel = '';
  try {
    while (node && node.nodeType !== 9) {
      const el = node as Element;
      const part = el.id
        ? '#' + el.id
        : [el.nodeName.toLowerCase(), ...Array.from(el.classList || []).sort()].join('.');
      if (sel.length + part.length > 99) return sel || part;
      sel = sel ? part + '>' + sel : part;
      if (el.id) break;
      node = el.parentNode;
    }
  } catch {
    // Detached or unusual node.
  }
  return sel;
}

function rate(value: number, [good, poor]: readonly number[]): string {
  return value <= good ? 'good' : value <= poor ? 'needs-improvement' : 'poor';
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
  /** performance.now() when the view started; the hard-load view starts at navigation start. */
  startedAt = 0;
  private interactionCount = 0;
  private lastInteractionId = 0;
  /** The 10 longest interactions of the view, longest first (enough for a p98 up to 500). */
  private longest: Interaction[] = [];
  private cls = 0;
  private clsLargestShift = 0;
  private clsTarget = '';
  private clsWindow = { start: -Infinity, end: -Infinity, value: 0, largest: 0, target: '' };
  private sent: { INP?: number; CLS?: number } = {};

  constructor(
    private readonly sessionId: string,
    private readonly viewId: string,
  ) {}

  /**
   * Starts the web vitals aggregator.
   */
  public start(): void {
    this.collectedMetrics = {};
    this.startedAt = pageLoad ? performance.now() : 0;
    WebVitalsAggregator.current = this;
    recentViews.push(this);
    if (recentViews.length > 2) recentViews.shift();
    registerObserversOnce(this);
  }

  /** One Event Timing entry; several entries (pointerdown, click...) share an interactionId. */
  public addInteraction(e: PerformanceEventTiming): void {
    if (!e.interactionId) return;
    // Interaction ids only increase, so a new id is a new interaction.
    if (e.interactionId > this.lastInteractionId) {
      this.lastInteractionId = e.interactionId;
      this.interactionCount++;
    }
    const existing = this.longest.find((i) => i.id === e.interactionId);
    if (existing && existing.duration >= e.duration) return;
    const last = this.longest[this.longest.length - 1];
    if (!existing && this.longest.length >= 10 && e.duration <= last.duration) return;
    const interaction: Interaction = {
      id: e.interactionId,
      duration: e.duration,
      target: getSelector(e.target),
      type: e.name.startsWith('key') ? 'keyboard' : 'pointer',
      inputDelay: e.processingStart - e.startTime,
      processingDuration: e.processingEnd - e.processingStart,
      presentationDelay: Math.max(e.startTime + e.duration - e.processingEnd, 0),
    };
    this.longest = [...this.longest.filter((i) => i !== existing), interaction]
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 10);
  }

  /** CLS = the largest session window (gap < 1 s, at most 5 s) of shifts not caused by input. */
  public addLayoutShift(e: LayoutShift): void {
    if (e.hadRecentInput) return;
    const w = this.clsWindow;
    if (e.startTime - w.end >= 1000 || e.startTime - w.start >= 5000) {
      this.clsWindow = { start: e.startTime, end: e.startTime, value: 0, largest: 0, target: '' };
    }
    const win = this.clsWindow;
    win.value += e.value;
    win.end = e.startTime;
    if (e.value > win.largest) {
      win.largest = e.value;
      const source = e.sources?.find((src) => src.node?.nodeType === 1) ?? e.sources?.[0];
      win.target = getSelector(source?.node);
    }
    if (win.value > this.cls) {
      this.cls = win.value;
      this.clsLargestShift = win.largest;
      this.clsTarget = win.target;
    }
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
    takePendingEntries();
    // The view before this one too: its last interaction may only be reported now.
    [...recentViews].forEach((view) => view.emitViewVitals());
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

  /**
   * INP and CLS of this view, emitted again only when they changed (same `browser.web_vital.id`;
   * consumers keep the latest per id). CLS is sent even when 0, as web-vitals does.
   */
  private emitViewVitals(): void {
    const navigationType =
      this === pageLoad
        ? (
            (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming)
              ?.type || 'navigate'
          ).replace(/_/g, '-')
        : 'soft-navigation';
    const prefix = 'browser.web_vital';
    const inp =
      this.longest[Math.min(this.longest.length - 1, Math.floor(this.interactionCount / 50))];
    if (inp && inp.duration !== this.sent.INP) {
      this.emit(
        'INP',
        inp.duration,
        inp.duration - (this.sent.INP ?? 0),
        navigationType,
        INPThresholds,
        {
          [`${prefix}.inp.target`]: inp.target,
          [`${prefix}.inp.interaction_type`]: inp.type,
          [`${prefix}.inp.input_delay`]: inp.inputDelay,
          [`${prefix}.inp.processing_duration`]: inp.processingDuration,
          [`${prefix}.inp.presentation_delay`]: inp.presentationDelay,
        },
      );
      this.sent.INP = inp.duration;
    }
    if (clsSupported && this.cls !== this.sent.CLS) {
      this.emit('CLS', this.cls, this.cls - (this.sent.CLS ?? 0), navigationType, CLSThresholds, {
        [`${prefix}.cls.target`]: this.clsTarget,
        [`${prefix}.cls.largest_shift_value`]: this.clsLargestShift,
      });
      this.sent.CLS = this.cls;
    }
  }

  private emit(
    name: 'INP' | 'CLS',
    value: number,
    delta: number,
    navigationType: string,
    thresholds: readonly number[],
    attribution: Record<string, unknown>,
  ): void {
    const attributes: Record<string, string | number> = {};
    Object.entries(attribution).forEach(([key, v]) => put(attributes, key, v));
    this.startSpan(name, {
      [ATTR_WEB_VITAL_NAME]: name.toLowerCase(),
      [ATTR_WEB_VITAL_VALUE]: value,
      [ATTR_WEB_VITAL_DELTA]: delta,
      [ATTR_WEB_VITAL_ID]: `${this.viewId}-${name.toLowerCase()}`,
      [ATTR_WEB_VITAL_RATING]: rate(value, thresholds),
      [ATTR_WEB_VITAL_NAVIGATION_TYPE]: navigationType,
      ...attributes,
    });
  }

  private emitWebVitalSpan(metric: MetricWithAttribution): void {
    const page = pageLoad ?? this;
    // FCP, LCP and TTFB values are times since navigation start: the span starts when measured.
    const measuredAt = MEASURED_AT_VALUE.has(metric.name)
      ? performance.timeOrigin + metric.value
      : undefined;
    page.startSpan(
      metric.name,
      {
        [ATTR_WEB_VITAL_NAME]: metric.name.toLowerCase(),
        [ATTR_WEB_VITAL_VALUE]: metric.value,
        [ATTR_WEB_VITAL_DELTA]: metric.delta,
        [ATTR_WEB_VITAL_ID]: metric.id,
        [ATTR_WEB_VITAL_RATING]: metric.rating,
        [ATTR_WEB_VITAL_NAVIGATION_TYPE]: metric.navigationType || 'unknown',
        ...WebVitalsAggregator.getAttributionAttributes(metric),
      },
      measuredAt,
    );
  }

  /** A vital is a fact about the page, never a child of whatever click happens to be open. */
  private startSpan(
    name: string,
    vitalAttributes: Record<string, string | number | boolean>,
    startTime?: number,
  ): void {
    const attributes = {
      [otelAttributeNames.EVENT_TYPE]: 'web_vital',
      [ATTR_SESSION_ID]: this.sessionId,
      [ATTR_VIEW_ID]: this.viewId,
      [ATTR_REQUEST_PATH]: this.path,
      ...vitalAttributes,
    };
    this.tracer
      .startSpan(name, { attributes, startTime }, trace.deleteSpan(context.active()))
      .end();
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
