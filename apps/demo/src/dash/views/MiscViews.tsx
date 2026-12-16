import { useEffect, useRef } from 'react';
import { Bot, Info } from 'lucide-react';
import { H, useDash } from '../bits';

/** The AI helper keeps its own DOM (and its chat) in a node the store owns. */
export function HelperView() {
  const store = useDash();
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    el.append(store.slot);
    return () => store.slot.remove();
  }, [store]);
  return (
    <div className="grid max-w-[860px] gap-3">
      <H icon={Bot} aside="It reads the scheduler’s numbers and can press the controls for you">
        Ask the helper
      </H>
      <div ref={host} />
    </div>
  );
}

export function AboutView() {
  const store = useDash();
  const about = store.opts.about;
  return (
    <div className="grid max-w-[780px] gap-4">
      <H icon={Info}>{about?.title ?? 'About'}</H>
      {about && (
        <ul className="grid gap-2 text-[15px] leading-relaxed">
          {about.items.map((item, i) => (
            <li key={i} className="flex gap-2.5">
              <span aria-hidden className="mt-[10px] size-1.5 shrink-0 rounded-full bg-pine" />
              {item}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[14px] text-muted-foreground">
        The older single-column dashboard is still here: add <code className="rounded bg-muted px-1">?classic</code> to the address.
      </p>
    </div>
  );
}
