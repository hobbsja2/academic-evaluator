// Brief flash after any enabled button-like control is clicked. The matching
// press-flash animation and the hover and pressed rules live at the end of styles.css.

const PRESSABLE_SELECTOR: string =
  'button, input[type="button"], input[type="submit"], input[type="reset"], input[type="file"], [role="button"], [role="tab"]';
// An attribute, not a class: React rewrites className on re-render (tabs do on the same click).
const FLASH_ATTRIBUTE: string = 'data-press-flash';
// Must match the press-flash animation length in styles.css.
const FLASH_DURATION_MS: number = 240;
const flashTimers: WeakMap<HTMLElement, number> = new WeakMap();
let installed: boolean = false;

function isEnabled(control: HTMLElement): boolean {
  return !control.matches(':disabled') && control.getAttribute('aria-disabled') !== 'true';
}

// A timer rather than animationend, which never fires under prefers-reduced-motion.
function flash(control: HTMLElement): void {
  window.clearTimeout(flashTimers.get(control));
  control.removeAttribute(FLASH_ATTRIBUTE);
  // Reading layout restarts the animation when the same control is clicked again quickly.
  void control.offsetWidth;
  control.setAttribute(FLASH_ATTRIBUTE, '');
  flashTimers.set(control, window.setTimeout(() => control.removeAttribute(FLASH_ATTRIBUTE), FLASH_DURATION_MS));
}

function handleClick(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return;
  const control: Element | null = event.target.closest(PRESSABLE_SELECTOR);
  if (control instanceof HTMLElement && isEnabled(control)) flash(control);
}

/**
 * Registers one capture-phase click listener on the document so every enabled button,
 * tab and file input flashes after it is clicked (Enter and Space included). Safe to call twice.
 */
export function installPressFeedback(): void {
  if (installed) return;
  installed = true;
  document.addEventListener('click', handleClick, true);
}
