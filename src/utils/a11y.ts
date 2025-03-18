const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

interface TrapEntry {
  container: HTMLElement;
  previousFocus: HTMLElement | null;
  onEscape?: () => void;
}

const trapStack: TrapEntry[] = [];

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Tab') {
    document.body.classList.add('keyboard-nav');
  }

  if (!trapStack.length) return;
  const current = trapStack[trapStack.length - 1];
  if (!current || !document.body.contains(current.container)) return;

  if (e.key === 'Escape') {
    if (current.onEscape) {
      e.preventDefault();
      e.stopPropagation();
      current.onEscape();
      return;
    }
  }

  if (e.key === 'Tab') {
    const focusable = Array.from(
      current.container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    ).filter((el) => el.offsetParent !== null && !el.hasAttribute('disabled'));

    if (focusable.length === 0) {
      e.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first || !current.container.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last || !current.container.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }
}

export function trapFocus(container: HTMLElement, onEscape?: () => void): () => void {
  const previousFocus = (document.activeElement as HTMLElement) || null;
  const entry: TrapEntry = { container, previousFocus, onEscape };
  trapStack.push(entry);

  // Focus the first focusable element or the container itself
  requestAnimationFrame(() => {
    if (!document.body.contains(container)) return;
    const first = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    if (first) {
      first.focus();
    } else {
      if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
      container.focus();
    }
  });

  return () => {
    const idx = trapStack.indexOf(entry);
    if (idx !== -1) trapStack.splice(idx, 1);
    if (previousFocus && typeof previousFocus.focus === 'function' && document.body.contains(previousFocus)) {
      previousFocus.focus();
    }
  };
}

/** Installs global accessibility listeners and keyboard focus indicators. */
export function installA11y(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('mousedown', () => {
    document.body.classList.remove('keyboard-nav');
  });
}
