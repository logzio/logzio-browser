/**
 * @jest-environment jsdom
 *
 * INP and CLS per view (Datadog model): each in-app page gets its own INP and CLS, filed under
 * that page's view; an interaction is counted on the view that was showing when it started.
 */
import { trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import {
  installFakePerformanceObserver,
  interaction,
  layoutShift,
} from '../__utils__/fakePerformanceObserver';

jest.mock('web-vitals/attribution', () => ({
  ...jest.requireActual('web-vitals/attribution'),
  onFCP: jest.fn(),
  onLCP: jest.fn(),
  onTTFB: jest.fn(),
}));

const po = installFakePerformanceObserver();

import { WebVitalsAggregator } from '@src/aggregations/WebVitalsAggregator';

describe('WebVitalsAggregator: INP and CLS per view', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const vitals = () =>
    exporter.getFinishedSpans().map((s) => ({ name: s.name, ...s.attributes }) as any);

  beforeAll(() => trace.setGlobalTracerProvider(provider));
  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
  });

  it('files INP and CLS under the view they were measured on, late entries included', () => {
    history.replaceState({}, '', '/products');
    const pageA = new WebVitalsAggregator('session-1', 'view-a');
    pageA.start();
    const button = document.createElement('button');
    button.className = 'buy';
    po.deliver('event', [interaction(1, 10, 120, button)]);
    po.deliver('layout-shift', [
      layoutShift(20, 0.05, button),
      layoutShift(520, 0.05), // same session window: 0.1
      layoutShift(3000, 0.08), // new window, smaller
    ]);

    // Soft navigation to /cart. The click that caused it is reported after the route change.
    history.pushState({}, '', '/cart');
    pageA.flushWebVitals();
    pageA.stop();
    const pageB = new WebVitalsAggregator('session-1', 'view-b');
    pageB.start();
    const t = pageB.startedAt;
    po.deliver('event', [
      interaction(2, t - 5, 250), // started on /products
      interaction(3, t + 5, 300),
    ]);
    pageB.flushWebVitals();

    const inp = vitals().filter((v) => v.name === 'INP');
    expect(inp.map((v) => [v['view.id'], v['request.path'], v['browser.web_vital.value']])).toEqual(
      [
        ['view-a', '/products', 120],
        ['view-a', '/products', 250], // the late click, same id: consumers keep the latest
        ['view-b', '/cart', 300],
      ],
    );
    expect(inp[1]['browser.web_vital.id']).toBe(inp[0]['browser.web_vital.id']);
    expect(inp[0]).toMatchObject({
      'browser.web_vital.rating': 'good',
      'browser.web_vital.inp.target': 'button.buy',
      'browser.web_vital.inp.interaction_type': 'pointer',
      'browser.web_vital.inp.input_delay': 10,
      'browser.web_vital.inp.processing_duration': 20,
      'browser.web_vital.inp.presentation_delay': 90,
    });
    expect(inp[2]).toMatchObject({
      'browser.web_vital.rating': 'needs-improvement',
      'browser.web_vital.navigation_type': 'soft-navigation',
    });

    const cls = vitals().filter((v) => v.name === 'CLS');
    expect(cls.map((v) => [v['view.id'], v['browser.web_vital.value']])).toEqual([
      ['view-a', 0.1],
      ['view-b', 0], // no shift on /cart: 0, as web-vitals reports
    ]);
    expect(cls[0]).toMatchObject({
      'browser.web_vital.cls.target': 'button.buy',
      'browser.web_vital.cls.largest_shift_value': 0.05,
    });

    // Nothing changed: no new spans.
    exporter.reset();
    pageB.flushWebVitals();
    expect(vitals()).toEqual([]);
    pageB.stop();
  });

  it('INP is the p98 interaction: one in 50 of the slowest is dropped', () => {
    const page = new WebVitalsAggregator('session-1', 'view-c');
    page.start();
    exporter.reset();
    const t = page.startedAt;
    po.deliver('event', [
      interaction(100, t + 1, 900), // outlier
      ...Array.from({ length: 59 }, (_, i) => interaction(101 + i, t + 2 + i, 60)),
    ]);
    page.flushWebVitals();
    const [inp] = vitals().filter((v) => v.name === 'INP');
    expect(inp['browser.web_vital.value']).toBe(60);
    page.stop();
  });
});
