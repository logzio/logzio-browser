/**
 * @jest-environment jsdom
 *
 * Page views = documentLoad + routeChange: every in-app navigation to a new path emits one
 * zero-length routeChange span with the NEW view's ids and path.
 */
import { trace, context } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';

jest.mock('@src/openTelemetry/setup', () => ({
  OpenTelemetryProvider: {
    getInstance: () => ({ forceFlush: jest.fn(), syncSampling: jest.fn() }),
  },
}));

import { RUMSessionManager } from '@src/context/RUMSessionManager';
import { NavigationTracker } from '@src/instrumentation/trackers';
import { createConfig } from '../__utils__/configFactory';

describe('RUMSessionManager: routeChange span', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  let manager: RUMSessionManager;
  const routeChanges = () => exporter.getFinishedSpans().filter((s) => s.name === 'routeChange');

  beforeAll(() => trace.setGlobalTracerProvider(provider));
  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
  });

  beforeEach(() => {
    exporter.reset();
    history.replaceState({}, '', '/products');
    NavigationTracker.getInstance().init();
    manager = new RUMSessionManager(createConfig({ enable: { navigation: true } }) as any);
    manager.start();
  });

  afterEach(() => {
    manager.shutdown();
    NavigationTracker.shutdown();
  });

  it('pushState to a new path: one routeChange with the new view, path and previous route', () => {
    const before = manager.getActiveView()!.id;
    history.pushState({}, '', '/cart?coupon=x');

    const [span] = routeChanges();
    expect(routeChanges()).toHaveLength(1);
    expect(span.duration).toEqual([0, 0]);
    expect(span.parentSpanContext).toBeUndefined();
    expect(span.attributes).toMatchObject({
      'view.id': manager.getActiveView()!.id,
      'session.id': manager.getSessionId(),
      'request.path': '/cart',
      'http.url': `${location.origin}/cart?coupon=x`,
      'navigation.type': 'push',
      previous_route: '/products',
      previous_view_id: before,
    });
    expect(span.attributes['view.id']).not.toBe(before);
  });

  it('replaceState to a new path counts; a query change or in-page anchor does not', () => {
    // An element with id="reviews" exists, so #reviews is an in-page anchor, not a route.
    const byId = jest
      .spyOn(document, 'getElementById')
      .mockImplementation((id) => (id === 'reviews' ? document.body : null));
    history.replaceState({}, '', '/products?page=2');
    history.pushState({}, '', '/products#reviews');
    byId.mockRestore();
    expect(routeChanges()).toHaveLength(0);

    history.replaceState({}, '', '/checkout/42');
    expect(routeChanges().map((s) => s.attributes['navigation.type'])).toEqual(['replace']);
  });

  it('a hash route change (#/cart) on the same path is a new view, as in Datadog', () => {
    history.pushState({}, '', '/products#/cart');
    history.pushState({}, '', '/products#/cart?step=2'); // query inside the hash route: same view
    expect(routeChanges()).toHaveLength(1);
  });

  it('back/forward (popstate) emits a routeChange of type pop', () => {
    history.pushState({}, '', '/cart');
    // The browser restores the URL on back without calling the (patched) history methods.
    const silentReplace = (NavigationTracker.getInstance() as any).originalHistory.replaceState;
    silentReplace.call(history, {}, '', '/products');
    window.dispatchEvent(new PopStateEvent('popstate'));

    const types = routeChanges().map((s) => s.attributes['navigation.type']);
    expect(types).toEqual(['push', 'pop']);
    expect(routeChanges()[1].attributes['request.path']).toBe('/products');
  });
});
