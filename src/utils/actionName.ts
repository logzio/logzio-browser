export const ACTION_NAME_ATTRIBUTE = 'data-logzio-name';
export const ACTION_MASK_ATTRIBUTE = 'data-logzio-mask';
export const MAX_ACTION_NAME_LENGTH = 100;

export type ActionNameSource =
  | 'custom_attribute'
  | 'mask'
  | 'aria_label'
  | 'button_value'
  | 'text_content'
  | 'alt'
  | 'title'
  | 'test_id';

export interface ActionName {
  name: string;
  source: ActionNameSource;
}

const FORM_FIELD_TAGS = new Set(['input', 'select', 'textarea', 'option']);
const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset']);

/**
 * Builds a readable name for a clicked element from what the user saw.
 * Order: data-logzio-name (explicit override), mask, button input value, visible text,
 * aria-label, image alt, title, then data-testid as a last fallback.
 * Never reads what the user typed: text fields, selects and textareas contribute no text.
 * @returns the name and where it came from, or null if nothing readable was found.
 */
export function getActionName(element: HTMLElement): ActionName | null {
  const custom = normalize(
    element.closest(`[${ACTION_NAME_ATTRIBUTE}]`)?.getAttribute(ACTION_NAME_ATTRIBUTE),
  );
  if (custom) return { name: custom, source: 'custom_attribute' };

  if (element.closest(`[${ACTION_MASK_ATTRIBUTE}]`)) {
    return { name: `<${element.tagName.toLowerCase()}>`, source: 'mask' };
  }

  return fromWhatTheUserSaw(element) ?? fromTestId(element);
}

function fromWhatTheUserSaw(element: HTMLElement): ActionName | null {
  const tag = element.tagName.toLowerCase();
  if (tag === 'input') {
    const type = (element.getAttribute('type') || 'text').toLowerCase();
    const value = BUTTON_INPUT_TYPES.has(type)
      ? normalize((element as HTMLInputElement).value)
      : '';
    if (value) return { name: value, source: 'button_value' };
  } else if (!FORM_FIELD_TAGS.has(tag)) {
    const text = normalize(visibleText(element));
    if (text) return { name: text, source: 'text_content' };
  }

  const ariaLabel = normalize(element.getAttribute('aria-label'));
  if (ariaLabel) return { name: ariaLabel, source: 'aria_label' };

  const alt = normalize(element.querySelector('img[alt]')?.getAttribute('alt'));
  if (alt) return { name: alt, source: 'alt' };

  const title = normalize(element.getAttribute('title'));
  if (title) return { name: title, source: 'title' };

  return null;
}

function fromTestId(element: HTMLElement): ActionName | null {
  const testId = normalize(element.getAttribute('data-testid'));
  return testId ? { name: testId, source: 'test_id' } : null;
}

/**
 * Text of the element, skipping form fields and masked subtrees.
 */
function visibleText(element: Element): string {
  let text = '';
  for (const node of Array.from(element.childNodes)) {
    // Stop early on big clickable containers: only the first ~100 characters are kept anyway.
    if (text.length > MAX_ACTION_NAME_LENGTH * 2) break;
    if (node.nodeType === Node.TEXT_NODE) {
      text += ` ${node.textContent ?? ''}`;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const child = node as Element;
      const tag = child.tagName.toLowerCase();
      if (FORM_FIELD_TAGS.has(tag) || tag === 'script' || tag === 'style') continue;
      if (child.hasAttribute(ACTION_MASK_ATTRIBUTE)) continue;
      text += ` ${visibleText(child)}`;
    }
  }
  return text;
}

function normalize(value: string | null | undefined): string {
  const collapsed = (value ?? '').replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_ACTION_NAME_LENGTH
    ? `${collapsed.slice(0, MAX_ACTION_NAME_LENGTH)}…`
    : collapsed;
}
