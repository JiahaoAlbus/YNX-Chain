export type DeviceNetworkStatus = 'UNKNOWN' | 'OFFLINE' | 'LOCAL_ONLY' | 'INTERNET_UNVALIDATED' | 'INTERNET_VALIDATED';
/** Process-local screen observer: no retry of a business operation. */
export class DeviceNetworkObserver {
  private epoch = 0;
  private active = false;
  constructor(private readonly read: () => Promise<unknown>, private readonly publish: (value: DeviceNetworkStatus) => void) {}
  start(): void { if (this.active) return; this.active = true; void this.refresh(); }
  stop(): void { this.active = false; ++this.epoch; this.publish('UNKNOWN'); }
  async refresh(): Promise<void> {
    if (!this.active) return;
    const epoch = ++this.epoch;
    try {
      const value = await this.read();
      if (this.active && epoch === this.epoch) this.publish(value === 'OFFLINE' || value === 'LOCAL_ONLY' || value === 'INTERNET_UNVALIDATED' || value === 'INTERNET_VALIDATED' ? value : 'UNKNOWN');
    } catch { if (this.active && epoch === this.epoch) this.publish('UNKNOWN'); }
  }
}
