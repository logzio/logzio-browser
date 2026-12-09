/**
 * @jest-environment jsdom
 *
 * User identity and session continuity with a real RUMSessionManager, real localStorage and the
 * real context manager (custom attributes). Only the OTel provider and the view are mocked.
 */
const mockOtelInstance = { forceFlush: jest.fn(), syncSampling: jest.fn() };
const mockEmit = jest.fn();

jest.mock('@opentelemetry/api-logs', () => ({
  logs: { getLogger: () => ({ emit: mockEmit }) },
}));

jest.mock('@src/openTelemetry/setup', () => ({
  OpenTelemetryProvider: { getInstance: jest.fn(() => mockOtelInstance) },
}));

jest.mock('@src/context/RUMView', () => ({
  RUMView: jest.fn().mockImplementation(() => ({
    start: jest.fn(),
    end: jest.fn(),
    flushWebVitals: jest.fn(),
    getUrl: jest.fn(() => 'https://example.com'),
    getPath: jest.fn(() => '/'),
    emitRouteChange: jest.fn(),
  })),
}));

jest.mock('@src/instrumentation/trackers', () => ({
  NavigationEventType: { STARTED: 'navigation:started' },
  NavigationTracker: { getInstance: jest.fn(() => ({ subscribe: jest.fn(() => jest.fn()) })) },
}));

import { RUMSessionManager } from '@src/context/RUMSessionManager';
import { rumContextManager } from '@src/context/LogzioContextManager';
import { createConfig } from '../__utils__/configFactory';

const USER_KEY = 'logzio-rum-session-user';
const config = () =>
  createConfig({
    enable: { navigation: true, viewEvents: true },
    session: { timeoutMs: 15 * 60_000, maxDurationMs: 4 * 3600_000 },
  }) as any;
const enduser = () => rumContextManager.getCurrentCustomAttributes()['enduser.id'];
const stored = () => JSON.parse(localStorage.getItem(USER_KEY) || 'null');
const unload = () =>
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));

describe('RUMSessionManager user identity', () => {
  let manager: RUMSessionManager;
  const newPage = () => {
    const m = new RUMSessionManager(config());
    m.start();
    return m;
  };

  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    rumContextManager.setCustomAttributes({});
    manager = newPage();
  });

  afterEach(() => manager.shutdown());

  it('sets enduser.id/name and stores only the id and a hash with the session', () => {
    manager.identifyUser('u-1', 'Dana');
    expect(rumContextManager.getCurrentCustomAttributes()).toEqual(
      expect.objectContaining({ 'enduser.id': 'u-1', 'enduser.name': 'Dana' }),
    );
    expect(stored()).toEqual({
      sessionId: manager.getSessionId(),
      userId: 'u-1',
      userHash: expect.any(String),
    });
    expect(JSON.stringify(stored())).not.toContain('Dana');
  });

  it('restores the user id (not the name) after a reload in the same session', () => {
    manager.identifyUser('u-1', 'Dana');
    unload();
    rumContextManager.setCustomAttributes({}); // a new page starts with empty memory
    const next = newPage();
    expect(next.getSessionId()).toBe(manager.getSessionId());
    expect(enduser()).toBe('u-1');
    expect(rumContextManager.getCurrentCustomAttributes()['enduser.name']).toBeUndefined();
  });

  it('keeps the session when the same user signs in again', () => {
    const sessionId = manager.getSessionId();
    manager.identifyUser('u-1');
    manager.identifyUser('u-1');
    expect(manager.getSessionId()).toBe(sessionId);
  });

  it('sign-out removes the user and the stored id, keeping only a hash', () => {
    manager.identifyUser('u-1');
    manager.forgetUser();
    expect(enduser()).toBeUndefined();
    expect(stored().userId).toBeUndefined();
    expect(stored().userHash).toEqual(expect.any(String));
  });

  it('a different user after sign-out starts a new session, with the new user on it', () => {
    const sessionId = manager.getSessionId();
    manager.identifyUser('u-1');
    manager.forgetUser();
    manager.identifyUser('u-2');
    expect(manager.getSessionId()).not.toBe(sessionId);
    expect(enduser()).toBe('u-2');
    expect(stored()).toEqual(
      expect.objectContaining({ sessionId: manager.getSessionId(), userId: 'u-2' }),
    );
  });

  it('a different user after sign-out AND a page load still starts a new session', () => {
    const sessionId = manager.getSessionId();
    manager.identifyUser('u-1');
    manager.forgetUser();
    unload(); // redirect to the login page
    rumContextManager.setCustomAttributes({});
    const next = newPage();
    expect(next.getSessionId()).toBe(sessionId);
    next.identifyUser('u-2');
    expect(next.getSessionId()).not.toBe(sessionId);
  });

  it('another tab picks up the user of a session started elsewhere (cross-tab switch)', () => {
    manager.identifyUser('u-1');
    // another tab switched to u-2: new session id + its stored user
    localStorage.setItem('logzio-rum-session-id', 'other-tab-session');
    localStorage.setItem(
      USER_KEY,
      JSON.stringify({ sessionId: 'other-tab-session', userId: 'u-2', userHash: 'x' }),
    );
    localStorage.setItem('logzio-rum-last-activity', String(Date.now()));
    mockOtelInstance.syncSampling.mockClear();
    manager.renew();
    expect(manager.getSessionId()).toBe('other-tab-session');
    expect(enduser()).toBe('u-2');
    expect(mockOtelInstance.syncSampling).toHaveBeenCalledWith('other-tab-session');
  });

  it('a signed-in user carries over into the new session after inactivity', () => {
    manager.identifyUser('u-1');
    const sessionId = manager.getSessionId();
    localStorage.setItem('logzio-rum-last-activity', String(Date.now() - 60 * 60_000));
    manager.renew(); // what resume() does after a timeout
    expect(manager.getSessionId()).not.toBe(sessionId);
    expect(enduser()).toBe('u-1');
    expect(stored()).toEqual(
      expect.objectContaining({ sessionId: manager.getSessionId(), userId: 'u-1' }),
    );
  });

  it('a new session records fresh activity, so other tabs do not treat it as expired', () => {
    localStorage.setItem('logzio-rum-last-activity', String(Date.now() - 60 * 60_000));
    manager.renew(); // stale activity: starts a new session
    const sessionId = manager.getSessionId();
    const otherTab = newPage(); // reads the stored session
    expect(otherTab.getSessionId()).toBe(sessionId);
  });

  it('activity after the session expired starts a new session instead of reviving it', () => {
    const sessionId = manager.getSessionId();
    localStorage.setItem('logzio-rum-last-activity', String(Date.now() - 60 * 60_000));
    manager.resume(); // e.g. a click in a tab whose inactivity check was throttled
    expect(manager.getSessionId()).not.toBe(sessionId);
  });

  describe('session across page loads', () => {
    it('keeps the same session after the only tab reloads', () => {
      const sessionId = manager.getSessionId();
      unload();
      const next = newPage();
      expect(next.getSessionId()).toBe(sessionId);
    });

    it('next page load after inactivity: new session, and session_end for the old one', () => {
      const sessionId = manager.getSessionId();
      unload();
      localStorage.setItem('logzio-rum-last-activity', String(Date.now() - 60 * 60_000));
      mockEmit.mockClear();
      const next = newPage();
      expect(next.getSessionId()).not.toBe(sessionId);
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'session.id': sessionId,
            event_type: 'session_end',
          }),
        }),
      );
    });

    it('starts a new session on the next page load after the max duration', () => {
      const sessionId = manager.getSessionId();
      localStorage.setItem('logzio-rum-session-start', String(Date.now() - 5 * 3600_000));
      const next = newPage();
      expect(next.getSessionId()).not.toBe(sessionId);
    });

    it('treats a stored id without timestamps (e.g. from an older SDK) as expired', () => {
      localStorage.setItem('logzio-rum-session-id', 'legacy');
      localStorage.removeItem('logzio-rum-last-activity');
      localStorage.removeItem('logzio-rum-session-start');
      const next = newPage();
      expect(next.getSessionId()).not.toBe('legacy');
    });

    it('applies the sampling decision of the session id on every page load', () => {
      const sessionId = manager.getSessionId();
      unload();
      mockOtelInstance.syncSampling.mockClear();
      newPage();
      expect(mockOtelInstance.syncSampling).toHaveBeenCalledWith(sessionId);
    });
  });
});
