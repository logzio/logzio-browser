import { Context } from '@opentelemetry/api';
import { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';

export const MASKED_VALUE = '***';

/** `true` masks every query value; a list masks only those parameter names. */
export type MaskUrlQuery = boolean | string[];

/**
 * Masks query-string values in a URL (absolute, or a path starting with `/`). Keys stay, values
 * become `***`, so `?order=123&tab=open` reads `?order=***&tab=***`. Anything that is not such a
 * URL is returned unchanged.
 */
export function maskUrlQueryIn(value: string, rule: MaskUrlQuery): string {
  if (!rule || !/^(https?:\/\/|\/)/i.test(value)) return value;
  const queryStart = value.indexOf('?');
  const hashStart = value.indexOf('#');
  if (queryStart < 0 || (hashStart >= 0 && hashStart < queryStart)) return value;
  const queryEnd = hashStart < 0 ? value.length : hashStart;
  const query = value.slice(queryStart + 1, queryEnd);
  // Only the masked values change; every other character of the URL stays as recorded.
  const masked = query
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq < 0) return pair;
      const key = pair.slice(0, eq);
      return shouldMask(key, rule) ? `${key}=${MASKED_VALUE}` : pair;
    })
    .join('&');
  return masked === query
    ? value
    : `${value.slice(0, queryStart + 1)}${masked}${value.slice(queryEnd)}`;
}

function shouldMask(rawKey: string, rule: MaskUrlQuery): boolean {
  if (rule === true) return true;
  if (!Array.isArray(rule)) return false;
  try {
    return rule.includes(decodeURIComponent(rawKey.replace(/\+/g, ' ')));
  } catch {
    return rule.includes(rawKey);
  }
}

function maskAttributes(
  attributes: Record<string, unknown>,
  rule: MaskUrlQuery,
  set: (key: string, value: string) => void,
): void {
  Object.entries(attributes).forEach(([key, value]) => {
    if (typeof value !== 'string') return;
    const masked = maskUrlQueryIn(value, rule);
    if (masked !== value) set(key, masked);
  });
}

/**
 * Masks query values in every URL attribute of a span before export (fetch/XHR URLs, page URLs on
 * clicks and page loads, resource URLs, routes, LCP element URLs). The request itself is untouched.
 */
export class MaskUrlQuerySpanProcessor implements SpanProcessor {
  constructor(private readonly rule: MaskUrlQuery) {}

  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    try {
      const attributes = span.attributes as Record<string, unknown>;
      maskAttributes(attributes, this.rule, (key, value) => {
        attributes[key] = value;
      });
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

/** Same masking for log records (view events, exceptions). Message bodies are not touched. */
export class MaskUrlQueryLogProcessor implements LogRecordProcessor {
  constructor(private readonly rule: MaskUrlQuery) {}

  onEmit(logRecord: SdkLogRecord, _context?: Context): void {
    try {
      maskAttributes(logRecord.attributes as Record<string, unknown>, this.rule, (key, value) =>
        logRecord.setAttribute(key, value),
      );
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
