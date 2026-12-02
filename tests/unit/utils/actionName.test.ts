/**
 * @jest-environment jsdom
 */
import { getActionName } from '@src/utils/actionName';

const el = (html: string, selector = '#t'): HTMLElement => {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.body.replaceChildren(...Array.from(parsed.body.childNodes));
  return document.querySelector(selector) as HTMLElement;
};

describe('getActionName', () => {
  it('prefers data-logzio-name, also on an ancestor', () => {
    expect(
      getActionName(el('<div data-logzio-name="Checkout"><button id="t">Go</button></div>')),
    ).toEqual({
      name: 'Checkout',
      source: 'custom_attribute',
    });
  });

  it('masks elements inside data-logzio-mask', () => {
    expect(
      getActionName(el('<div data-logzio-mask><a id="t" href="#">Jane Doe</a></div>')),
    ).toEqual({
      name: '<a>',
      source: 'mask',
    });
  });

  it('uses visible text before aria-label, and aria-label for icon-only elements', () => {
    expect(getActionName(el('<button id="t" aria-label="Close dialog">Close</button>'))).toEqual({
      name: 'Close',
      source: 'text_content',
    });
    expect(
      getActionName(el('<button id="t" aria-label="Close dialog"><svg></svg></button>')),
    ).toEqual({
      name: 'Close dialog',
      source: 'aria_label',
    });
  });

  it('falls back to data-testid last, also for form fields (never their typed value)', () => {
    expect(getActionName(el('<div id="t" data-testid="orders-row"></div>'))).toEqual({
      name: 'orders-row',
      source: 'test_id',
    });
    expect(
      getActionName(el('<input id="t" data-testid="search-box" value="typed secret">')),
    ).toEqual({
      name: 'search-box',
      source: 'test_id',
    });
    expect(getActionName(el('<button id="t" data-testid="btn-1">Save</button>'))?.name).toBe(
      'Save',
    );
  });

  it('uses collapsed visible text', () => {
    expect(getActionName(el('<button id="t">\n  Orders <b>overview</b>  </button>'))).toEqual({
      name: 'Orders overview',
      source: 'text_content',
    });
  });

  it('uses the value of submit/button inputs only', () => {
    expect(getActionName(el('<input id="t" type="submit" value="Place order">'))?.name).toBe(
      'Place order',
    );
    expect(getActionName(el('<input id="t" type="text" value="secret typed text">'))).toBeNull();
    expect(getActionName(el('<textarea id="t">typed</textarea>'))).toBeNull();
  });

  it('never includes typed input values or masked children in text', () => {
    const name = getActionName(
      el(
        '<label id="t">Email <input value="me@example.com"> <span data-logzio-mask>hidden</span></label>',
      ),
    );
    expect(name?.name).toBe('Email');
  });

  it('falls back to image alt, then title', () => {
    expect(getActionName(el('<a id="t" href="#"><img alt="Home"></a>'))).toEqual({
      name: 'Home',
      source: 'alt',
    });
    expect(getActionName(el('<button id="t" title="Settings"></button>'))).toEqual({
      name: 'Settings',
      source: 'title',
    });
  });

  it('caps long names at 100 characters', () => {
    const name = getActionName(el(`<button id="t">${'a'.repeat(300)}</button>`))!.name;
    expect(name.length).toBe(101);
    expect(name.endsWith('…')).toBe(true);
  });

  it('returns null when nothing readable exists', () => {
    expect(getActionName(el('<div id="t"></div>'))).toBeNull();
  });
});
