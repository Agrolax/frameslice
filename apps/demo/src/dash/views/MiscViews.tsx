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
    <div className="grid max-w-[860px] gap-4">
      <H icon={Bot} aside="Reads the scheduler and can press its controls">
        Ask the helper
      </H>
      <div ref={host} />
    </div>
  );
}

export function AboutView() {
  const store = useDash();
  const about = store.opts.about;
  const cards = (about?.items ?? []).map(item => {
    const m = /^(.*?): (real|made up)\. (.*)$/.exec(item);
    return m ? { name: m[1]!, real: m[2] === 'real', text: m[3]! } : { name: '', real: true, text: item };
  });
  const group = (real: boolean, title: string) => (
    <section className="grid gap-4">
      <h3 className="font-display text-[18px] font-semibold tracking-[-0.01em]">{title}</h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2">
        {cards
          .filter(c => c.real === real)
          .map((c, i) => (
            <div key={i} className={'grid content-start gap-2 rounded-[4px] border p-4 ' + (real ? 'bg-card' : 'border-held/40 bg-held/10')}>
              {c.name && <span className="text-[15px] font-semibold">{c.name}</span>}
              <span className="text-[14px] leading-6 text-muted-foreground">{c.text}</span>
            </div>
          ))}
      </div>
    </section>
  );
  return (
    <div className="grid max-w-[1100px] gap-6">
      <H icon={Info}>{about?.title ?? 'About'}</H>
      {group(true, 'Real work the scheduler runs')}
      {group(false, 'Made up for the demo')}
    </div>
  );
}
