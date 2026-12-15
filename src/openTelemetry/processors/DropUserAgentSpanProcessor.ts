import { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';

const HTTP_USER_AGENT = 'http.user_agent';

/**
 * Removes the full user-agent string that fetch/XHR instrumentation puts on every span.
 * It is sent once per batch as the `user_agent` resource attribute instead (when
 * `environmentData.collectBrowser` is on, the default).
 */
export class DropUserAgentSpanProcessor implements SpanProcessor {
  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    delete (span.attributes as Record<string, unknown>)[HTTP_USER_AGENT];
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
