/* global performance */

/**
 * Адаптер кандидата «sigma.js v4 + graphology»:
 *  - граф — graphology (строковые ключи, атрибуты x/y/size/color);
 *  - рендер — sigma v4 (WebGL2, подписи отключены: 30 000 точек — режим «туманность»);
 *  - физика — graphology-layout-forceatlas2/worker (CPU, Barnes–Hut, веб-воркер).
 *
 * Кадры стенд ведёт сам (как и для остальных кандидатов): scheduleRender
 * sigma отключён, раз в кадр вызывается sigma.render(). Это позволяет мерить
 * одинаково «отрисованные кадры» и не смешивать их с внутренним планировщиком.
 *
 * Интеграционная деталь: штатный воркер FA2 обновляет позиции через
 * graph.updateEachNodeAttributes без hints, из-за чего sigma v4 не узнаёт,
 * что изменились только x/y, и пересобирает все узлы на каждом тике. Обёртка
 * добавляет hints { attributes: ['x', 'y'] } — sigma идёт быстрым путём
 * moveNodes. Без неё стоимость тика на порядок выше (отмечено в отчёте).
 */
import Graph from 'graphology';
import Sigma from 'sigma';
import FA2Layout from 'graphology-layout-forceatlas2/worker';
import { inferSettings } from 'graphology-layout-forceatlas2';
import { nodeCssColor } from '../dataset.mjs';
import { FrameRecorder, nextFrame, runFrameLoop, summarize } from '../lib/metrics.mjs';

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

function createGraphWithHint(graph) {
  // Подсказка sigma, что обновились только координаты (см. шапку файла).
  const origUpdateEach = graph.updateEachNodeAttributes.bind(graph);
  graph.updateEachNodeAttributes = (updater, hints) =>
    origUpdateEach(updater, hints && hints.attributes ? hints : { attributes: ['x', 'y'] });
  return graph;
}

export class SigmaAdapter {
  constructor({ container, data, options }) {
    this.container = container;
    this.data = data;
    this.options = options;
    this.recorder = new FrameRecorder();
    this.graph = null;
    this.sigma = null;
    this.layout = null;
    this.tickCount = 0;
    this.firstTickMs = null;
    this.layoutStarted = false;
    this.fa2Settings = { ...inferSettings(data.nodeCount), barnesHutOptimize: true };
  }

  sigmaSettings() {
    return {
      renderLabels: false,
      renderEdgeLabels: false,
      enableEdgeEvents: false,
      hideEdgesOnMove: false,
      stagePadding: 0,
      minEdgeThickness: 1,
      autoRescale: true,
      autoRescaleContent: 'positions',
    };
  }

  nodeAttrs(i) {
    const d = this.data;
    const px = d.positions[i * 2];
    const py = d.positions[i * 2 + 1];
    return {
      x: (px - 0.5) * 2000,
      y: (py - 0.5) * 2000,
      size: 4,
      color: nodeCssColor(d, i, this.options.inactiveAlpha),
    };
  }

  /** Подключить sigma к графу: обёртка рендера, отключение авто-планировщика, тики FA2. */
  attachSigma() {
    const sigma = new Sigma(this.graph, this.container, this.sigmaSettings());
    this.sigma = sigma;
    const origRender = sigma.render.bind(sigma);
    sigma.render = (...args) => {
      const t0 = performance.now();
      const res = origRender(...args);
      const t1 = performance.now();
      this.recorder.record(t0, t1);
      return res;
    };
    // Кадры ведёт стенд: отключаем собственный rAF-планировщик sigma.
    sigma.scheduleRender = () => sigma;
    this.graph.on('eachNodeAttributesUpdated', () => {
      if (this.firstTickMs === null && this.layoutStarted) {
        this.firstTickMs = performance.now() - this.tickPhaseStart;
      }
      this.tickCount += 1;
    });
    return sigma;
  }

  attachLayout() {
    this.layout = new FA2Layout(this.graph, { settings: this.fa2Settings });
    return this.layout;
  }

  async openFull() {
    const d = this.data;
    const tStart = performance.now();
    this.graph = createGraphWithHint(new Graph({ multi: false, type: 'mixed', allowSelfLoops: false }));

    const tBuild = performance.now();
    for (let i = 0; i < d.nodeCount; i += 1) this.graph.addNode(i, this.nodeAttrs(i));
    for (let e = 0; e < d.edgeCount; e += 1) {
      this.graph.addEdge(d.edgeSource[e], d.edgeTarget[e]);
    }
    const buildMs = performance.now() - tBuild;

    const tSigma = performance.now();
    this.attachSigma();
    const rendererInitMs = performance.now() - tSigma;

    return {
      totalMs: round(performance.now() - tStart),
      buildMs: round(buildMs),
      rendererInitMs: round(rendererInitMs),
      notes: ['open: конструктор Sigma сам выполняет полный refresh + первый рендер'],
    };
  }

  async measureInitialLayout({ maxMs }) {
    if (!this.layout) this.attachLayout();
    this.recorder.reset();
    this.tickCount = 0;
    this.firstTickMs = null;
    this.layoutStarted = false;
    const start = performance.now();
    this.tickPhaseStart = start;
    this.layout.start();
    this.layoutStarted = true;
    while (performance.now() - start < maxMs) {
      await nextFrame();
      this.sigma.render();
    }
    const elapsedMs = performance.now() - start;
    this.layout.stop();
    const ticks = this.tickCount;
    const frameStats = this.recorder.stats(start, performance.now());
    return {
      maxMs,
      elapsedMs: round(elapsedMs),
      ticks,
      firstTickMs: round(this.firstTickMs),
      msPerTick: ticks > 0 ? round(elapsedMs / ticks) : null,
      converged: null,
      progress: null,
      renderFps: frameStats.fps,
      notes: ['FA2 не имеет критерия успокоения — метрика: число итераций за окно замера'],
    };
  }

  async pauseSimulation() {
    if (this.layout) {
      this.layout.stop();
      this.layoutStarted = false;
    }
  }

  async measureInteraction({ steps }) {
    await this.pauseSimulation();
    this.recorder.reset();
    const camera = this.sigma.getCamera();
    const base = camera.getState();
    const direct = [];
    const tPhase = performance.now();
    for (let i = 0; i < steps; i += 1) {
      await nextFrame();
      const t0 = performance.now();
      const k = 0.75 + 0.5 * (0.5 + 0.5 * Math.sin(i / 4));
      camera.setState({
        x: 0.5 + 0.05 * Math.sin(i / 6),
        y: 0.5 + 0.05 * Math.cos(i / 8),
        ratio: base.ratio * k,
      });
      this.sigma.render();
      direct.push(performance.now() - t0);
    }
    const elapsedMs = performance.now() - tPhase;
    const stats = this.recorder.stats();
    return {
      steps,
      elapsedMs: round(elapsedMs),
      fps: round((steps * 1000) / elapsedMs),
      renderMs: summarize(direct),
      frameIntervalMs: stats.frameIntervalMs,
      notes: ['сценарий: 60 кадров скриптового зума/панорамы камеры (setState + render), физика на паузе'],
    };
  }

  async initGrow() {
    this.graph = createGraphWithHint(new Graph({ multi: false, type: 'mixed', allowSelfLoops: false }));
    this.attachSigma();
    this.attachLayout();
    this.layoutStarted = false;
    this.tickCount = 0;
    this.firstTickMs = null;
  }

  applyBatch(batchIndex) {
    const d = this.data;
    const r = d.ranges[batchIndex];
    const t0 = performance.now();
    for (let i = r.nodeStart; i < r.nodeEnd; i += 1) {
      this.graph.addNode(i, this.nodeAttrs(i));
    }
    for (let e = r.edgeStart; e < r.edgeEnd; e += 1) {
      this.graph.addEdge(d.edgeSource[e], d.edgeTarget[e]);
    }
    return performance.now() - t0;
  }

  async runGrow({ durationMs }) {
    const d = this.data;
    const batches = d.ranges.length;
    const batchMs = durationMs / batches;
    this.recorder.reset();
    this.tickCount = 0;
    this.firstTickMs = null;
    this.tickPhaseStart = performance.now();
    const boundaryTimes = [];
    let batchIdx = 0;
    const start = performance.now();
    const loop = await runFrameLoop(durationMs, (_frame, elapsed) => {
      const target = Math.min(batches, Math.floor(elapsed / batchMs) + 1);
      while (batchIdx < target) {
        boundaryTimes.push(this.applyBatch(batchIdx));
        batchIdx += 1;
      }
      if (!this.layoutStarted && batchIdx > 0) {
        this.layout.start();
        this.layoutStarted = true;
      }
      this.sigma.render();
    });
    const end = performance.now();
    const stats = this.recorder.stats(start, end);
    const ticks = this.tickCount;
    return {
      durationMs: round(end - start),
      batchesApplied: batchIdx,
      nodesVisible: d.nodeCount,
      frames: stats.frames,
      fps: stats.fps,
      frameIntervalMs: stats.frameIntervalMs,
      renderMs: stats.renderMs,
      ticks,
      boundaryMs: summarize(boundaryTimes),
      error: loop.error || null,
      notes: ['20 батчей таймлайна по 500 мс; на каждом батче FA2-воркер перезапускается (штатное поведение graphology)'],
    };
  }

  async runSteady({ durationMs }) {
    if (!this.layoutStarted) {
      this.layout.start();
      this.layoutStarted = true;
    }
    this.recorder.reset();
    const ticksBefore = this.tickCount;
    const start = performance.now();
    const loop = await runFrameLoop(durationMs, () => {
      this.sigma.render();
    });
    const end = performance.now();
    const stats = this.recorder.stats(start, end);
    return {
      durationMs: round(end - start),
      frames: stats.frames,
      fps: stats.fps,
      frameIntervalMs: stats.frameIntervalMs,
      renderMs: stats.renderMs,
      ticks: this.tickCount - ticksBefore,
      error: loop.error || null,
      notes: ['полный граф, FA2-воркер работает непрерывно; рендер вызывается каждый кадр'],
    };
  }

  async destroy() {
    try {
      if (this.layout) this.layout.kill();
    } catch (err) {
      console.error('sigma layout.kill:', err);
    }
    try {
      if (this.sigma && typeof this.sigma.kill === 'function') this.sigma.kill();
    } catch (err) {
      console.error('sigma kill:', err);
    }
    this.container.innerHTML = '';
    this.layout = null;
    this.sigma = null;
    this.graph = null;
  }
}
