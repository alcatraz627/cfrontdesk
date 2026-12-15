// Common Animation Kit (motion.js)
// Lightweight imperative helpers complementing motion.css:
//   - Motion.reduced()          check prefers-reduced-motion or [data-motion="off"]
//   - Motion.spotlight(el)      pointer-tracked surface radial sheen (--m-glow-x/y)
//   - Motion.ripple(el, ev)     tactile click/tap ripple on action controls
//   - Motion.flipTab(host, oldRect, newEl)  FLIP glide for active tabs / underline
//   - Motion.pulse(el, cls)     one-shot class trigger (re-armable on next frame)
//   - Motion.stagger(nodes)     sets --m-i stagger index on list/lane items

(function (global) {
  'use strict';

  const reduceMQ = global.matchMedia('(prefers-reduced-motion: reduce)');

  const Motion = {
    reduced() {
      return reduceMQ.matches || document.documentElement.dataset.motion === 'off';
    },

    setEnabled(on) {
      document.documentElement.dataset.motion = on ? 'on' : 'off';
    },

    spotlight(el) {
      if (!el || el.dataset.mSpotBound) return;
      el.dataset.mSpotBound = '1';
      el.classList.add('m-spotlight');
      let raf = 0;
      let px = 50;
      let py = 50;
      const paint = () => {
        raf = 0;
        el.style.setProperty('--m-glow-x', px.toFixed(1) + '%');
        el.style.setProperty('--m-glow-y', py.toFixed(1) + '%');
      };
      el.addEventListener('pointermove', (e) => {
        if (Motion.reduced() || e.pointerType === 'touch') return;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        px = ((e.clientX - r.left) / r.width) * 100;
        py = ((e.clientY - r.top) / r.height) * 100;
        if (!raf) raf = requestAnimationFrame(paint);
      }, { passive: true });
    },

    ripple(el, ev) {
      if (!el || Motion.reduced()) return;
      el.classList.add('m-ripple-host');
      const r = el.getBoundingClientRect();
      const size = Math.max(r.width, r.height) * 1.15;
      const x = ev && ev.clientX ? ev.clientX - r.left : r.width / 2;
      const y = ev && ev.clientY ? ev.clientY - r.top : r.height / 2;
      const dot = document.createElement('span');
      dot.className = 'm-ripple';
      dot.style.width = size + 'px';
      dot.style.height = size + 'px';
      dot.style.left = x + 'px';
      dot.style.top = y + 'px';
      el.appendChild(dot);
      dot.addEventListener('animationend', () => dot.remove(), { once: true });
    },

    pulse(el, cls, ms) {
      if (!el || Motion.reduced()) return;
      el.classList.remove(cls);
      void el.offsetWidth;
      el.classList.add(cls);
      const clean = () => el.classList.remove(cls);
      el.addEventListener('animationend', clean, { once: true });
      if (ms) setTimeout(clean, ms);
    },

    stagger(nodes, cls) {
      if (Motion.reduced()) return;
      nodes.forEach((n, i) => {
        if (!n || !n.style) return;
        n.style.setProperty('--m-i', String(i));
        if (cls) n.classList.add(cls);
      });
    },

    // Subtle settle on active tab (never scales text horizontally)
    flipTab(prevRect, nextEl) {
      if (!prevRect || !nextEl || Motion.reduced()) return;
      const nextRect = nextEl.getBoundingClientRect();
      if (!nextRect.width) return;
      const dx = Math.max(-28, Math.min(28, (prevRect.left - nextRect.left) * 0.25));
      if (Math.abs(dx) < 1) return;
      nextEl.animate(
        [
          { opacity: 0.7, transform: 'translateX(' + dx + 'px)' },
          { opacity: 1, transform: 'translateX(0)' },
        ],
        { duration: 160, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
      );
    },
  };

  // Global lightweight press-ripple delegation for buttons with [data-ripple] or primary actions
  document.addEventListener('pointerdown', (e) => {
    const t = e.target instanceof Element ? e.target.closest('.fd-send, .fd-act-done, .fd-hint-apply, .fd-kind, .fd-triage-pill') : null;
    if (t && !t.disabled) Motion.ripple(t, e);
  }, { passive: true });

  global.Motion = Motion;
})(window);
