import { DropUserAgentSpanProcessor } from '@src/openTelemetry/processors/DropUserAgentSpanProcessor';

describe('DropUserAgentSpanProcessor', () => {
  it('removes http.user_agent and keeps the rest', () => {
    const span = {
      attributes: { 'http.user_agent': 'Mozilla/5.0 ...', 'http.method': 'GET' },
    } as any;
    new DropUserAgentSpanProcessor().onEnd(span);
    expect(span.attributes).toEqual({ 'http.method': 'GET' });
  });
});
