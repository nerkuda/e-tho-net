/* global document, performance, requestAnimationFrame */

/** Следующий кадр (через ограничитель rAF стенда — 60 Гц). */
export function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Квантиль по уже отсортированному массиву. */
function quantileSorted(sorted, q) {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (base + 1 < sorted.length) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

/** Сводка по массиву чисел: count/avg/min/p50/p95/p99/max. */
export function summarize(values) {
  if (!values || values.length === 0) {
    return { count: 0, avg: null, min: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  const round = (v) => (v === null ? null : Math.round(v * 100) / 100);
  return {
    count: sorted.length,
    avg: round(sum / sorted.length),
    min: round(sorted[0]),
    p50: round(quantileSorted(sorted, 0.5)),
    p95: round(quantileSorted(sorted, 0.95)),
    p99: round(quantileSorted(sorted, 0.99)),
    max: round(sorted[sorted.length - 1]),
  };
}

/** Базовый потолок rAF на текущем дисплее (до установки ограничителя 60 Гц). */
export function measureDisplayCeiling(durationMs = 1500) {
  return new Promise((resolve) => {
    const intervals = [];
    let frames = 0;
    let start = null;
    let last = null;
    const tick = (ts) => {
      if (start === null) {
        start = ts;
        last = ts;
        frames = 1;
        requestAnimationFrame(tick);
        return;
      }
      frames += 1;
      intervals.push(ts - last);
      last = ts;
      if (ts - start >= durationMs) {
        const elapsed = ts - start;
        resolve({
          frames,
          durationMs: Math.round(elapsed * 10) / 10,
          fps: Math.round(((frames - 1) * 1000 / elapsed) * 10) / 10,
          intervalMs: summarize(intervals.slice(1)),
        });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** Информация о WebGL2-контексте стенда (GPU/software и поддерживаемые расширения). */
export function probeWebGL() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const gl = canvas.getContext('webgl2');
  if (!gl) return { webgl2: false };
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const ext = (name) => Boolean(gl.getExtension(name));
  const info = {
    webgl2: true,
    vendor: gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
    renderer: gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    version: gl.getParameter(gl.VERSION),
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    maxPointSize: Array.from(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) || []),
    extensions: {
      OES_texture_float: ext('OES_texture_float'),
      EXT_color_buffer_float: ext('EXT_color_buffer_float'),
      EXT_float_blend: ext('EXT_float_blend'),
      OES_texture_half_float: ext('OES_texture_half_float'),
    },
  };
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return info;
}

/**
 * Сборщик кадров движка: каждая запись — [начало, конец] отрисовки одного
 * кадра (мс от performance.now()). Из него выводятся fps, интервалы и время
 * отрисовки.
 */
export class FrameRecorder {
  constructor() {
    this.frames = [];
  }

  reset() {
    this.frames = [];
    return this;
  }

  record(start, end) {
    this.frames.push({ start, end });
  }

  /** Статистика за окно замера [windowStart, windowEnd] (или по всей записи). */
  stats(windowStart = null, windowEnd = null) {
    const frames = this.frames.filter(
      (f) => (windowStart === null || f.start >= windowStart) && (windowEnd === null || f.start <= windowEnd),
    );
    if (frames.length === 0) {
      return {
        frames: 0,
        fps: 0,
        frameIntervalMs: summarize([]),
        renderMs: summarize([]),
      };
    }
    const intervals = [];
    for (let i = 1; i < frames.length; i += 1) intervals.push(frames[i].start - frames[i - 1].start);
    const durations = frames.map((f) => f.end - f.start);
    const first = windowStart !== null ? windowStart : frames[0].start;
    const last = windowEnd !== null ? windowEnd : frames[frames.length - 1].start;
    const spanSec = Math.max((last - first) / 1000, 1e-6);
    return {
      frames: frames.length,
      fps: Math.round((frames.length / spanSec) * 10) / 10,
      frameIntervalMs: summarize(intervals),
      renderMs: summarize(durations),
    };
  }
}

/**
 * Цикл кадров стенда на заданное время: onFrame вызывается раз в кадр
 * (rAF ограничен 60 Гц), с номером кадра и временем от старта.
 */
export function runFrameLoop(durationMs, onFrame) {
  return new Promise((resolve) => {
    const start = performance.now();
    let frame = 0;
    const tick = () => {
      const now = performance.now();
      const elapsed = now - start;
      if (elapsed >= durationMs) {
        resolve({ durationMs: elapsed, frames: frame });
        return;
      }
      frame += 1;
      try {
        onFrame(frame, elapsed, now);
      } catch (err) {
        resolve({ durationMs: elapsed, frames: frame, error: err instanceof Error ? err.message : String(err) });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
