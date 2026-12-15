/**
 * @jest-environment jsdom
 *
 * The log processor's isSampled callback must follow the real session sampler, so logs of
 * unsampled sessions are dropped (only the provider factories are mocked).
 */
const mockGetLogProvider = jest.fn((..._args: any[]) => ({
  forceFlush: jest.fn(),
  shutdown: jest.fn(),
}));

jest.mock('@src/openTelemetry/providers', () => ({
  getTraceProvider: jest.fn(() => ({
    register: jest.fn(),
    forceFlush: jest.fn(),
    shutdown: jest.fn(),
  })),
  getLogProvider: (...args: any[]) => mockGetLogProvider(...args),
}));

// jsdom lacks TextEncoder, which the OTel fetch instrumentation needs at import time.
import { TextEncoder, TextDecoder } from 'util';
Object.assign(global, { TextEncoder, TextDecoder });
const { OpenTelemetryProvider } = require('@src/openTelemetry/setup');
const { RUMConfig } = require('@src/config');

describe('OpenTelemetryProvider: log sampling wiring', () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await OpenTelemetryProvider.shutdown();
    localStorage.clear();
  });

  it('logs follow the per-session sampling decision', () => {
    const provider = OpenTelemetryProvider.getInstance(
      new RUMConfig({
        region: 'us',
        tokens: { traces: 't' },
        endpoint: { url: 'https://example.com' },
        samplingRate: 50,
      }),
    );
    const isSampled = mockGetLogProvider.mock.calls[0][3] as () => boolean;

    jest.spyOn(Math, 'random').mockReturnValue(0.9); // not sampled
    provider.syncSampling('s-1');
    expect(isSampled()).toBe(false);

    jest.spyOn(Math, 'random').mockReturnValue(0.1); // sampled
    provider.syncSampling('s-2');
    expect(isSampled()).toBe(true);
  });
});
