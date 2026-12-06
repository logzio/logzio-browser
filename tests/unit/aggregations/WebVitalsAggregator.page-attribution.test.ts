/**
 * @jest-environment jsdom
 *
 * web-vitals measures each vital once per hard page load. A vital reported after a soft
 * navigation (LCP is often finalized at the first click) belongs to the page it was measured on.
 */
import { trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';

let lcpCb: (metric: any) => void;
jest.mock('web-vitals/attribution', () => ({
  onFCP: jest.fn(),
  onLCP: (cb: any) => {
    lcpCb = cb;
  },
  onTTFB: jest.fn(),
  onCLS: jest.fn(),
  onINP: jest.fn(),
}));

import { WebVitalsAggregator } from '@src/aggregations/WebVitalsAggregator';

describe('WebVitalsAggregator: page attribution', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });

  beforeAll(() => trace.setGlobalTracerProvider(provider));
  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
  });

  it('files a vital reported after a soft navigation under the hard-load page and view', () => {
    history.replaceState({}, '', '/a');
    const pageA = new WebVitalsAggregator('session-1', 'view-a');
    pageA.start();

    history.pushState({}, '', '/b'); // soft navigation: new view
    pageA.stop();
    const pageB = new WebVitalsAggregator('session-1', 'view-b');
    pageB.start();

    lcpCb({ name: 'LCP', value: 1800, delta: 1800, id: 'v5-lcp', rating: 'good' });
    pageB.flushWebVitals();

    const [lcp] = exporter.getFinishedSpans();
    expect(lcp.attributes['request.path']).toBe('/a');
    expect(lcp.attributes['view.id']).toBe('view-a');
    expect(lcp.attributes['session.id']).toBe('session-1');
    // starts when it was measured (navigation start + value), not at flush time
    const startMs = lcp.startTime[0] * 1000 + lcp.startTime[1] / 1e6;
    expect(startMs).toBeCloseTo(performance.timeOrigin + 1800, 0);
  });
});
