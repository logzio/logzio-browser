import { rumContextManager } from '../context/LogzioContextManager';
import { ATTR_ENDUSER_ID, ATTR_ENDUSER_NAME } from '../instrumentation/semconv';

const USER_KEYS = [ATTR_ENDUSER_ID, ATTR_ENDUSER_NAME];

/** Custom attributes without the end-user keys. */
export function withoutUserAttributes(attributes: Record<string, any>): Record<string, any> {
  const rest = { ...attributes };
  USER_KEYS.forEach((key) => delete rest[key]);
  return rest;
}

/** Only the end-user keys of the custom attributes. */
export function userAttributesOf(attributes: Record<string, any>): Record<string, any> {
  const user: Record<string, any> = {};
  USER_KEYS.forEach((key) => {
    if (attributes[key] !== undefined) user[key] = attributes[key];
  });
  return user;
}

/** Sets (or, with null, removes) the end-user attributes on all future spans and logs. */
export function applyUserAttributes(userId: string | null, name?: string): void {
  const attributes = withoutUserAttributes(rumContextManager.getCurrentCustomAttributes());
  if (userId) {
    attributes[ATTR_ENDUSER_ID] = userId;
    if (name) attributes[ATTR_ENDUSER_NAME] = name;
  }
  rumContextManager.setCustomAttributes(attributes);
}

/** The current end-user ID, if one is set. */
export function getUserId(): string | undefined {
  const value = rumContextManager.getCurrentCustomAttributes()[ATTR_ENDUSER_ID];
  return value === undefined ? undefined : String(value);
}
