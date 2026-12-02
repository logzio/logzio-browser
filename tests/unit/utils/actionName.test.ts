/**
 * @jest-environment jsdom
 */
import { getActionName } from '@src/utils/actionName';

type Child = Node | string;

/** Builds an element without HTML strings: h('button', { id: 't' }, 'Go'). */
const h = (tag: string, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElement => {
  const element = document.createElement(tag);
  Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value));
  element.append(...children);
  return element;
};

/** Mounts the tree in the document and returns the element with id "t". */
const el = (root: HTMLElement): HTMLElement => {
  document.body.replaceChildren(root);
  return document.getElementById('t') as HTMLElement;
};

describe('getActionName', () => {
  it('prefers data-logzio-name, also on an ancestor', () => {
    expect(
      getActionName(
        el(h('div', { 'data-logzio-name': 'Checkout' }, h('button', { id: 't' }, 'Go'))),
      ),
    ).toEqual({ name: 'Checkout', source: 'custom_attribute' });
  });

  it('masks elements inside data-logzio-mask', () => {
    expect(
      getActionName(
        el(h('div', { 'data-logzio-mask': '' }, h('a', { id: 't', href: '#' }, 'Jane Doe'))),
      ),
    ).toEqual({ name: '<a>', source: 'mask' });
  });

  it('uses visible text before aria-label, and aria-label for icon-only elements', () => {
    expect(
      getActionName(el(h('button', { id: 't', 'aria-label': 'Close dialog' }, 'Close'))),
    ).toEqual({ name: 'Close', source: 'text_content' });
    expect(
      getActionName(el(h('button', { id: 't', 'aria-label': 'Close dialog' }, h('svg')))),
    ).toEqual({ name: 'Close dialog', source: 'aria_label' });
  });

  it('falls back to data-testid last, also for form fields (never their typed value)', () => {
    expect(getActionName(el(h('div', { id: 't', 'data-testid': 'orders-row' })))).toEqual({
      name: 'orders-row',
      source: 'test_id',
    });
    expect(
      getActionName(
        el(h('input', { id: 't', 'data-testid': 'search-box', value: 'typed secret' })),
      ),
    ).toEqual({ name: 'search-box', source: 'test_id' });
    expect(getActionName(el(h('button', { id: 't', 'data-testid': 'btn-1' }, 'Save')))?.name).toBe(
      'Save',
    );
  });

  it('uses collapsed visible text', () => {
    expect(
      getActionName(el(h('button', { id: 't' }, '\n  Orders ', h('b', {}, 'overview'), '  '))),
    ).toEqual({ name: 'Orders overview', source: 'text_content' });
  });

  it('uses the value of submit/button inputs only', () => {
    expect(
      getActionName(el(h('input', { id: 't', type: 'submit', value: 'Place order' })))?.name,
    ).toBe('Place order');
    expect(
      getActionName(el(h('input', { id: 't', type: 'text', value: 'secret typed text' }))),
    ).toBeNull();
    expect(getActionName(el(h('textarea', { id: 't' }, 'typed')))).toBeNull();
  });

  it('never includes typed input values or masked children in text', () => {
    const label = h(
      'label',
      { id: 't' },
      'Email ',
      h('input', { value: 'me@example.com' }),
      ' ',
      h('span', { 'data-logzio-mask': '' }, 'hidden'),
    );
    expect(getActionName(el(label))?.name).toBe('Email');
  });

  it('falls back to image alt, then title', () => {
    expect(getActionName(el(h('a', { id: 't', href: '#' }, h('img', { alt: 'Home' }))))).toEqual({
      name: 'Home',
      source: 'alt',
    });
    expect(getActionName(el(h('button', { id: 't', title: 'Settings' })))).toEqual({
      name: 'Settings',
      source: 'title',
    });
  });

  it('caps long names at 100 characters', () => {
    const name = getActionName(el(h('button', { id: 't' }, 'a'.repeat(300))))!.name;
    expect(name.length).toBe(101);
    expect(name.endsWith('…')).toBe(true);
  });

  it('returns null when nothing readable exists', () => {
    expect(getActionName(el(h('div', { id: 't' })))).toBeNull();
  });
});
