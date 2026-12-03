/**
 * @jest-environment jsdom
 *
 * INP and CLS are reported by web-vitals only when the page is hidden, so they must go out in
 * the flush the SDK does on that same hide, not wait for the batch timer (the tab may be gone).
 */
import { trace, context } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  InMemorySpanExporter,
} from '@opentelemetry/sdk-trace-base';

// Like real web-vitals: a window capture-phase listener, registered when onINP/onCLS is called,
// reports the final value on visibilitychange -> hidden.
jest.mock('web-vitals/attribution', () => {
  const onHidden = (name: string, value: number) => (cb: (m: any) => void) =>
    addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') {
          cb({ name, value, delta: value, id: `v5-${name}`, rating: 'good', attribution: {} });
        }
      },
      true,
    );
  return {
    onFCP: jest.fn(),
    onLCP: jest.fn(),
    onTTFB: jest.fn(),
    onINP: onHidden('INP', 120),
    onCLS: onHidden('CLS', 0.02),
  };
});

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new BatchSpanProcessor(exporter, { scheduledDelayMillis: 60_000 })],
});

jest.mock('@src/openTelemetry/setup', () => ({
  OpenTelemetryProvider: {
    getInstance: () => ({ forceFlush: () => provider.forceFlush(), syncSampling: jest.fn() }),
  },
}));

import { RUMSessionManager } from '@src/context/RUMSessionManager';
import { createConfig } from '../__utils__/configFactory';

describe('RUMSessionManager: web vitals reported on hide', () => {
  beforeAll(() => {
    trace.setGlobalTracerProvider(provider);
  });

  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
  });

  const hide = () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const show = () => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  };
  const exportedVitals = () =>
    exporter
      .getFinishedSpans()
      .map((s) => [
        s.attributes['browser.web_vital.name'],
        s.attributes['browser.web_vital.value'],
      ]);

  beforeEach(() => {
    show();
    exporter.reset();
  });

  it('page unload (pagehide, then visibilitychange): INP and CLS still go out', async () => {
    const manager = new RUMSessionManager(createConfig({ enable: { webVitals: true } }) as any);
    manager.start();

    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })); // ends the view
    hide(); // web-vitals reports INP/CLS only now
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(exportedVitals()).toEqual(
      expect.arrayContaining([
        ['inp', 120],
        ['cls', 0.02],
      ]),
    );
    manager.shutdown();
  });

  it('sends INP and CLS in the flush of the same hide event, not on the batch timer', async () => {
    const manager = new RUMSessionManager(createConfig({ enable: { webVitals: true } }) as any);
    manager.start();

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 0)); // forceFlush export settles

    const vitals = exporter
      .getFinishedSpans()
      .map((s) => [
        s.attributes['browser.web_vital.name'],
        s.attributes['browser.web_vital.value'],
      ]);
    expect(vitals).toEqual(
      expect.arrayContaining([
        ['inp', 120],
        ['cls', 0.02],
      ]),
    );
    manager.shutdown();
  });
});
