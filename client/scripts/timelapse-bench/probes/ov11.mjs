#!/usr/bin/env node
/**
 * Проба ОВ11 техпроекта «Таймлапс сети» (aa432b2b): различимость блёклых
 * (неактуальных) точек при отдалении.
 *
 * Считает контраст (WCAG 2.x) и цветовое различие CIE76 ΔE для смеси цвета
 * блёклой точки с фоном холста на обеих темах клиента (`--bg`: тёмная
 * #0e1116, светлая #eef0f4) и сравнивает с активной палитрой из прототипа.
 * Порог для нетекстового UI — контраст ≥ 3:1; точки 2–3 px дополнительно
 * теряют контраст из-за сглаживания (эффективная непрозрачность < 1).
 *
 * Запуск: node client/scripts/timelapse-bench/probes/ov11.mjs
 */
const DARK = [14, 17, 22]; // --bg тёмной темы (#0e1116)
const LIGHT = [238, 240, 244]; // --bg светлой темы (#eef0f4)
const INACTIVE = [148, 163, 184]; // #94a3b8, slate-400 — блёклый в прототипе
const PALETTE = [
  [96, 165, 250],
  [52, 211, 153],
  [251, 191, 36],
  [248, 113, 113],
  [167, 139, 250],
  [244, 114, 182],
  [45, 212, 191],
];

const toLinear = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
const contrast = (a, b) => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const blend = (fg, alpha, bg) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
const hex = (rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

function toLab([r, g, b]) {
  const R = toLinear(r);
  const G = toLinear(g);
  const B = toLinear(b);
  const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const deltaE = (a, b) => {
  const A = toLab(a);
  const B = toLab(b);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
};
const r2 = (v) => Math.round(v * 100) / 100;

const ALPHAS = [0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 1];
const LIGHT_CANDIDATES = [
  ['#94a3b8 (slate-400)', INACTIVE],
  ['#64748b (slate-500)', [100, 116, 139]],
  ['#475569 (slate-600)', [71, 85, 105]],
];

const result = {
  backgrounds: { dark: hex(DARK), light: hex(LIGHT) },
  activePaletteContrast: PALETTE.map((c) => ({
    color: hex(c),
    dark: r2(contrast(c, DARK)),
    light: r2(contrast(c, LIGHT)),
  })),
  inactiveDark: [],
  inactiveLight: [],
};

for (const alpha of ALPHAS) {
  const color = blend(INACTIVE, alpha, DARK);
  result.inactiveDark.push({
    base: '#94a3b8',
    alpha,
    blended: hex(color),
    contrast: r2(contrast(color, DARK)),
    deltaEToBg: r2(deltaE(color, DARK)),
    deltaEToNearestActive: r2(Math.min(...PALETTE.map((p) => deltaE(color, p)))),
    passes3to1: contrast(color, DARK) >= 3,
  });
}

for (const [name, base] of LIGHT_CANDIDATES) {
  for (const alpha of ALPHAS) {
    const color = blend(base, alpha, LIGHT);
    result.inactiveLight.push({
      base: name,
      alpha,
      blended: hex(color),
      contrast: r2(contrast(color, LIGHT)),
      deltaEToBg: r2(deltaE(color, LIGHT)),
      deltaEToNearestActive: r2(Math.min(...PALETTE.map((p) => deltaE(color, p)))),
      passes3to1: contrast(color, LIGHT) >= 3,
    });
  }
}

const lines = [];
lines.push('ОВ11: блёклые точки — контраст на фоне холста (порог нетекстового UI 3:1)');
lines.push(`Тёмный фон ${hex(DARK)}, светлый фон ${hex(LIGHT)}`);
lines.push('\nАктивная палитра прототипа:');
lines.push('цвет      | контраст тёмн. | контраст светл.');
for (const row of result.activePaletteContrast) {
  lines.push(`${row.color} | ${String(row.dark).padEnd(14)} | ${row.light}`);
}
lines.push('\nТёмная тема: #94a3b8 с альфой поверх фона');
lines.push('alpha | смесь   | контраст | ΔE к фону | ΔE к активной | ≥3:1');
for (const row of result.inactiveDark) {
  lines.push(
    `${String(row.alpha).padEnd(5)} | ${row.blended} | ${String(row.contrast).padEnd(8)} | ${String(row.deltaEToBg).padEnd(9)} | ${String(row.deltaEToNearestActive).padEnd(13)} | ${row.passes3to1 ? 'да' : 'нет'}`,
  );
}
lines.push('\nСветлая тема: кандидаты базового цвета поверхности с альфой');
lines.push('база                 | alpha | смесь   | контраст | ΔE к фону | ≥3:1');
for (const row of result.inactiveLight) {
  lines.push(
    `${row.base.padEnd(20)} | ${String(row.alpha).padEnd(5)} | ${row.blended} | ${String(row.contrast).padEnd(8)} | ${String(row.deltaEToBg).padEnd(9)} | ${row.passes3to1 ? 'да' : 'нет'}`,
  );
}
process.stdout.write(`${lines.join('\n')}\n`);
