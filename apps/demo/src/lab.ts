/**
 * The Simulation tab's state on the page. In the worker the scene thread
 * sends a LabReport with every snapshot; on the main thread main.ts reads it
 * twice a second. Settings go back the other way.
 */
import { LAB_DEFAULTS, type LabReport, type LabSettings } from "./tuner";

export class LabStore {
  report: LabReport | null = null;
  private send: ((p: Partial<LabSettings>) => void) | null = null;
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = (): LabReport | null => this.report;

  /** True once a real scene is running (the simulated GPU has no lab). */
  get live(): boolean {
    return this.send !== null;
  }

  get settings(): LabSettings {
    return this.report?.settings ?? LAB_DEFAULTS;
  }

  connect(send: (p: Partial<LabSettings>) => void): void {
    this.send = send;
    this.emit();
  }

  disconnect(): void {
    this.send = null;
    this.report = null;
    this.emit();
  }

  update(r: LabReport): void {
    this.report = r;
    this.emit();
  }

  set(p: Partial<LabSettings>): void {
    if (!this.send) return;
    this.send(p);
    // Show the change at once; the next report confirms it.
    if (this.report)
      this.report = {
        ...this.report,
        settings: { ...this.report.settings, ...p },
      };
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}
