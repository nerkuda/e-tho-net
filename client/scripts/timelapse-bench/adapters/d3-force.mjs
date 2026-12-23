/* global performance */

/**
 * Адаптер кандидата «d3-force» (v3.0.1):
 *  - только физика (силовая укладка), рендера в библиотеке нет;
 *  - метрики: время сборки, итерация (тик), укладка за окно, пропускная
 *    способность на воспроизведении; fps/кадр взаимодействия неприменимы.
 *
 * Тик выполняется синхронно на главном потоке (simulation.tick()) — так его
 * и использует пользователь библиотеки; force-graph оборачивает ту же модель
 * (d3-force-3d) в Canvas-рендер и является отдельным кандидатом.
 */
import { forceSimulation, forceLink, forceManyBody, forceCenter } from 'd3-force';
import { runFrameLoop, summarize } from '../lib/metrics.mjs';

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

export class D3ForceAdapter {
  constructor({ container, data, options }) {
    this.container = container;
    this.data = data;
    this.options = options;
    this.simulation = null;
    this.linkForce = null;
    this.nodes = [];
    this.links = [];
    this.tickCount = 0;
  }

  makeNode(i) {
    const d = this.data;
    return {
      id: i,
      x: (d.positions[i * 2] - 0.5) * 2000,
      y: (d.positions[i * 2 + 1] - 0.5) * 2000,
    };
  }

  makeLink(e) {
    const d = this.data;
    return { source: d.edgeSource[e], target: d.edgeTarget[e] };
  }

  createSimulation() {
    const simulation = forceSimulation(this.nodes)
      .force(
        'link',
        forceLink(this.links)
          .id((n) => n.id)
          .distance(30),
      )
      .force('charge', forceManyBody().theta(0.9))
      .force('center', forceCenter(0, 0))
      .stop();
    this.simulation = simulation;
    this.linkForce = simulation.force('link');
    return simulation;
  }

  async openFull() {
    const d = this.data;
    const tStart = performance.now();
    const tBuild = performance.now();
    this.nodes = new Array(d.nodeCount);
    for (let i = 0; i < d.nodeCount; i += 1) this.nodes[i] = this.makeNode(i);
    this.links = new Array(d.edgeCount);
    for (let e = 0; e < d.edgeCount; e += 1) this.links[e] = this.makeLink(e);
    this.createSimulation();
    const buildMs = performance.now() - tBuild;
    return {
      totalMs: round(performance.now() - tStart),
      buildMs: round(buildMs),
      rendererInitMs: 0,
      notes: ['рендер отсутствует: open = сборка структур + инициализация сил'],
    };
  }

  async measureInitialLayout({ maxMs }) {
    const sim = this.simulation;
    const start = performance.now();
    const tickTimes = [];
    let converged = false;
    while (performance.now() - start < maxMs) {
      const t0 = performance.now();
      sim.tick();
      tickTimes.push(performance.now() - t0);
      this.tickCount += 1;
      if (sim.alpha() < sim.alphaMin()) {
        converged = true;
        break;
      }
    }
    const elapsedMs = performance.now() - start;
    const stats = summarize(tickTimes);
    return {
      maxMs,
      elapsedMs: round(elapsedMs),
      ticks: tickTimes.length,
      firstTickMs: tickTimes.length > 0 ? round(tickTimes[0]) : null,
      msPerTick: stats.avg,
      converged,
      convergeMs: converged ? round(elapsedMs) : null,
      progress: round((1 - sim.alpha()) / 1),
      renderFps: null,
      notes: ['синхронный tick(): msPerTick — средняя длительность итерации; converged — alpha < alphaMin'],
    };
  }

  async measureInteraction() {
    return {
      applicable: false,
      notes: ['d3-force не рисует: кадр взаимодействия не измеряется (см. force-graph для Canvas-обвязки)'],
    };
  }

  async initGrow() {
    this.nodes = [];
    this.links = [];
    this.tickCount = 0;
    this.createSimulation();
  }

  applyBatch(batchIndex) {
    const d = this.data;
    const r = d.ranges[batchIndex];
    const t0 = performance.now();
    for (let i = r.nodeStart; i < r.nodeEnd; i += 1) this.nodes.push(this.makeNode(i));
    for (let e = r.edgeStart; e < r.edgeEnd; e += 1) this.links.push(this.makeLink(e));
    this.simulation.nodes(this.nodes);
    this.linkForce.links(this.links);
    this.simulation.stop();
    this.simulation.alpha(1);
    return performance.now() - t0;
  }

  async runGrow({ durationMs }) {
    const d = this.data;
    const batches = d.ranges.length;
    const batchMs = durationMs / batches;
    const tickTimes = [];
    const boundaryTimes = [];
    let batchIdx = 0;
    const start = performance.now();
    const loop = await runFrameLoop(durationMs, (_frame, elapsed) => {
      const target = Math.min(batches, Math.floor(elapsed / batchMs) + 1);
      while (batchIdx < target) {
        boundaryTimes.push(this.applyBatch(batchIdx));
        batchIdx += 1;
      }
      const t0 = performance.now();
      this.simulation.tick();
      tickTimes.push(performance.now() - t0);
      this.tickCount += 1;
    });
    const end = performance.now();
    return {
      durationMs: round(end - start),
      batchesApplied: batchIdx,
      nodesVisible: this.nodes.length,
      ticks: tickTimes.length,
      msPerTick: summarize(tickTimes),
      boundaryMs: summarize(boundaryTimes),
      fps: null,
      error: loop.error || null,
      notes: ['синхронный tick() раз в кадр; рендера нет — fps не измеряется'],
    };
  }

  async runSteady({ durationMs }) {
    const tickTimes = [];
    const start = performance.now();
    let nextReheat = 1000;
    const ticksBefore = this.tickCount;
    const loop = await runFrameLoop(durationMs, (_frame, elapsed) => {
      if (elapsed >= nextReheat) {
        nextReheat += 1000;
        this.simulation.alpha(1);
      }
      const t0 = performance.now();
      this.simulation.tick();
      tickTimes.push(performance.now() - t0);
      this.tickCount += 1;
    });
    const end = performance.now();
    return {
      durationMs: round(end - start),
      ticks: this.tickCount - ticksBefore,
      msPerTick: summarize(tickTimes),
      fps: null,
      error: loop.error || null,
      notes: ['полный граф; alpha(1) каждую секунду; тик раз в кадр, рендера нет'],
    };
  }

  async destroy() {
    try {
      if (this.simulation) this.simulation.stop();
    } catch (err) {
      console.error('d3-force destroy:', err);
    }
    this.simulation = null;
    this.linkForce = null;
    this.nodes = [];
    this.links = [];
  }
}
