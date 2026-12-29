/* global performance */

/**
 * Адаптер кандидата «cosmos.gl v3.6.2» (@cosmos.gl/graph):
 *  - рендер и физика — WebGL2/GPU (luma.gl), подписей нет;
 *  - кадры ведёт стенд: enableRenderLoop(false), каждый кадр — renderOneFrame()
 *    (он же делает один шаг симуляции, если она запущена).
 *
 * Симуляция cosmos.gl квантуется шагами: simulationDecay — число шагов до
 * затухания alpha (дефолт 5000 ≈ 83 с при 60 fps). Для окна замера 15 с
 * взято simulationDecay = 400 (≈ 6.7 с при 60 fps), чтобы первичная укладка
 * успевала сойтись; значение указано в отчёте.
 *
 * Координаты точек — в [0, spaceSize] (spaceSize = 4096, rescalePositions:false);
 * цвета — RGBA 0..1, блёклые мысли полупрозрачны (ОВ11, alpha из настроек).
 */
import { Graph } from '@cosmos.gl/graph';
import { nodeRgba } from '../dataset.mjs';
import { FrameRecorder, nextFrame, runFrameLoop, summarize } from '../lib/metrics.mjs';

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
const SPACE_SIZE = 4096;

export class CosmosAdapter {
  constructor({ container, data, options }) {
    this.container = container;
    this.data = data;
    this.options = options;
    this.recorder = new FrameRecorder();
    this.graph = null;
    this.tickCount = 0;
    this.simulationEnded = false;
    this.colors = null;
  }

  graphConfig() {
    return {
      backgroundColor: '#0f1115',
      pointDefaultColor: '#60a5fa',
      pointDefaultSize: 4,
      pointOpacity: 1,
      linkDefaultWidth: 1,
      linkWidthScale: 1,
      linkBlending: true,
      curvedLinks: false,
      simulationDecay: 400,
      simulationGravity: 0.25,
      simulationRepulsion: 1,
      simulationLinkSpring: 1,
      simulationLinkDistance: 10,
      simulationFriction: 0.85,
      simulationCenter: 0,
      rescalePositions: false,
      spaceSize: SPACE_SIZE,
      fitViewOnInit: true,
      fitViewDelay: 0,
      fitViewDuration: 0,
      fitViewPadding: 0.1,
      transitionDuration: 0,
      enableRenderLoop: false,
      enableSimulation: true,
      scalePointsOnZoom: false,
      showFPSMonitor: false,
      randomSeed: 1,
      onSimulationEnd: () => {
        this.simulationEnded = true;
      },
    };
  }

  buildColors() {
    const d = this.data;
    const colors = new Float32Array(d.nodeCount * 4);
    for (let i = 0; i < d.nodeCount; i += 1) {
      const c = nodeRgba(d, i, this.options.inactiveAlpha);
      colors[i * 4] = c[0];
      colors[i * 4 + 1] = c[1];
      colors[i * 4 + 2] = c[2];
      colors[i * 4 + 3] = c[3];
    }
    return colors;
  }

  async createInstance() {
    const graph = new Graph(this.container, this.graphConfig());
    this.graph = graph;
    await graph.ready;
    return graph;
  }

  /** Полный набор позиций в пространстве cosmos.gl. */
  spacePositions() {
    const d = this.data;
    const out = new Float32Array(d.nodeCount * 2);
    for (let i = 0; i < d.nodeCount; i += 1) {
      out[i * 2] = d.positions[i * 2] * SPACE_SIZE;
      out[i * 2 + 1] = d.positions[i * 2 + 1] * SPACE_SIZE;
    }
    return out;
  }

  fullLinks() {
    const d = this.data;
    const links = new Uint32Array(d.edgeCount * 2);
    for (let e = 0; e < d.edgeCount; e += 1) {
      links[e * 2] = d.edgeSource[e];
      links[e * 2 + 1] = d.edgeTarget[e];
    }
    return links;
  }

  async openFull() {
    const tStart = performance.now();
    const tBuild = performance.now();
    const positions = this.spacePositions();
    const links = this.fullLinks();
    this.colors = this.buildColors();
    const buildMs = performance.now() - tBuild;

    const tInit = performance.now();
    const graph = await this.createInstance();
    const readyMs = performance.now() - tInit;

    const tUpload = performance.now();
    graph.setPointPositions(positions, true);
    graph.setPointColors(this.colors);
    graph.setLinks(links);
    graph.render(1, 0);
    graph.start(1);
    const t0 = performance.now();
    graph.renderOneFrame();
    this.recorder.record(t0, performance.now());
    const uploadMs = performance.now() - tUpload;

    return {
      totalMs: round(performance.now() - tStart),
      buildMs: round(buildMs),
      readyMs: round(readyMs),
      uploadMs: round(uploadMs),
      notes: ['open: setPointPositions/setPointColors/setLinks + render(1,0) + первый renderOneFrame'],
    };
  }

  async measureInitialLayout({ maxMs }) {
    this.recorder.reset();
    this.simulationEnded = false;
    this.tickCount = 0;
    const start = performance.now();
    let steps = 0;
    let converged = false;
    let progress = 0;
    while (performance.now() - start < maxMs) {
      await nextFrame();
      const t0 = performance.now();
      const before = this.graph.isSimulationRunning;
      this.graph.renderOneFrame();
      this.recorder.record(t0, performance.now());
      if (before) steps += 1;
      progress = this.graph.progress;
      if (progress >= 1 || !this.graph.isSimulationRunning || this.simulationEnded) {
        converged = true;
        break;
      }
    }
    const elapsedMs = performance.now() - start;
    this.tickCount = steps;
    const stats = this.recorder.stats(start, performance.now());
    return {
      maxMs,
      elapsedMs: round(elapsedMs),
      ticks: steps,
      firstTickMs: null,
      msPerTick: steps > 0 ? round(elapsedMs / steps) : null,
      converged,
      convergeMs: converged ? round(elapsedMs) : null,
      progress: round(progress),
      renderFps: stats.fps,
      notes: ['progress — доля симуляции cosmos.gl (0..1); converged — alpha дошла до минимума за окно'],
    };
  }

  async pauseSimulation() {
    if (this.graph) this.graph.pause();
  }

  async measureInteraction({ steps }) {
    await this.pauseSimulation();
    this.recorder.reset();
    const baseZoom = this.graph.getZoomLevel() || 1;
    const direct = [];
    const tPhase = performance.now();
    for (let i = 0; i < steps; i += 1) {
      await nextFrame();
      const t0 = performance.now();
      const k = 0.75 + 0.5 * (0.5 + 0.5 * Math.sin(i / 4));
      this.graph.zoom(baseZoom * k, 0, false);
      const mid = performance.now();
      this.graph.renderOneFrame();
      const t1 = performance.now();
      direct.push(t1 - t0);
      this.recorder.record(mid, t1);
    }
    const elapsedMs = performance.now() - tPhase;
    const stats = this.recorder.stats();
    return {
      steps,
      elapsedMs: round(elapsedMs),
      fps: stats.fps,
      renderMs: summarize(direct),
      frameIntervalMs: stats.frameIntervalMs,
      notes: ['сценарий: 60 кадров скриптового зума (zoom(…,0) + renderOneFrame), симуляция на паузе'],
    };
  }

  async initGrow() {
    const d = this.data;
    this.recorder.reset();
    this.tickCount = 0;
    this.simulationEnded = false;
    const graph = await this.createInstance();
    this.colors = this.buildColors();
    const positions = new Float32Array(d.nodeCount * 2).fill(NaN);
    graph.setPointPositions(positions, true);
    graph.setPointColors(this.colors);
    graph.setLinks(new Uint32Array(0));
    graph.render(1, 0);
  }

  applyBatch(batchIndex) {
    const d = this.data;
    const r = d.ranges[batchIndex];
    const t0 = performance.now();
    const count = r.nodeEnd - r.nodeStart;
    const indices = new Array(count);
    const positions = new Float32Array(count * 2);
    for (let k = 0; k < count; k += 1) {
      const i = r.nodeStart + k;
      indices[k] = i;
      positions[k * 2] = d.positions[i * 2] * SPACE_SIZE;
      positions[k * 2 + 1] = d.positions[i * 2 + 1] * SPACE_SIZE;
    }
    this.graph.setPointPositionsByIndices(indices, positions);
    const links = new Uint32Array(r.edgeEnd * 2);
    for (let e = 0; e < r.edgeEnd; e += 1) {
      links[e * 2] = d.edgeSource[e];
      links[e * 2 + 1] = d.edgeTarget[e];
    }
    this.graph.setLinks(links);
    this.graph.render(1, 0);
    this.graph.start(1);
    this.graph.fitView(0, 0.1, false);
    return performance.now() - t0;
  }

  async runGrow({ durationMs }) {
    const d = this.data;
    const batches = d.ranges.length;
    const batchMs = durationMs / batches;
    this.recorder.reset();
    this.tickCount = 0;
    this.simulationEnded = false;
    const boundaryTimes = [];
    let batchIdx = 0;
    const start = performance.now();
    const loop = await runFrameLoop(durationMs, (_frame, elapsed, now) => {
      const target = Math.min(batches, Math.floor(elapsed / batchMs) + 1);
      if (batchIdx < target) {
        const frameStart = now;
        while (batchIdx < target) {
          boundaryTimes.push(this.applyBatch(batchIdx));
          batchIdx += 1;
        }
        // Кадр с батчем отрисован в applyBatch (render(1,0)); время кадра —
        // вся работа батча в этом кадре.
        this.recorder.record(frameStart, performance.now());
        return;
      }
      const t0 = performance.now();
      const before = this.graph.isSimulationRunning;
      this.graph.renderOneFrame();
      const t1 = performance.now();
      if (before) this.tickCount += 1;
      this.recorder.record(t0, t1);
    });
    const end = performance.now();
    const stats = this.recorder.stats(start, end);
    return {
      durationMs: round(end - start),
      batchesApplied: batchIdx,
      nodesVisible: d.nodeCount,
      frames: stats.frames,
      fps: stats.fps,
      frameIntervalMs: stats.frameIntervalMs,
      renderMs: stats.renderMs,
      ticks: this.tickCount,
      boundaryMs: summarize(boundaryTimes),
      error: loop.error || null,
      notes: [
        '20 батчей: setPointPositionsByIndices + setLinks + render(1,0) + start(1) + fitView(0); между батчами renderOneFrame',
      ],
    };
  }

  async runSteady({ durationMs }) {
    this.recorder.reset();
    const ticksBefore = this.tickCount;
    const start = performance.now();
    let nextReheat = 1000;
    const loop = await runFrameLoop(durationMs, (_frame, elapsed) => {
      if (elapsed >= nextReheat) {
        nextReheat += 1000;
        this.graph.start(1);
      }
      const t0 = performance.now();
      const before = this.graph.isSimulationRunning;
      this.graph.renderOneFrame();
      const t1 = performance.now();
      if (before) this.tickCount += 1;
      this.recorder.record(t0, t1);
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
      notes: ['полный граф; start(1) каждую секунду (перегрев alpha), шаг+отрисовка — каждый кадр'],
    };
  }

  async destroy() {
    try {
      if (this.graph) this.graph.destroy();
    } catch (err) {
      console.error('cosmos destroy:', err);
    }
    this.graph = null;
    this.container.innerHTML = '';
  }
}
