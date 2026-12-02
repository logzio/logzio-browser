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
  if (!rule || !value.includes('?') || !/^(https?:\/\/|\/)/i.test(value)) return value;
  try {
    const url = new URL(value, 'http://relative.invalid');
    let changed = false;
    url.searchParams.forEach((_v, key) => {
      if (rule === true || rule.includes(key)) {
        url.searchParams.set(key, MASKED_VALUE);
        changed = true;
      }
    });
    if (!changed) return value;
    const query = url.search.replace(/%2A/g, '*');
    return value.startsWith('/')
      ? `${url.pathname}${query}${url.hash}`
      : `${url.origin}${url.pathname}${query}${url.hash}`;
  } catch {
    return value;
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
