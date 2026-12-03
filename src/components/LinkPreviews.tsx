'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { pageHref } from '@/lib/page-hrefs';
import type { LinkPreview } from '@/server/link-preview';

/** The links that get a preview: those in what people wrote, and in its References. */
const LINKS = '.md a[href], #references a[href]';
/** How long the pointer rests on a link before its preview shows, and how long it may be away before it goes. */
const SHOW_DELAY = 400;
const HIDE_DELAY = 250;
const GAP = 6;
const MARGIN = 16;

const TONE = { up: 'text-up', down: 'text-down', ink: 'text-ink' } as const;

/** The previews asked for so far, by short id, shared by every link on the page. */
const previews = new Map<number, Promise<LinkPreview | null>>();

function fetchPreview(shortId: number): Promise<LinkPreview | null> {
  let preview = previews.get(shortId);
  if (!preview) {
    preview = fetch(`/preview/${shortId}.json`)
      .then((res) => (res.ok ? (res.json() as Promise<LinkPreview>) : null))
      .catch(() => null);
    previews.set(shortId, preview);
  }
  return preview;
}

/** The line box of a link nearest `y`: a link broken over two lines has a box on each. */
function lineBox(link: Element, y: number | null): DOMRect {
  const boxes = [...link.getClientRects()];
  if (y === null || boxes.length < 2) return boxes[0] ?? link.getBoundingClientRect();
  return boxes.reduce((best, box) =>
    Math.abs((box.top + box.bottom) / 2 - y) < Math.abs((best.top + best.bottom) / 2 - y) ? box : best,
  );
}

/**
 * A card previewing the page a link here leads to, when the pointer rests on it or it is focused, as Wikipedia's page
 * previews: its kind and venue, its title, its authors and the start of its abstract (`/preview/<n>.json`). One card
 * for the whole page, a manual popover placed under the link (above it when there's no room below). Not on touch,
 * where a tap follows the link. `shortIds` names what each link in the sections leads to (`server/references.ts`);
 * any other link is a preview only when it is a short address (`/s/<n>`).
 */
export function LinkPreviews({ shortIds }: { shortIds: Record<string, number> }) {
  const id = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<LinkPreview | null>(null);
  const place = useRef<{ link: Element; y: number | null } | null>(null);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    let current: HTMLAnchorElement | null = null;
    let pending: HTMLAnchorElement | null = null;
    let showTimer: ReturnType<typeof setTimeout> | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const isOpen = () => card.matches(':popover-open');

    const shortIdOf = (link: HTMLAnchorElement): number | null => {
      const href = link.getAttribute('href') ?? '';
      if (href in shortIds) return shortIds[href];
      const target = pageHref(href, location.origin);
      return target && 'shortId' in target ? target.shortId : null;
    };

    const hide = () => {
      pending = null;
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      if (current?.getAttribute('aria-describedby') === id) current.removeAttribute('aria-describedby');
      current = null;
      if (isOpen()) card.hidePopover();
    };

    const show = (link: HTMLAnchorElement, y: number | null) => {
      clearTimeout(hideTimer);
      if (link === current || link === pending) return;
      clearTimeout(showTimer);
      const shortId = shortIdOf(link);
      if (shortId === null) return;
      pending = link;
      // Moving from one link to the next while a card is open shows the next at once.
      showTimer = setTimeout(
        async () => {
          const preview = await fetchPreview(shortId);
          if (pending !== link) return;
          pending = null;
          if (!preview || !link.isConnected) return;
          if (current && current !== link && current.getAttribute('aria-describedby') === id) {
            current.removeAttribute('aria-describedby');
          }
          current = link;
          if (!link.hasAttribute('aria-describedby')) link.setAttribute('aria-describedby', id);
          place.current = { link, y };
          setShown(preview);
          if (!isOpen()) card.showPopover();
        },
        isOpen() ? 0 : SHOW_DELAY,
      );
    };

    const scheduleHide = () => {
      pending = null;
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, HIDE_DELAY);
    };

    const linkOf = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLAnchorElement>(LINKS) : null;

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (card.contains(e.target as Node)) return clearTimeout(hideTimer);
      const link = linkOf(e.target);
      if (link) show(link, e.clientY);
    };
    const onOut = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const from = card.contains(e.target as Node) ? card : linkOf(e.target);
      if (!from || (e.relatedTarget instanceof Node && from.contains(e.relatedTarget))) return;
      scheduleHide();
    };
    const onFocusIn = (e: FocusEvent) => {
      const link = linkOf(e.target);
      if (link && link.matches(':focus-visible')) show(link, null);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (linkOf(e.target)) scheduleHide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && current) hide();
    };

    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerout', onOut);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', hide);
    window.addEventListener('scroll', hide, { passive: true });
    window.addEventListener('resize', hide);
    return () => {
      hide();
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', hide);
      window.removeEventListener('scroll', hide);
      window.removeEventListener('resize', hide);
    };
  }, [id, shortIds]);

  // Placed once its content is in, so its height is known: under the link, else above it, inside the window.
  useEffect(() => {
    const card = cardRef.current;
    const at = place.current;
    if (!card || !at || !shown) return;
    const box = lineBox(at.link, at.y);
    const { offsetWidth: width, offsetHeight: height } = card;
    const left = Math.max(MARGIN, Math.min(box.left, innerWidth - width - MARGIN));
    const below = box.bottom + GAP;
    const top = below + height <= innerHeight - MARGIN ? below : Math.max(MARGIN, box.top - GAP - height);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }, [shown]);

  const p = shown;
  const authors = p && (p.authors.length > 3 ? `${p.authors.slice(0, 3).join(', ')} et al.` : p.authors.join(', '));
  return (
    <div
      ref={cardRef}
      id={id}
      popover="manual"
      role="tooltip"
      className="link-preview w-[min(400px,calc(100vw-32px))] border border-frame bg-card p-3.5 text-left font-sans text-sm text-ink shadow-sm"
    >
      {p && (
        <>
          <p className="text-xs text-faint">
            {/* A paper's status names its venue, so it stands for the venue line. */}
            {p.kindTitle}
            {p.status ? (
              <>
                {' · '}
                <span className={TONE[p.status.tone]}>{p.status.text}</span>
              </>
            ) : (
              p.about && ` · ${p.about}`
            )}
          </p>
          <p className="mt-1 font-serif text-[16px] leading-snug">{p.name}</p>
          {authors && <p className="mt-1 text-xs text-muted">{authors}</p>}
          {p.excerpt && <p className="mt-2 font-serif text-[13px] leading-normal text-subtle">{p.excerpt}</p>}
        </>
      )}
    </div>
  );
}
