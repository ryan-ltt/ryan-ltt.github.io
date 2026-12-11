// Toasts (SPEC §9: contract events, M4 stage 6): short notes at the bottom centre that fade after a few seconds;
// at most three at once, the oldest leaving first. A click runs the toast's action (open its contract). Everything
// toasted is also kept in the news list (Contracts → Standing).

const LIFE_MS = 6500;
const MAX = 3;

export class Toasts {
  constructor(el) {
    this.el = el;
  }

  // {text, tone: 'info' | 'good' | 'warn' | 'bad', extra (small text on the right), onClick}
  show({ text, tone = 'info', extra = '', onClick = null }) {
    const t = document.createElement(onClick ? 'button' : 'div');
    t.className = `toast ${tone}`;
    t.innerHTML = `<span></span>${extra ? `<b>${extra}</b>` : ''}`;
    t.firstChild.textContent = text;
    if (onClick) t.onclick = () => { onClick(); this.drop(t); };
    this.el.append(t);
    while (this.el.children.length > MAX) this.el.firstChild.remove();
    requestAnimationFrame(() => t.classList.add('in'));
    t.timer = setTimeout(() => this.drop(t), LIFE_MS);
    t.onmouseenter = () => clearTimeout(t.timer);
    t.onmouseleave = () => { t.timer = setTimeout(() => this.drop(t), LIFE_MS / 2); };
  }

  drop(t) {
    clearTimeout(t.timer);
    t.classList.remove('in');
    setTimeout(() => t.remove(), 250);
  }
}
