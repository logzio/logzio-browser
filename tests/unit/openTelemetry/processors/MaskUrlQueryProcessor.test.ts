import {
  maskUrlQueryIn,
  MaskUrlQuerySpanProcessor,
  MaskUrlQueryLogProcessor,
} from '@src/openTelemetry/processors/MaskUrlQueryProcessor';

describe('maskUrlQueryIn', () => {
  it('masks every query value when true, keeping keys, path and hash', () => {
    expect(maskUrlQueryIn('https://shop.example/cart?order=123&tab=open#top', true)).toBe(
      'https://shop.example/cart?order=***&tab=***#top',
    );
  });

  it('masks only the listed params', () => {
    expect(maskUrlQueryIn('https://shop.example/a?token=abc&page=2', ['token'])).toBe(
      'https://shop.example/a?token=***&page=2',
    );
  });

  it('handles paths/routes starting with /', () => {
    expect(maskUrlQueryIn('/orders?email=jane@example.com', true)).toBe('/orders?email=***');
  });

  it('leaves non-URLs, URLs without a query, and unlisted params untouched', () => {
    expect(maskUrlQueryIn('click on "Save?"', true)).toBe('click on "Save?"');
    expect(maskUrlQueryIn('https://shop.example/cart', true)).toBe('https://shop.example/cart');
    expect(maskUrlQueryIn('https://shop.example/a?page=2', ['token'])).toBe(
      'https://shop.example/a?page=2',
    );
    expect(maskUrlQueryIn('https://shop.example/a?x=1', false)).toBe('https://shop.example/a?x=1');
  });
});

describe('MaskUrlQuery processors', () => {
  it('masks URL attributes on spans before export', () => {
    const span = {
      attributes: {
        'http.url': 'https://api.example/orders?customer=42',
        target_route: '/checkout?promo=FREE',
        'request.path': '/checkout',
        'http.status_code': 200,
      },
    } as any;
    new MaskUrlQuerySpanProcessor(true).onEnd(span);
    expect(span.attributes).toEqual({
      'http.url': 'https://api.example/orders?customer=***',
      target_route: '/checkout?promo=***',
      'request.path': '/checkout',
      'http.status_code': 200,
    });
  });

  it('masks URL attributes on log records', () => {
    const record = {
      attributes: { 'url.path': 'https://shop.example/p?session=s1', event_type: 'view_start' },
      setAttribute(key: string, value: unknown) {
        (this.attributes as any)[key] = value;
      },
    };
    new MaskUrlQueryLogProcessor(true).onEmit(record as any);
    expect(record.attributes['url.path']).toBe('https://shop.example/p?session=***');
  });
});
