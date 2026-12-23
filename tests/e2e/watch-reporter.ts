import type { FullResult, Reporter, TestCase } from '@playwright/test/reporter';
import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';

// On GitHub: twice a minute, how the machine is doing and which tests are running; at the end, the tests begun and
// never finished. A run stopped from outside, or a machine that hangs (three times in December 2026), leaves nothing
// but the lines already in the log, and a run out of time (globalTimeout) does not say what it was at.
export default class WatchReporter implements Reporter {
  private running = new Map<TestCase, number>();

  onBegin() {
    setInterval(() => {
      const mb = (n: number) => Math.round(n / 2 ** 20);
      console.log(`[watch] ${mb(freemem())} MB of memory free of ${mb(totalmem())}, load ${loadavg()[0].toFixed(1)} on ${availableParallelism()} processors; ${this.list()}`);
    }, 30_000).unref();
  }

  onTestBegin(test: TestCase) { this.running.set(test, Date.now()); }
  onTestEnd(test: TestCase) { this.running.delete(test); }

  onEnd(result: FullResult) {
    if (this.running.size) console.log(`[watch] the run ended (${result.status}) with tests not finished: ${this.list()}`);
  }

  private list() {
    return [...this.running].map(([t, from]) => `${t.location.file.replace(/^.*[\\/]/, '')}:${t.location.line} "${t.title}" for ${Math.round((Date.now() - from) / 1000)} s`).join('; ') || 'no test running';
  }
}
