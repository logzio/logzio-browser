import { Sampler, SamplingDecision, SamplingResult } from '@opentelemetry/sdk-trace-base';
import { LocalStorageStore } from '../../utils/Store';

const SAMPLED_KEY = 'logzio-rum-session-sampled';

export class SessionSampler implements Sampler {
  private sampled: boolean;
  private readonly rate: number;

  constructor(rate: number) {
    this.rate = rate;
    this.sampled = this.roll();
  }

  shouldSample(): SamplingResult {
    return {
      decision: this.sampled ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.NOT_RECORD,
    };
  }

  /**
   * Uses the decision stored for this session id, or rolls once and stores it, so a session that
   * spans page loads and tabs is sampled in or out as a whole.
   */
  useSession(sessionId: string): void {
    const [storedId, decision] = (LocalStorageStore.get(SAMPLED_KEY) ?? '').split(':');
    if (storedId === sessionId && (decision === '0' || decision === '1')) {
      this.sampled = decision === '1';
      return;
    }
    this.sampled = this.roll();
    LocalStorageStore.set(SAMPLED_KEY, `${sessionId}:${this.sampled ? 1 : 0}`);
  }

  /** Whether the current session is sampled. Used to drop logs of unsampled sessions. */
  isSampled(): boolean {
    return this.sampled;
  }

  private roll(): boolean {
    if (this.rate >= 100) return true;
    if (this.rate <= 0) return false;
    return Math.random() * 100 < this.rate;
  }

  toString(): string {
    return `SessionSampler{rate=${this.rate}, sampled=${this.sampled}}`;
  }
}
