/**
 * The dashboard, in React with shadcn/ui. It keeps the vanilla dashboard's
 * contract (same options, same DashboardHandle), so the page and the AI
 * helper do not care which one is mounted.
 */
import { createRoot } from 'react-dom/client';
import type { DashboardHandle, SchedulerView } from '@frameslice/dashboard';
import './dash.css';
import { App } from './App';
import { DashStore, type DashOptions } from './store';

export type { DashOptions } from './store';

export function mountDashboard(container: HTMLElement, sched: SchedulerView, opts: DashOptions = {}): DashboardHandle {
  const store = new DashStore(sched, opts, container.ownerDocument);
  container.classList.add('fsx-host');
  const root = createRoot(container);
  root.render(<App store={store} />);
  return {
    workMsPerSecond: () => store.workMsPerSecond(),
    control: store.control,
    slot: store.slot,
    destroy() {
      store.destroy();
      root.unmount();
      container.classList.remove('fsx-host');
    },
  };
}
