import { SampledLogRecordProcessor } from '@src/openTelemetry/providers/logs';

describe('SampledLogRecordProcessor', () => {
  const inner = {
    onEmit: jest.fn(),
    forceFlush: jest.fn(() => Promise.resolve()),
    shutdown: jest.fn(() => Promise.resolve()),
  };

  beforeEach(() => jest.clearAllMocks());

  it('forwards logs of sampled sessions', () => {
    new SampledLogRecordProcessor(inner as any, () => true).onEmit({} as any);
    expect(inner.onEmit).toHaveBeenCalledTimes(1);
  });

  it('drops logs of unsampled sessions', () => {
    new SampledLogRecordProcessor(inner as any, () => false).onEmit({} as any);
    expect(inner.onEmit).not.toHaveBeenCalled();
  });

  it('delegates flush and shutdown', async () => {
    const p = new SampledLogRecordProcessor(inner as any, () => true);
    await p.forceFlush();
    await p.shutdown();
    expect(inner.forceFlush).toHaveBeenCalled();
    expect(inner.shutdown).toHaveBeenCalled();
  });
});
