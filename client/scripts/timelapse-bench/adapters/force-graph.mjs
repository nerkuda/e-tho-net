/* global performance, requestAnimationFrame */

/**
 * Адаптер кандидата «force-graph» (v1.52.1):
 *  - рендер — HTML5 Canvas 2D (круги узлов + линии связей, без WebGL);
 *  - физика — d3-force-3d (внутренняя зависимость force-graph), тик на кадр.
 *
 * Настройки: подписи/подсказки не нужны; указатель отключён
 * (enablePointerInteraction(false)) — иначе force-graph каждый кадр рисует
 * теневой canvas для hover-пикинга, что к отрисовке графа отношения не имеет.
 * Камера вписывает сеть при каждом батче (zoomToFit) — как требует продукт
 * («камера сама вписывает всю отображаемую сеть»).
 */
import ForceGraph from 'force-graph';
import { nodeCssColor } from '../dataset.mjs';
import { FrameRecorder, runFrameLoop, summarize, sleep } from '../lib/metrics.mjs';

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

export class ForceGraphAdapter {
  constructor({ container, data, options }) {
    this.container = container;
    this.data = data;
    this.options = options;
    this.recorder = new FrameRecorder();
    this.fg = null;
    this.nodes = [];
    this.links = [];
    this.tickCount = 0;
    this.engineStopped = false;
    this.preStart = 0;
  }

  makeNode(i) {
    const d = this.data;
    return {
      id: i,
      x: (d.positions[i * 2] - 0.5) * 2000,
      y: (d.positions[i * 2 + 1] - 0.5) * 2000,
      color: nodeCssColor(d, i, this.options.inactiveAlpha),
    };
  }

  makeLink(e) {
    const d = this.data;
    return { source: d.edgeSource[e], target: d.edgeTarget[e] };
  }

  createInstance() {
    const fg = new ForceGraph(this.container);
    this.fg = fg;
    fg.width(1280)
      .height(800)
      .backgroundColor('#0f1115')
      .nodeId('id')
      .linkSource('source')
      .linkTarget('target')
      .linkColor(() => 'rgba(148, 163, 184, 0.25)')
      .linkWidth(1)
      .enablePointerInteraction(false)
      .warmupTicks(0)
      .cooldownTicks(Infinity)
      .cooldownTime(60000)
      .d3AlphaMin(0.01)
      .onEngineTick(() => {
        this.tickCount += 1;
      })
      .onEngineStop(() => {
        this.engineStopped = true;
      })
      .onRenderFramePre(() => {
        this.preStart = performance.now();
      })
      .onRenderFramePost(() => {
        if (this.preStart) this.recorder.record(this.preStart, performance.now());
      });
    return fg;
  }

  waitFirstFrame(timeoutMs = 60000) {
    return new Promise((resolve) => {
      const started = performance.now();
      const check = () => {
        if (this.recorder.frames.length > 0 || performance.now() - started > timeoutMs) {
          resolve();
          return;
        }
        setTimeout(check, 10);
      };
      check();
    });
  }

  async openFull() {
    const d = this.data;
    const tStart = performance.now();
    const tBuild = performance.now();
    const nodes = new Array(d.nodeCount);
    for (let i = 0; i < d.nodeCount; i += 1) nodes[i] = this.makeNode(i);
    const links = new Array(d.edgeCount);
    for (let e = 0; e < d.edgeCount; e += 1) links[e] = this.makeLink(e);
    this.nodes = nodes;
    this.links = links;
    const buildMs = performance.now() - tBuild;

    const tInit = performance.now();
    this.createInstance();
    this.fg.graphData({ nodes, links });
    const rendererInitMs = performance.now() - tInit;
    await this.waitFirstFrame();
    const totalMs = performance.now() - tStart;
    return {
      totalMs: round(totalMs),
      buildMs: round(buildMs),
      rendererInitMs: round(rendererInitMs),
      notes: ['open: первый кадр включает первый тик d3-force + отрисовку Canvas2D всех элементов'],
    };
  }

  async measureInitialLayout({ maxMs }) {
    this.recorder.reset();
    this.engineStopped = false;
    const ticksBefore = this.tickCount;
    const start = performance.now();
    while (performance.now() - start < maxMs && !this.engineStopped) {
      await sleep(50);
    }
    const elapsedMs = performance.now() - start;
    const ticks = this.tickCount - ticksBefore;
    const stats = this.recorder.stats(start, performance.now());
    return {
      maxMs,
      elapsedMs: round(elapsedMs),
      ticks,
      converged: this.engineStopped,
      convergeMs: this.engineStopped ? round(elapsedMs) : null,
      msPerTick: ticks > 0 ? round(stats.renderMs.avg) : null,
      progress: null,
      renderFps: stats.fps,
      renderMs: stats.renderMs,
      notes: ['msPerTick — средняя длительность кадра (тик d3-force + отрисовка Canvas2D), тик идёт один на кадр'],
    };
  }

  async stopEngine() {
    if (!this.engineStopped) {
      this.fg.cooldownTicks(0).d3ReheatSimulation();
      await sleep(100);
      this.fg.cooldownTicks(Infinity);
    }
  }

  async measureInteraction({ steps }) {
    await this.stopEngine();
    const baseCenter = this.fg.centerAt();
    const baseZoom = this.fg.zoom();
    this.recorder.reset();
    const direct = [];
    const tPhase = performance.now();
    for (let i = 0; i < steps; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const t0 = performance.now();
      const k = 0.75 + 0.5 * (0.5 + 0.5 * Math.sin(i / 4));
      this.fg.centerAt(baseCenter.x + 40 * Math.sin(i / 6), baseCenter.y + 30 * Math.cos(i / 8), 0);
      this.fg.zoom(baseZoom * k, 0);
      direct.push(performance.now() - t0);
    }
    await sleep(50);
    const elapsedMs = performance.now() - tPhase;
    const stats = this.recorder.stats(tPhase, performance.now());
    return {
      steps,
      elapsedMs: round(elapsedMs),
      fps: stats.fps,
      renderMs: stats.renderMs,
      apiMs: summarize(direct),
      frameIntervalMs: stats.frameIntervalMs,
      notes: [
        'сценарий: 60 кадров скриптового зума/панорамы (centerAt+zoom), физика остановлена; кадры рисует внутренний rAF force-graph',
      ],
    };
  }

  async initGrow() {
    this.nodes = [];
    this.links = [];
    this.recorder.reset();
    this.tickCount = 0;
    this.engineStopped = false;
    this.createInstance();
    this.fg.graphData({ nodes: [], links: [] });
  }

  async runGrow({ durationMs }) {
    const d = this.data;
    const batches = d.ranges.length;
    const batchMs = durationMs / batches;
    this.recorder.reset();
    this.tickCount = 0;
    this.engineStopped = false;
    const boundaryTimes = [];
    let batchIdx = 0;
    const start = performance.now();
    const loop = await runFrameLoop(durationMs, (_frame, elapsed) => {
      const target = Math.min(batches, Math.floor(elapsed / batchMs) + 1);
      let changed = false;
      while (batchIdx < target) {
        const r = d.ranges[batchIdx];
        const t0 = performance.now();
        for (let i = r.nodeStart; i < r.nodeEnd; i += 1) this.nodes.push(this.makeNode(i));
        for (let e = r.edgeStart; e < r.edgeEnd; e += 1) this.links.push(this.makeLink(e));
        boundaryTimes.push(performance.now() - t0);
        batchIdx += 1;
        changed = true;
      }
      if (changed) {
        const t0 = performance.now();
        this.fg.graphData({ nodes: this.nodes, links: this.links });
        this.fg.zoomToFit(0, 10);
        boundaryTimes[boundaryTimes.length - 1] += performance.now() - t0;
      }
    });
    const end = performance.now();
    const stats = this.recorder.stats(start, end);
    return {
      durationMs: round(end - start),
      batchesApplied: batchIdx,
      nodesVisible: this.nodes.length,
      linksVisible: this.links.length,
      frames: stats.frames,
      fps: stats.fps,
      frameIntervalMs: stats.frameIntervalMs,
      renderMs: stats.renderMs,
      ticks: this.tickCount,
      boundaryMs: summarize(boundaryTimes),
      error: loop.error || null,
      notes: ['на каждом батче graphData() пересобирает симуляцию целиком; zoomToFit вписывает видимую сеть'],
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
        this.fg.d3ReheatSimulation();
      }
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
      notes: ['полный граф; симуляция перегревается каждую секунду (d3ReheatSimulation), тик и отрисовка — каждый кадр'],
    };
  }

  async destroy() {
    try {
      if (this.fg) {
        this.fg.pauseAnimation();
        this.fg.graphData({ nodes: [], links: [] });
      }
    } catch (err) {
      console.error('force-graph destroy:', err);
    }
    this.container.innerHTML = '';
    this.fg = null;
    this.nodes = [];
    this.links = [];
  }
}
