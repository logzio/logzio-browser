/**
 * @jest-environment jsdom
 */
import { LocalStorageStore } from '@src/utils/Store';

describe('LocalStorageStore when storage is blocked', () => {
  afterEach(() => jest.restoreAllMocks());

  it('never throws: get returns null, set and remove are no-ops', () => {
    const blocked = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);

    expect(LocalStorageStore.get('k')).toBeNull();
    expect(() => LocalStorageStore.set('k', 'v')).not.toThrow();
    expect(() => LocalStorageStore.remove('k')).not.toThrow();
  });
});
