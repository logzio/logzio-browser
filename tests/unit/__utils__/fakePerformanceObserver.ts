/**
 * jsdom has no PerformanceObserver. This fake keeps one observer per entry type: `deliver` calls
 * its callback (like the browser after a paint); `queue` leaves entries for `takeRecords()`.
 */
export function installFakePerformanceObserver() {
  const byType: Record<string, FakePerformanceObserver> = {};
  class FakePerformanceObserver {
    pending: PerformanceEntry[] = [];
    constructor(private readonly callback: (list: { getEntries(): PerformanceEntry[] }) => void) {}
    observe({ type }: { type: string }) {
      byType[type] = this;
    }
    takeRecords() {
      const entries = this.pending;
      this.pending = [];
      return entries;
    }
    disconnect() {}
    fire(entries: PerformanceEntry[]) {
      this.callback({ getEntries: () => entries });
    }
  }
  (globalThis as any).PerformanceObserver = FakePerformanceObserver;
  return {
    deliver: (type: string, entries: object[]) => byType[type]?.fire(entries as PerformanceEntry[]),
    queue: (type: string, entries: object[]) =>
      byType[type]?.pending.push(...(entries as PerformanceEntry[])),
  };
}

/** An Event Timing entry for one interaction. */
export const interaction = (id: number, startTime: number, duration: number, target?: Element) => ({
  name: 'click',
  entryType: 'event',
  interactionId: id,
  startTime,
  duration,
  processingStart: startTime + 10,
  processingEnd: startTime + 30,
  target,
});

export const layoutShift = (startTime: number, value: number, node?: Element) => ({
  entryType: 'layout-shift',
  startTime,
  value,
  hadRecentInput: false,
  sources: node ? [{ node }] : [],
});
