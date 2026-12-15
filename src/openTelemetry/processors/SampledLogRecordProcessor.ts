import { Context } from '@opentelemetry/api';
import { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';

/**
 * Forwards log records only for sampled sessions, so session sampling applies to logs
 * the same way the session sampler applies to spans.
 */
export class SampledLogRecordProcessor implements LogRecordProcessor {
  constructor(
    private readonly inner: LogRecordProcessor,
    private readonly isSampled: () => boolean,
  ) {}

  onEmit(logRecord: SdkLogRecord, context?: Context): void {
    if (this.isSampled()) this.inner.onEmit(logRecord, context);
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
}
