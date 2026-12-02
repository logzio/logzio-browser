import { Context } from '@opentelemetry/api';
import { Resource } from '@opentelemetry/resources';
import {
  SdkLogRecord,
  LoggerProvider,
  LogRecordExporter,
  LogRecordProcessor,
  BatchLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import {
  SessionContextLogProcessor,
  RequestPathLogProcessor,
  ActionLogRecordProcessor,
  MaskUrlQueryLogProcessor,
} from '../processors';
import { RUMConfig } from '../../config';
import { getAuthorizationHeader } from '../../utils/helpers';
import {
  MAX_BULK_SIZE,
  MAX_LOG_WAIT_MS,
  LOGZIO_REGION_HEADER,
  AUTHORIZATION_HEADER,
  LOGZIO_DATA_TYPE_HEADER,
} from './constants';

export function getLogProvider(
  resource: Resource,
  endpoint: string,
  config: RUMConfig,
  isSampled: () => boolean = () => true,
): LoggerProvider {
  return new LoggerProvider({
    resource,
    processors: getLogProcessors(endpoint, config, isSampled),
  });
}

function getLogProcessors(
  endpoint: string,
  config: RUMConfig,
  isSampled: () => boolean,
): LogRecordProcessor[] {
  return [
    new RequestPathLogProcessor(),
    new SessionContextLogProcessor(),
    new ActionLogRecordProcessor(),
    ...(config.maskUrlQuery ? [new MaskUrlQueryLogProcessor(config.maskUrlQuery)] : []),
    new SampledLogRecordProcessor(
      new BatchLogRecordProcessor(getLogExporter(endpoint, config), {
        maxExportBatchSize: MAX_BULK_SIZE,
        scheduledDelayMillis: MAX_LOG_WAIT_MS,
      }),
      isSampled,
    ),
  ];
}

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

function getLogExporter(endpoint: string, config: RUMConfig): LogRecordExporter {
  return new OTLPLogExporter({
    url: endpoint,
    headers: {
      [LOGZIO_REGION_HEADER]: config.region,
      [AUTHORIZATION_HEADER]: getAuthorizationHeader(config.tokens.logs),
      [LOGZIO_DATA_TYPE_HEADER]: 'logs',
    },
  });
}
