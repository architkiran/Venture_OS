/*
  Motion, kept deliberately small.

  Animation here answers something a person did: a page arrived, a dialog opened, a figure changed.
  Cards are the exception, and only on arrival: when a page is a set of raised surfaces, lifting them
  in quick sequence says how many there are before any of them is read. 26ms apart and capped, so it
  reads as one movement rather than a queue.

  The engine is Motion (motion.dev), which is Framer Motion's animation engine without React. It is
  vendored into public/vendor/ because the content security policy allows scripts from this origin only.
*/
import { animate, stagger } from './vendor/motion.js';

export const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const EASE = [0.2, 0, 0.1, 1];
const SPRING = { type: 'spring', stiffness: 420, damping: 36, mass: 0.9 };

const VARIANTS = {
  // A page arriving: the column rises once, as a whole. Not each card in turn.
  page: { from: { opacity: 0, y: 6 }, to: { opacity: 1, y: 0 }, options: { duration: 0.22, ease: EASE } },
  modal: { from: { opacity: 0, scale: 0.985, y: -4 }, to: { opacity: 1, scale: 1, y: 0 }, options: SPRING },
  toast: { from: { opacity: 0, y: 8 }, to: { opacity: 1, y: 0 }, options: { duration: 0.18, ease: EASE } },
};

export function enter(el, variant = 'page') {
  if (!el || reduced()) return;
  const v = VARIANTS[variant] ?? VARIANTS.page;
  animate(el, { ...v.from }, { duration: 0 });
  animate(el, v.to, v.options);
}

export function leave(el, done) {
  if (!el) { done?.(); return; }
  if (reduced()) { el.remove(); done?.(); return; }
  animate(el, { opacity: 0, y: 4 }, { duration: 0.12, ease: EASE }).finished.then(() => { el.remove(); done?.(); });
}

/**
 * Cards lift onto the page in sequence. Only the first screenful is staggered, and only the
 * outermost cards, so a page of nested surfaces still arrives as one gesture.
 */
export function liftCards(container) {
  if (!container || reduced()) return;
  const cards = [...container.querySelectorAll('.card, .figure')]
    .filter((c) => !c.parentElement.closest('.card'))
    .slice(0, 10);
  if (cards.length < 2) return;
  animate(
    cards,
    { opacity: [0, 1], y: [10, 0] },
    { duration: 0.32, delay: stagger(0.026), ease: [0.22, 0.61, 0.36, 1] },
  );
}

/** Rows of a long table settle in sequence, which shows how much arrived. Capped so it never drags. */
export function settleRows(container) {
  if (!container || reduced()) return;
  const rows = [...container.querySelectorAll('tbody tr')].slice(0, 12);
  if (rows.length < 3) return;
  animate(rows, { opacity: [0, 1] }, { duration: 0.18, delay: stagger(0.018), ease: EASE });
}

/**
 * The navigation's active marker is one rule that travels, rather than a marker per item.
 * It is the shared-element idea at its smallest useful size.
 */
export function moveMarker(marker, target) {
  if (!marker || !target) return;
  const box = target.getBoundingClientRect();
  const parent = marker.parentElement.getBoundingClientRect();
  const y = box.top - parent.top + (box.height - 18) / 2;
  if (reduced() || marker.dataset.placed !== '1') {
    marker.style.transform = `translateY(${y}px)`;
    marker.style.opacity = '1';
    marker.dataset.placed = '1';
    return;
  }
  animate(marker, { transform: `translateY(${y}px)` }, SPRING);
}

/**
 * A figure that changed since the last refresh is worth noticing. The old value leaves upward and the
 * new one arrives from below, so the eye is told which number moved rather than left to compare.
 */
export function replaceValue(el, next) {
  if (!el || el.textContent === next) return;
  if (reduced()) { el.textContent = next; return; }
  animate(el, { opacity: [1, 0], y: [0, -6] }, { duration: 0.12, ease: EASE }).finished.then(() => {
    el.textContent = next;
    animate(el, { opacity: [0, 1], y: [6, 0] }, { duration: 0.18, ease: EASE });
  });
}

/** Opening a details element: the panel unrolls instead of snapping. */
export function wireDisclosure(root) {
  if (reduced()) return;
  for (const d of root.querySelectorAll('details')) {
    if (d.dataset.wired) continue;
    d.dataset.wired = '1';
    d.addEventListener('toggle', () => {
      const panel = [...d.children].find((c) => c.tagName !== 'SUMMARY');
      if (!panel || !d.open) return;
      animate(panel, { opacity: [0, 1], y: [-4, 0] }, { duration: 0.16, ease: EASE });
    });
  }
}
