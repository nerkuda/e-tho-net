/* global document, performance */

/**
 * Проба ОВ2 техпроекта «Таймлапс сети» (aa432b2b): стоимость DOM-облачков с
 * иконками поверх холста при воспроизведении.
 *
 * В продуктовом клиенте облачко — DOM-элемент (фабрика `lib/thought-cloud.ts`),
 * а при отдалении мысль рисуется точкой на холсте. Вопрос: отключать ли иконки
 * в облачках во время воспроизведения ради скорости. Проба измеряет накладные
 * расходы слоя облачков с иконками при 60-Гц кадрах:
 *  - создание N облачков (с иконкой и без) и первый layout;
 *  - 3 с движения камеры: обновление transform каждого облачка (худший
 *    случай) против одного transform слоя-контейнера (камера целиком).
 *
 * Сцена: 1280×800, тёмное облачко 132×34 px с иконкой 16 px и названием.
 */
import { runFrameLoop, sleep, summarize } from '../lib/metrics.mjs';

const WIDTH = 1280;
const HEIGHT = 800;
const DURATION_MS = 3000;
const COUNTS = [100, 300, 600];

const STYLE_ID = 'ov2-probe-style';
const CSS = `
.ov2-layer { position: absolute; inset: 0; width: 1280px; height: 800px; transform-origin: 0 0; will-change: transform; }
.ov2-bubble { position: absolute; top: 0; left: 0; height: 34px; padding: 0 10px 0 6px; box-sizing: border-box;
  display: flex; align-items: center; gap: 6px; background: #1f2630; color: #e5e7eb;
  border: 1px solid #334155; border-radius: 8px; box-shadow: 0 1px 2px rgba(0,0,0,.35);
  font: 12px/1.2 system-ui, sans-serif; white-space: nowrap; will-change: transform; }
.ov2-icon { width: 16px; height: 16px; flex: none; display: block; }
.ov2-title { overflow: hidden; text-overflow: ellipsis; max-width: 96px; }
`;

const ICON_URI =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
      '<circle cx="8" cy="8" r="7" fill="#60a5fa"/><circle cx="8" cy="8" r="3" fill="#0e1116"/></svg>',
  );

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

function makeBubble(index, withIcon) {
  const el = document.createElement('div');
  el.className = 'ov2-bubble';
  if (withIcon) {
    const img = document.createElement('img');
    img.className = 'ov2-icon';
    img.alt = '';
    img.src = ICON_URI;
    el.appendChild(img);
  }
  const title = document.createElement('span');
  title.className = 'ov2-title';
  title.textContent = `Мысль №${index}`;
  el.appendChild(title);
  return el;
}

function layoutPosition(index, count) {
  // Размещаем облачка по сетке в пределах сцены; при N больше сетки — внахлёст.
  const cols = Math.max(1, Math.ceil(Math.sqrt(count * (WIDTH / HEIGHT))));
  const cellW = Math.min(148, WIDTH / Math.min(cols, Math.ceil(count / 4)));
  const rows = Math.ceil(count / cols);
  const cellH = Math.min(44, HEIGHT / Math.max(1, rows));
  const col = index % cols;
  const row = Math.floor(index / cols);
  return { x: 8 + col * cellW, y: 8 + row * cellH };
}

async function measureEmptyFrameLoop() {
  const intervals = [];
  let last = null;
  const loop = await runFrameLoop(DURATION_MS, (_frame, _elapsed, now) => {
    if (last !== null) intervals.push(now - last);
    last = now;
  });
  return {
    frames: loop.frames,
    fps: Math.round((loop.frames / (loop.durationMs / 1000)) * 10) / 10,
    frameIntervalMs: summarize(intervals),
  };
}

async function measureBubbles(stage, count, mode) {
  ensureStyle();
  const layer = document.createElement('div');
  layer.className = 'ov2-layer';
  const bubbles = [];
  for (let i = 0; i < count; i += 1) {
    const el = makeBubble(i, true);
    const pos = layoutPosition(i, count);
    el.dataset.x = String(pos.x);
    el.dataset.y = String(pos.y);
    if (mode === 'per-bubble') {
      el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
    } else {
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
    }
    layer.appendChild(el);
    bubbles.push(el);
  }
  stage.appendChild(layer);
  await sleep(60); // дать браузеру собрать layout/paint слоя

  const styleMs = [];
  const intervals = [];
  let last = null;
  const loop = await runFrameLoop(DURATION_MS, (_frame, elapsed, now) => {
    if (last !== null) intervals.push(now - last);
    last = now;
    const t0 = performance.now();
    const phase = elapsed / 1000;
    if (mode === 'per-bubble') {
      const dx = 60 * Math.sin(phase * 1.7);
      const dy = 30 * Math.cos(phase * 1.3);
      for (const el of bubbles) {
        const x = Number(el.dataset.x) + dx;
        const y = Number(el.dataset.y) + dy;
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }
    } else {
      const dx = 60 * Math.sin(phase * 1.7);
      const dy = 30 * Math.cos(phase * 1.3);
      layer.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
    styleMs.push(performance.now() - t0);
  });
  const layerRect = layer.getBoundingClientRect();
  layer.remove();
  return {
    count,
    mode,
    frames: loop.frames,
    fps: Math.round((loop.frames / (loop.durationMs / 1000)) * 10) / 10,
    frameIntervalMs: summarize(intervals),
    styleUpdateMs: summarize(styleMs),
    layerRendered: layerRect.width > 0,
  };
}

async function measureCreation(count, withIcon) {
  ensureStyle();
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-9999px;top:0;width:1280px;height:800px;';
  document.body.appendChild(host);
  const t0 = performance.now();
  const list = [];
  for (let i = 0; i < count; i += 1) list.push(makeBubble(i, withIcon));
  for (const el of list) host.appendChild(el);
  const tDetached = performance.now();
  host.getBoundingClientRect(); // форсируем layout
  const tLayout = performance.now();
  const imgCount = host.querySelectorAll('img').length;
  host.remove();
  return {
    count,
    withIcon,
    buildMs: Math.round((tDetached - t0) * 100) / 100,
    layoutMs: Math.round((tLayout - tDetached) * 100) / 100,
    totalMs: Math.round((tLayout - t0) * 100) / 100,
    images: imgCount,
  };
}

export async function runOv2Probe(result) {
  const probe = {
    description: 'ОВ2: DOM-облачка с иконками поверх холста 1280×800, 60-Гц кадры, 3 с панорамы камеры',
    baseline: await measureEmptyFrameLoop(),
    creation: [],
    perBubble: [],
    singleLayer: [],
  };
  for (const count of COUNTS) {
    probe.creation.push(await measureCreation(count, false));
    probe.creation.push(await measureCreation(count, true));
  }
  const stage = document.getElementById('stage');
  stage.innerHTML = '';
  stage.style.position = 'relative';
  for (const count of COUNTS) {
    probe.perBubble.push(await measureBubbles(stage, count, 'per-bubble'));
    await sleep(80);
  }
  for (const count of COUNTS) {
    probe.singleLayer.push(await measureBubbles(stage, count, 'single-layer'));
    await sleep(80);
  }
  result.probe = probe;
  return result;
}
