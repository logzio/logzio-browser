/**
 * @jest-environment jsdom
 *
 * End-to-end check of the user-action model with a real tracer provider: API calls fired
 * while a click is open keep their own trace, are linked to the click by action_id, keep the
 * click open until they finish, and stop it from being flagged as dead.
 */
import { context, trace } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  ReadableSpan,
} from '@opentelemetry/sdk-trace-base';
import { WebTracerProvider } from '@opentelemetry/sdk-trace-web';
import { LogzioContextManager } from '@src/context/LogzioContextManager';
import { LogzioUserInteractionInstrumentation } from '@src/instrumentation/UserInteractions';
import { NavigationTracker } from '@src/instrumentation/trackers';
import { ActionRequestSpanProcessor } from '@src/openTelemetry/processors/ActionRequestSpanProcessor';

describe('UserInteractions: clicks and the API calls they fire', () => {
  let exporter: InMemorySpanExporter;
  let provider: WebTracerProvider;
  let instrumentation: LogzioUserInteractionInstrumentation;
  const contextManager = LogzioContextManager.getInstance();

  const finished = (): ReadableSpan[] => exporter.getFinishedSpans();
  const byName = (prefix: string) => finished().find((s) => s.name.startsWith(prefix));

  /** Starts a span the way fetch instrumentation does: its scope, parent = whatever is active. */
  const startApiCall = (name: string) =>
    trace.getTracer('@opentelemetry/instrumentation-fetch').startSpan(name, {}, context.active());
  const actionIdOf = (span: ReadableSpan) => span.attributes['action_id'];

  beforeEach(() => {
    jest.useFakeTimers();
    exporter = new InMemorySpanExporter();
    provider = new WebTracerProvider({
      spanProcessors: [new ActionRequestSpanProcessor(), new SimpleSpanProcessor(exporter)],
    });
    contextManager.enable();
    provider.register({ contextManager });

    instrumentation = new LogzioUserInteractionInstrumentation({
      frustrationThresholds: {
        rageClickCount: 3,
        rageClickIntervalMs: 1000,
        heavyLoadThresholdMs: 2000,
      },
      trackNavigation: false,
    } as any);
    // The constructor enables it (as registerInstrumentations expects); only wire the provider.
    instrumentation.setTracerProvider(provider);

    document.body.innerHTML =
      '<button id="b"> Orders   overview </button><button id="c">Cancel</button>';
  });

  afterEach(async () => {
    instrumentation.disable();
    contextManager.disable();
    await provider.shutdown();
    trace.disable();
    context.disable();
    jest.useRealTimers();
  });

  it('names the click from its visible text', () => {
    document.getElementById('b')!.click();
    jest.advanceTimersByTime(1500);

    const click = byName('click');
    expect(click?.name).toBe('click on "Orders overview"');
    expect(click?.attributes['target_text']).toBe('Orders overview');
    expect(click?.attributes['target_name_source']).toBe('text_content');
  });

  it('links API calls (in the handler and after await) to the click, each in its own trace', () => {
    const button = document.getElementById('b')!;
    let later: ReturnType<typeof startApiCall> | undefined;
    button.addEventListener('click', () => {
      startApiCall('GET /orders').end();
      setTimeout(() => {
        later = startApiCall('GET /orders/summary');
      }, 50);
    });

    button.click();
    jest.advanceTimersByTime(60);
    later!.end();
    jest.advanceTimersByTime(1500);

    const click = byName('click on')!;
    const first = byName('GET /orders')!;
    const second = byName('GET /orders/summary')!;
    expect(actionIdOf(click)).toBe(click.spanContext().spanId);
    expect(actionIdOf(first)).toBe(actionIdOf(click));
    expect(actionIdOf(second)).toBe(actionIdOf(click));
    expect(first.attributes['action_name']).toBe('click on "Orders overview"');
    // one trace per request (browser request -> backend), not nested under the click
    expect(first.parentSpanContext).toBeUndefined();
    expect(first.spanContext().traceId).not.toBe(click.spanContext().traceId);
    expect(second.spanContext().traceId).not.toBe(first.spanContext().traceId);
  });

  it('keeps the click open until its slow API call ends, and does not call it dead', () => {
    const button = document.getElementById('b')!;
    let slow: ReturnType<typeof startApiCall> | undefined;
    button.addEventListener('click', () => {
      slow = startApiCall('GET /slow');
    });

    button.click();
    jest.advanceTimersByTime(3000); // well past the 1 s click window
    expect(byName('click on')).toBeUndefined(); // still open, waiting for the request

    slow!.end();
    jest.advanceTimersByTime(300);

    const click = byName('click on')!;
    expect(click).toBeDefined();
    expect(click.attributes['frustration.type']).toBeUndefined();
  });

  it('gives up waiting after 10 s and marks the click', () => {
    const button = document.getElementById('b')!;
    button.addEventListener('click', () => {
      startApiCall('GET /hangs');
    });

    button.click();
    jest.advanceTimersByTime(10_500);

    const click = byName('click on')!;
    expect(click.attributes['pending_requests_timed_out']).toBe(true);
  });

  it('starts each click as its own trace; requests after it ends are not linked', () => {
    document.getElementById('b')!.click();
    document.getElementById('c')!.click();
    jest.advanceTimersByTime(1500);

    const first = byName('click on "Orders')!;
    const second = byName('click on "Cancel')!;
    expect(second.parentSpanContext).toBeUndefined();
    expect(second.spanContext().traceId).not.toBe(first.spanContext().traceId);
    const background = startApiCall('GET /poll');
    background.end();
    expect(actionIdOf(byName('GET /poll')!)).toBeUndefined();
  });

  it('ends open clicks on demand (page hidden), so they go out with the flush', () => {
    document.getElementById('b')!.click();
    expect(byName('click on')).toBeUndefined();

    LogzioUserInteractionInstrumentation.finalizeOpenClicks();

    expect(byName('click on')).toBeDefined();
  });

  it('names a route-change click by its text and puts the route in target_route', () => {
    NavigationTracker.getInstance().init();
    (instrumentation as any).trackNavigation = true;
    const button = document.getElementById('b')!;
    button.addEventListener('click', () => history.pushState({}, '', '/orders?tab=open'));

    button.click();
    jest.advanceTimersByTime(1500);

    const click = byName('click on')!;
    expect(click.name).toBe('click on "Orders overview"');
    expect(click.attributes['target_route']).toBe('/orders?tab=open');
    NavigationTracker.shutdown();
  });

  it('control: a click with no reaction at all is flagged dead', () => {
    document.getElementById('c')!.click();
    jest.advanceTimersByTime(1500);
    expect(byName('click on "Cancel')!.attributes['frustration.type']).toEqual(['dead_click']);
  });

  it('a click cut short by the page hiding (e.g. a link to another page) is not flagged dead', () => {
    document.getElementById('c')!.click();
    LogzioUserInteractionInstrumentation.finalizeOpenClicks();
    expect(byName('click on "Cancel')!.attributes['frustration.type']).toBeUndefined();
  });

  it('stays open until the last of two requests ends', () => {
    const button = document.getElementById('b')!;
    let a: ReturnType<typeof startApiCall>, b: ReturnType<typeof startApiCall>;
    button.addEventListener('click', () => {
      a = startApiCall('GET /a');
      b = startApiCall('GET /b');
    });
    button.click();
    jest.advanceTimersByTime(1500);
    a!.end();
    jest.advanceTimersByTime(500);
    expect(byName('click on')).toBeUndefined(); // b still running
    b!.end();
    jest.advanceTimersByTime(300);
    expect(byName('click on')!.attributes['pending_requests_timed_out']).toBeUndefined();
  });

  it('overlapping clicks: when the later click ends, the earlier open click gets calls again', () => {
    const save = document.getElementById('b')!;
    let slow: ReturnType<typeof startApiCall>;
    save.addEventListener('click', () => {
      slow = startApiCall('GET /save');
    });
    save.click(); // A: waits on a slow request
    jest.advanceTimersByTime(100);
    document.getElementById('c')!.click(); // B: no activity, ends after ~200 ms
    jest.advanceTimersByTime(400);
    expect(byName('click on "Cancel')).toBeDefined();

    const followUp = startApiCall('GET /save/followup');
    followUp.end();
    slow!.end();
    jest.advanceTimersByTime(300);

    const a = byName('click on "Orders')!;
    expect(actionIdOf(byName('GET /save/followup')!)).toBe(a.spanContext().spanId);
  });

  it('a masked element sends no text: no name, no aria-label', () => {
    document.body.innerHTML =
      '<div data-logzio-mask><button id="m" aria-label="Jane Doe">Jane Doe</button></div>';
    document.getElementById('m')!.click();
    jest.advanceTimersByTime(1500);
    const click = byName('click on "<button>"')!;
    expect(click.attributes['target_text']).toBe('<button>');
    expect(click.attributes['target_aria_label']).toBeUndefined();
  });

  it('does not link spans that are not fetch/XHR (e.g. other instrumentation)', () => {
    document.getElementById('b')!.addEventListener('click', () => {
      trace.getTracer('some-other-lib').startSpan('custom work', {}, context.active()).end();
    });
    document.getElementById('b')!.click();
    jest.advanceTimersByTime(1500);
    expect(actionIdOf(byName('custom work')!)).toBeUndefined();
  });

  it.each([
    '@opentelemetry/instrumentation-fetch',
    '@opentelemetry/instrumentation-xml-http-request',
  ])('links requests from %s', (scope) => {
    const button = document.getElementById('b')!;
    button.addEventListener('click', () => {
      trace.getTracer(scope).startSpan('HTTP POST', {}, context.active()).end();
    });
    button.click();
    jest.advanceTimersByTime(1500);
    expect(actionIdOf(byName('HTTP POST')!)).toBe(byName('click on')!.spanContext().spanId);
  });

  it('the scope names match the real fetch/XHR instrumentations', () => {
    Object.assign(global, { TextEncoder: require('util').TextEncoder });
    const { FetchInstrumentation } = require('@opentelemetry/instrumentation-fetch');
    const {
      XMLHttpRequestInstrumentation,
    } = require('@opentelemetry/instrumentation-xml-http-request');
    const { REQUEST_SCOPES } = require('@src/openTelemetry/processors/ActionRequestSpanProcessor');
    expect(REQUEST_SCOPES).toEqual(
      expect.arrayContaining([
        new FetchInstrumentation({ enabled: false }).instrumentationName,
        new XMLHttpRequestInstrumentation({ enabled: false }).instrumentationName,
      ]),
    );
  });

  it('a request ending after its click closed (10 s cap) changes nothing, even with a newer click', () => {
    let hung: ReturnType<typeof startApiCall>;
    document.getElementById('b')!.addEventListener('click', () => {
      hung = startApiCall('GET /hangs');
    });
    document.getElementById('b')!.click();
    jest.advanceTimersByTime(10_500);
    document.getElementById('c')!.click();
    expect(() => hung!.end()).not.toThrow();
    jest.advanceTimersByTime(1500);
    expect(byName('click on "Cancel')!.attributes['frustration.type']).toEqual(['dead_click']);
  });

  it('page hiding while a request is pending ends the click: not dead, not timed out', () => {
    let pending: ReturnType<typeof startApiCall>;
    document.getElementById('b')!.addEventListener('click', () => {
      pending = startApiCall('GET /slow');
    });
    document.getElementById('b')!.click();
    LogzioUserInteractionInstrumentation.finalizeOpenClicks();
    const click = byName('click on')!;
    expect(click.attributes['frustration.type']).toBeUndefined();
    expect(click.attributes['pending_requests_timed_out']).toBeUndefined();
    expect(() => pending!.end()).not.toThrow();
  });

  it('marks requests with a 5xx response as errors; 4xx stay OK on the span', () => {
    const tracer = trace.getTracer('@opentelemetry/instrumentation-fetch');
    const fail = tracer.startSpan('HTTP GET 503', {}, context.active());
    fail.setAttribute('http.status_code', 503);
    fail.end();
    const notFound = tracer.startSpan('HTTP GET 404', {}, context.active());
    notFound.setAttribute('http.status_code', 404);
    notFound.end();
    expect(byName('HTTP GET 503')!.status).toEqual({ code: 2, message: 'HTTP 503' });
    expect(byName('HTTP GET 404')!.status.code).toBe(0);
  });

  /** Span duration in ms. */
  const durationMs = (span: ReadableSpan) => span.duration[0] * 1000 + span.duration[1] / 1e6;

  it('ends the click at its last activity, not after the idle wait', () => {
    const button = document.getElementById('b')!;
    let call: ReturnType<typeof startApiCall> | undefined;
    button.addEventListener('click', () => {
      call = startApiCall('GET /orders');
    });

    button.click();
    jest.advanceTimersByTime(400);
    call!.end(); // last activity at 400 ms
    jest.advanceTimersByTime(1500);

    const click = byName('click on')!;
    expect(durationMs(click)).toBe(400);
    expect(click.attributes['click.has_activity']).toBe(true);
  });

  it('a click with no activity has duration 0 and click.has_activity=false', () => {
    document.getElementById('c')!.click();
    jest.advanceTimersByTime(1500);

    const click = byName('click on "Cancel')!;
    expect(durationMs(click)).toBe(0);
    expect(click.attributes['click.has_activity']).toBe(false);
  });
});
