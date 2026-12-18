import type { ShellPrefs } from '../../shared/types';

export function applyAppearance(prefs: ShellPrefs) {
  const root = document.documentElement;
  root.dataset.density = prefs.density;
  root.dataset.accent = prefs.accent;
  root.dataset.motion = prefs.reduceMotion ? 'reduced' : 'normal';
  root.dataset.glass = String(prefs.glass);
  root.style.setProperty('--ui-scale', String(prefs.scale / 100));
}
