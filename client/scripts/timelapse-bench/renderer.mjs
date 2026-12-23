/* global window, document, navigator, performance, URLSearchParams */

/**
 * Стенд бенчмарка движка таймлапса: выполняет сценарий замера для одного
 * кандидата в renderer-процессе Electron и отправляет результат в main через
 * preload-мост window.benchHost.
 *
 * Фазы:
 *  1. open — сборка структур графа + первый отрисованный кадр (30 000/300 000).
 *  2. layout — первичная укладка на полном графе (окно warmupMaxMs).
 *  3. interaction — кадр взаимодействия (скриптовый зум/панорама камеры, физика на паузе).
 *  4. grow — воспроизведение таймлайна: 20 батчей за playbackMs, физика непрерывно.
 *  5. steady — полный граф под непрерывной силовой нагрузкой (steadyMs).
 *  6. memory — рабочий набор процессов Electron + JS heap в точках фаз.
 */
import { generateGraph, graphStats, PROFILES } from './dataset.mjs';
import { installRafPacer } from './pacer.mjs';
import { measureDisplayCeiling, probeWebGL, sleep } from './lib/metrics.mjs';

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

function readConfig() {
  const q = new URLSearchParams(window.location.search);
  const num = (key, fallback) => {
    const raw = q.get(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    candidate: q.get('candidate') || 'sigma',
    profile: q.get('profile') || 'full',
    inactiveAlpha: num('inactiveAlpha', 0.35),
    warmupMaxMs: num('warmupMaxMs', 15000),
    playbackMs: num('playbackMs', 10000),
    steadyMs: num('steadyMs', 10000),
    interactionSteps: num('interactionSteps', 60),
    pacedHz: num('pacedHz', 60),
    probe: q.get('probe') || '',
  };
}

async function memorySnapshot() {
  let host = null;
  try {
    host = await window.benchHost.memory();
  } catch (err) {
    host = { error: err instanceof Error ? err.message : String(err) };
  }
  let jsHeap = null;
  if (performance.memory) {
    jsHeap = {
      usedMB: round(performance.memory.usedJSHeapSize / (1024 * 1024)),
      totalMB: round(performance.memory.totalJSHeapSize / (1024 * 1024)),
      limitMB: round(performance.memory.jsHeapSizeLimit / (1024 * 1024)),
    };
  }
  return { host, jsHeap };
}

async function loadAdapter(candidate) {
  switch (candidate) {
    case 'sigma': {
      const { SigmaAdapter } = await import('./adapters/sigma.mjs');
      return SigmaAdapter;
    }
    case 'cosmos': {
      const { CosmosAdapter } = await import('./adapters/cosmos.mjs');
      return CosmosAdapter;
    }
    case 'force-graph': {
      const { ForceGraphAdapter } = await import('./adapters/force-graph.mjs');
      return ForceGraphAdapter;
    }
    case 'd3-force': {
      const { D3ForceAdapter } = await import('./adapters/d3-force.mjs');
      return D3ForceAdapter;
    }
    default:
      throw new Error(`неизвестный кандидат «${candidate}»`);
  }
}

async function run() {
  const config = readConfig();
  const result = {
    candidate: config.candidate,
    profile: config.profile,
    startedAt: new Date().toISOString(),
    config,
    environment: {},
    phases: {},
    memory: {},
    error: null,
  };
  let container = null;
  try {
    if (config.probe === 'ov2') {
      installRafPacer(config.pacedHz);
      const { runOv2Probe } = await import('./probes/ov2.mjs');
      await runOv2Probe(result);
      return;
    }
    const profile = PROFILES[config.profile];
    if (!profile) throw new Error(`неизвестный профиль «${config.profile}»`);
    const data = generateGraph(profile);
    result.profileInfo = { ...profile, stats: graphStats(data) };
    result.environment.display = await measureDisplayCeiling(1200);
    result.environment.gl = probeWebGL();

    // Ограничитель rAF 60 Гц ставим ПОСЛЕ замера потолка дисплея.
    installRafPacer(config.pacedHz);
    result.environment.pacedHz = config.pacedHz;
    result.environment.userAgent = navigator.userAgent;

    container = document.getElementById('stage');
    container.innerHTML = '';
    const Adapter = await loadAdapter(config.candidate);
    const options = { inactiveAlpha: config.inactiveAlpha };
    const makeAdapter = () => new Adapter({ container, data, options });

    // 1–3: полный граф — открытие, первичная укладка, взаимодействие.
    const full = makeAdapter();
    console.log('phase: open');
    const open = await full.openFull();
    result.memory.open = await memorySnapshot();
    console.log('phase: layout');
    const layout = await full.measureInitialLayout({ maxMs: config.warmupMaxMs });
    result.memory.layout = await memorySnapshot();
    console.log('phase: interaction');
    const interaction = await full.measureInteraction({ steps: config.interactionSteps });
    result.phases.open = open;
    result.phases.layout = layout;
    result.phases.interaction = interaction;
    await full.destroy();
    container.innerHTML = '';
    await sleep(50);

    // 4–5: воспроизведение таймлайна с нуля и устойчивый режим на полном графе.
    const live = makeAdapter();
    console.log('phase: grow');
    await live.initGrow();
    const grow = await live.runGrow({ durationMs: config.playbackMs });
    result.memory.grow = await memorySnapshot();
    console.log('phase: steady');
    const steady = await live.runSteady({ durationMs: config.steadyMs });
    result.memory.steady = await memorySnapshot();
    result.phases.grow = grow;
    result.phases.steady = steady;
    await live.destroy();
  } catch (err) {
    result.error = err && err.stack ? err.stack : String(err);
    console.error('bench error:', result.error);
  } finally {
    if (container) container.innerHTML = '';
    result.finishedAt = new Date().toISOString();
    try {
      window.benchHost.report(result);
    } catch (err) {
      console.error('report failure:', err);
    }
  }
}

run();
