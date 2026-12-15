/**
 * Device detection tests for EnvironmentCollector
 */
import {
  EnvironmentCollector,
  EnvironmentCollectionOptions,
} from '@src/utils/EnvironmentCollector';
import { DeviceType } from '@src/instrumentation/semconv';
import {
  restoreGlobals,
  mockNavigator,
  mockWindowAndScreen,
} from '../../__utils__/environmentMocks';

// Mock shared dependencies using centralized helper
jest.mock('@src/shared', () => {
  const { createSharedMock } = require('../../__utils__/loggerMocks');
  return createSharedMock();
});

describe('EnvironmentCollector Device Detection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    restoreGlobals();
  });

  describe('device type detection', () => {
    it('should use userAgentData mobile flag when available', () => {
      // Mobile flag set to true should override screen size
      mockNavigator({
        userAgent: 'test',
        userAgentData: {
          brands: [{ brand: 'Chrome', version: '91' }],
          mobile: true,
          platform: 'Android',
        },
      });
      mockWindowAndScreen({ width: 1920, height: 1080 }); // Desktop size

      const options: EnvironmentCollectionOptions = { collectDevice: true };
      const result = EnvironmentCollector.collect(options);

      expect(result['device.type']).toBe(DeviceType.MOBILE);
    });

    it('should trust userAgentData mobile=false over a small screen', () => {
      mockNavigator({
        userAgent: 'test',
        userAgentData: {
          brands: [{ brand: 'Chrome', version: '91' }],
          mobile: false,
          platform: 'Windows',
        },
      });
      mockWindowAndScreen({
        width: 375,
        height: 667,
      }); // Small screen, but the browser says it is not mobile

      const options: EnvironmentCollectionOptions = { collectDevice: true };
      const result = EnvironmentCollector.collect(options);

      expect(result['device.type']).toBe(DeviceType.DESKTOP);
    });

    it.each([
      [1280, 720],
      [1366, 768],
      [1440, 900],
    ])('should report a %ix%i laptop as Desktop (Client Hints mobile=false)', (width, height) => {
      mockNavigator({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0',
        userAgentData: {
          brands: [{ brand: 'Google Chrome', version: '131' }],
          mobile: false,
          platform: 'Windows',
        },
      });
      mockWindowAndScreen({ width, height });

      const result = EnvironmentCollector.collect({ collectDevice: true });

      expect(result['device.type']).toBe(DeviceType.DESKTOP);
    });

    it.each([
      [1280, 720],
      [1366, 768],
    ])('should report a %ix%i laptop as Desktop without Client Hints', (width, height) => {
      mockNavigator({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      });
      mockWindowAndScreen({ width, height });

      const result = EnvironmentCollector.collect({ collectDevice: true });

      expect(result['device.type']).toBe(DeviceType.DESKTOP);
    });

    it.each([
      ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'],
      ['Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'],
    ])('should report tablets as Tablet: %s', (ua) => {
      mockNavigator({ userAgent: ua });
      mockWindowAndScreen({ width: 1280, height: 800 });

      const result = EnvironmentCollector.collect({ collectDevice: true });

      expect(result['device.type']).toBe(DeviceType.TABLET);
    });

    it('should report an iPad with a desktop-class UA (iPadOS 13+) as Tablet', () => {
      mockNavigator({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      });
      Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 5, configurable: true });
      mockWindowAndScreen({ width: 1024, height: 1366 });

      const result = EnvironmentCollector.collect({ collectDevice: true });

      expect(result['device.type']).toBe(DeviceType.TABLET);
      Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 0, configurable: true });
    });

    it('should detect mobile from user agent strings', () => {
      const mobileUAStrings = [
        'Mozilla/5.0 (Linux; Android 10; SM-G975F) AppleWebKit/537.36 Mobile Safari/537.36',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 14_6 like Mac OS X) Mobile Safari/604.1',
      ];

      mobileUAStrings.forEach((ua) => {
        mockNavigator({ userAgent: ua });
        mockWindowAndScreen({ width: 1920, height: 1080 }); // Desktop size

        const options: EnvironmentCollectionOptions = { collectDevice: true };
        const result = EnvironmentCollector.collect(options);

        expect(result['device.type']).toBe(DeviceType.MOBILE);
      });
    });

    it('should detect desktop from screen size', () => {
      mockNavigator({ userAgent: 'test' });
      mockWindowAndScreen({ width: 1920, height: 1080 });

      const options: EnvironmentCollectionOptions = { collectDevice: true };
      const result = EnvironmentCollector.collect(options);

      expect(result['device.type']).toBe(DeviceType.DESKTOP);
    });

    it('should include screen dimensions', () => {
      mockNavigator({ userAgent: 'test' });
      mockWindowAndScreen({ width: 1920, height: 1080 });

      const options: EnvironmentCollectionOptions = { collectDevice: true };
      const result = EnvironmentCollector.collect(options);

      expect(result['device.screen.width']).toBe(1920);
      expect(result['device.screen.height']).toBe(1080);
    });
  });
});
