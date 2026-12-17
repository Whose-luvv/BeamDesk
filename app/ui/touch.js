// Touch control for phones and tablets. The screen works like a laptop trackpad:
//   one finger moves the pointer, tap clicks, double tap and hold drags,
//   two-finger tap or long press right-clicks, two fingers scroll, pinch zooms.
const SOFT = [['Esc', 'Escape'], ['Tab', 'Tab'], ['Ctrl', 'ControlLeft', 1], ['Alt', 'AltLeft', 1], ['Shift', 'ShiftLeft', 1], ['Win', 'MetaLeft', 1], ['←', 'ArrowLeft'], ['↑', 'ArrowUp'], ['↓', 'ArrowDown'], ['→', 'ArrowRight'], ['Del', 'Delete'], ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp'], ['PgDn', 'PageDown']];

export function setupTouch({ stage, view, canControl, mayControl, softkeys, softInput, keyboardButton, move, button, wheel, key, text, setView }) {
  const fingers = new Map();
  let px = 0.5; let py = 0.5; // the remote pointer, 0..1
  let start = 0; let travelled = 0; let most = 0; let lastTap = 0; let dragging = false; let gesture = null; let hold = null;
  const click = (b) => { button(b, 1, px, py); button(b, 0, px, py); };
  const spread = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    e.preventDefault();
    keyboardButton.hidden = !mayControl();
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (e.isTrusted) stage.setPointerCapture(e.pointerId);
    most = Math.max(most, fingers.size);
    clearTimeout(hold);
    if (fingers.size === 1) {
      start = performance.now(); travelled = 0; most = 1;
      if (start - lastTap < 300 && canControl()) { dragging = true; button(0, 1, px, py); } else hold = setTimeout(() => { if (travelled < 10 && canControl()) { click(2); navigator.vibrate?.(15); start = -Infinity; } }, 550);
    } else if (fingers.size === 2) gesture = { ...spread(), kind: null, scale: view.scale };
  });
  stage.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    const dx = e.clientX - f.x; const dy = e.clientY - f.y;
    f.x = e.clientX; f.y = e.clientY; travelled += Math.hypot(dx, dy);
    if (fingers.size === 1 && most === 1) {
      if (!canControl() || travelled < 4) return;
      const fast = 1 + Math.min(2, Math.hypot(dx, dy) / 12); // quick strokes reach further
      px = Math.min(1, Math.max(0, px + (dx * fast) / view.width)); py = Math.min(1, Math.max(0, py + (dy * fast) / view.height));
      move(px, py); view.reveal(px, py);
    } else if (fingers.size === 2 && gesture) {
      const now = spread();
      if (!gesture.kind) {
        if (Math.abs(now.d - gesture.d) > 24) gesture.kind = 'zoom';
        else if (Math.hypot(now.x - gesture.x, now.y - gesture.y) > 12) gesture.kind = 'scroll';
        else return;
      }
      if (gesture.kind === 'zoom') setView(Math.min(5, Math.max(0.2, (gesture.scale * now.d) / gesture.d)));
      else if (canControl()) wheel((gesture.x - now.x) * 2, (gesture.y - now.y) * 2, px, py);
      if (gesture.kind === 'scroll') Object.assign(gesture, { x: now.x, y: now.y });
    }
  });
  const end = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    clearTimeout(hold);
    if (fingers.size) return;
    const quick = performance.now() - start < 300 && travelled < 12;
    if (dragging) { dragging = false; button(0, 0, px, py); if (quick) click(0); lastTap = 0; } else if (quick && canControl() && e.type === 'pointerup') {
      if (most === 1) { click(0); lastTap = performance.now(); } else if (most === 2 && !gesture?.kind) click(2);
    }
    gesture = null;
  };
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);

  // --- on-screen keyboard ---
  const sticky = new Map();
  const releaseSticky = () => { for (const [code, b] of sticky) { key(code, 0); b.setAttribute('aria-pressed', 'false'); } sticky.clear(); };
  const tap = (code) => { key(code, 1); key(code, 0); releaseSticky(); };
  for (const [label, code, mod] of SOFT) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps the keyboard open
    b.onclick = () => {
      if (!canControl()) return;
      if (!mod) { tap(code); return; }
      if (sticky.has(code)) { key(code, 0); sticky.delete(code); b.setAttribute('aria-pressed', 'false'); } else { key(code, 1); sticky.set(code, b); b.setAttribute('aria-pressed', 'true'); }
    };
    softkeys.append(b);
  }
  const setKeyboard = (open) => {
    if (open === !softkeys.hidden) return;
    softkeys.hidden = !open; keyboardButton.setAttribute('aria-pressed', String(open));
    if (open) { softInput.value = ' '; softInput.focus(); } else { releaseSticky(); softInput.blur(); }
  };
  keyboardButton.onclick = () => setKeyboard(softkeys.hidden);
  // The phone's own keyboard often has no key to close it: this arrow does.
  const down = document.createElement('button');
  down.className = 'down'; down.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9l7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  down.setAttribute('aria-label', 'Hide the keyboard'); down.title = 'Hide the keyboard';
  down.addEventListener('pointerdown', (e) => e.preventDefault());
  down.onclick = () => setKeyboard(false);
  softkeys.prepend(down);
  // Phones report text, not keys. One character always stays in the field so
  // that Backspace has something to delete.
  let composing = false;
  softInput.addEventListener('compositionstart', () => { composing = true; });
  softInput.addEventListener('compositionend', (e) => { composing = false; if (e.data && canControl()) text(e.data); softInput.value = ' '; });
  softInput.addEventListener('beforeinput', (e) => {
    if (composing || e.isComposing || !canControl()) return;
    if (e.inputType.startsWith('delete')) tap('Backspace');
    else if (e.inputType === 'insertLineBreak' || e.data === '\n') tap('Enter');
    else if (e.data) {
      const code = /^[a-z]$/i.test(e.data) ? `Key${e.data.toUpperCase()}` : /^\d$/.test(e.data) ? `Digit${e.data}` : null;
      if (sticky.size && code) tap(code); else text(e.data);
    }
    e.preventDefault();
  });
  return { setKeyboard };
}
