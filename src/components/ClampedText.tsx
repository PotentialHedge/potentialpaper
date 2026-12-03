'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ui } from '@/components/ui';

/**
 * Text cut to six lines, with "Show more" under it when it runs longer. Without script, or until it has measured,
 * only the cut shows.
 */
export function ClampedText({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={className}>
      <div ref={ref} className={open ? '' : 'max-h-[6lh] overflow-hidden'}>
        {children}
      </div>
      {long && !open && (
        <button
          type="button"
          className={`${ui.linkBtn} mt-1 font-sans text-sm underline`}
          onClick={() => setOpen(true)}
        >
          Show more
        </button>
      )}
    </div>
  );
}
