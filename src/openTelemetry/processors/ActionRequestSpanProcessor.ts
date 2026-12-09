import { Context, SpanStatusCode } from '@opentelemetry/api';
import { ReadableSpan, SpanProcessor, Span } from '@opentelemetry/sdk-trace-base';
import { SdkLogRecord, LogRecordProcessor } from '@opentelemetry/sdk-logs';
import { LogzioUserInteractionInstrumentation } from '../../instrumentation/UserInteractions';
import { ATTR_ACTION_ID, ATTR_ACTION_NAME } from '../../instrumentation/semconv';

export const REQUEST_SCOPES = [
  '@opentelemetry/instrumentation-fetch',
  '@opentelemetry/instrumentation-xml-http-request',
];

/**
 * Links fetch/XHR requests to the click that is open when they start: each request keeps its
 * own trace (browser request -> backend) and gets `action_id`/`action_name` of the click, which
 * also carries `action_id`. The click counts the request as activity and stays open until it
 * ends. Also marks requests that got a 5xx response as errors (4xx stay OK on the span; the
 * RUM UI treats 4xx as failed calls by status code). Runs inside the app's fetch, so it never
 * throws.
 */
export class ActionRequestSpanProcessor implements SpanProcessor {
  onStart(span: Span): void {
    try {
      if (!REQUEST_SCOPES.includes(span.instrumentationScope.name)) return;
      const action = LogzioUserInteractionInstrumentation.currentAction();
      if (!action) return;
      span.setAttribute(ATTR_ACTION_ID, action.id);
      span.setAttribute(ATTR_ACTION_NAME, action.name);
      LogzioUserInteractionInstrumentation.onRequestStart(action.id);
    } catch (_error) {
      // No-throw policy: never break the app's request
    }
  }

  onEnd(span: ReadableSpan): void {
    try {
      if (!REQUEST_SCOPES.includes(span.instrumentationScope.name)) return;
      const status = Number(
        span.attributes['http.status_code'] ?? span.attributes['http.response.status_code'],
      );
      if (status >= 500 && span.status.code !== SpanStatusCode.ERROR) {
        (span as { status: ReadableSpan['status'] }).status = {
          code: SpanStatusCode.ERROR,
          message: `HTTP ${status}`,
        };
      }
      const actionId = span.attributes[ATTR_ACTION_ID];
      if (typeof actionId === 'string') {
        LogzioUserInteractionInstrumentation.onRequestEnd(actionId);
      }
    } catch (_error) {
      // No-throw policy
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Stamps log records written while a click is open (e.g. a JS error it caused) with the
 * click's `action_id`/`action_name`.
 */
export class ActionLogRecordProcessor implements LogRecordProcessor {
  onEmit(logRecord: SdkLogRecord, _context?: Context): void {
    try {
      const action = LogzioUserInteractionInstrumentation.currentAction();
      if (!action || logRecord.attributes[ATTR_ACTION_ID] !== undefined) return;
      logRecord.setAttribute(ATTR_ACTION_ID, action.id);
      logRecord.setAttribute(ATTR_ACTION_NAME, action.name);
    } catch (_error) {
      // No-throw policy
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
