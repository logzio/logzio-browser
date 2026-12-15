import { SDK_NAME, SDK_VERSION } from '@src/shared/constants';
const pkg = require('../../../package.json');

describe('SDK version constant', () => {
  it('matches package.json (sent as telemetry.distro.version)', () => {
    expect(SDK_NAME).toBe(pkg.name);
    expect(SDK_VERSION).toBe(pkg.version);
  });
});
