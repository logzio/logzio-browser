/**
 * @jest-environment jsdom
 */
import { SessionSampler } from '@src/openTelemetry/samplers/SessionSampler';

describe('SessionSampler per session', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => jest.restoreAllMocks());

  it('rolls once per session id and reuses the decision on later page loads', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9); // 90 >= 50: not sampled
    new SessionSampler(50).useSession('s-1');

    jest.spyOn(Math, 'random').mockReturnValue(0.1); // would be sampled if rolled again
    const nextPage = new SessionSampler(50);
    nextPage.useSession('s-1');
    expect(nextPage.isSampled()).toBe(false);
  });

  it('rolls again for a new session id', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9);
    const sampler = new SessionSampler(50);
    sampler.useSession('s-1');
    jest.spyOn(Math, 'random').mockReturnValue(0.1);
    sampler.useSession('s-2');
    expect(sampler.isSampled()).toBe(true);
  });
});
