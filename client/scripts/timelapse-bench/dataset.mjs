/**
 * Детерминированный генератор синтетической сети профиля таймлапса ETN.
 *
 * Профиль задачи 9afc5bb2: ~30 000 мыслей, ~300 000 связей.
 * Топология — модель Барабаши–Альберта с m = 10 (предпочтительное
 * присоединение): 30 000 узлов дают 10*(30000-10) + 45 = 299 945 связей
 * (средняя степень ≈ 20), распределение степеней с хабами повторяет
 * характер реальной сети ETN (в копии базы от 2026-12-19: 7 122 активных
 * мысли, 24 799 связей, средняя степень 13,5, максимум 1 799).
 *
 * Узлы нумеруются в порядке появления; временная координата t ∈ [0,1] —
 * доля истории (0 — начало, 1 — «сегодня»). Рёбра появляются, когда появились
 * оба конца: t(ребра) = max(t(источника), t(цели)). Рёбра генерируются
 * в неубывающем порядке t.
 *
 * Модуль чисто вычислительный: импортируется и в Node (генерация/проверки),
 * и в renderer Electron (стенд бенчмарка).
 */

export const PROFILES = {
  full: {
    name: 'full',
    nodes: 30000,
    m: 10,
    seed: 0x9afc5bb2,
    typeCount: 7,
    inactiveEvery: 13,
    timelineBatches: 20,
  },
  smoke: {
    name: 'smoke',
    nodes: 2000,
    m: 10,
    seed: 0x9afc5bb2,
    typeCount: 7,
    inactiveEvery: 13,
    timelineBatches: 20,
  },
};

/** Быстрый детерминированный ГПСЧ (mulberry32). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Цвета активных мыслей по типу (7 типов) и цвет блёклой (неактуальной) мысли. */
export const PALETTE = [
  '#60a5fa',
  '#34d399',
  '#f59e0b',
  '#f472b6',
  '#a78bfa',
  '#22d3ee',
  '#fb7185',
];
export const INACTIVE_RGBA = [148, 163, 184, 0.35];

/**
 * Сгенерировать сеть профиля.
 * Возвращает компактные типизированные массивы (без строковых id):
 *  - nodeT[i]        — доля истории появления мысли (0..1)
 *  - nodeActive[i]   — 1 активна, 0 блёклая (неактуальная)
 *  - nodeType[i]     — индекс типа 0..typeCount-1
 *  - edgeSource[e], edgeTarget[e] — индексы концов в [0, nodeCount)
 *  - edgeT[e]        — доля истории появления связи (0..1), неубывающая
 *  - degree[i]       — степень мысли
 *  - ranges[b]       — границы батча таймлайна { nodeStart, nodeEnd, edgeStart, edgeEnd }
 *  - positions       — детерминированные стартовые координаты в [0,1] (x0,y0,x1,y1,…)
 */
export function generateGraph(profile) {
  const { nodes: n, m, seed, typeCount, inactiveEvery, timelineBatches } = profile;
  if (!Number.isInteger(n) || n <= m || m < 1) throw new Error('generateGraph: некорректный профиль');
  const maxEdges = (m * (n - m)) + (m * (m - 1)) / 2;
  const edgeSource = new Uint32Array(maxEdges);
  const edgeTarget = new Uint32Array(maxEdges);
  const degree = new Uint32Array(n);
  const rng = mulberry32(seed ^ 0x51ed270b);

  let edgeCount = 0;
  const addEdge = (a, b) => {
    edgeSource[edgeCount] = a;
    edgeTarget[edgeCount] = b;
    edgeCount += 1;
    degree[a] += 1;
    degree[b] += 1;
  };

  // Начальная клика из m узлов (полный граф) — затравка предпочтительного присоединения.
  for (let i = 0; i < m; i += 1) {
    for (let j = i + 1; j < m; j += 1) addEdge(i, j);
  }

  // «Список повторений»: узел лежит в нём degree раз — выбор цели пропорционален степени.
  const repeated = [];
  for (let i = 0; i < m; i += 1) {
    for (let k = 0; k < degree[i]; k += 1) repeated.push(i);
  }

  for (let i = m; i < n; i += 1) {
    const chosen = new Set();
    while (chosen.size < m) {
      const idx = Math.floor(rng() * repeated.length);
      const target = repeated[idx];
      if (target === i) continue;
      chosen.add(target);
    }
    for (const target of chosen) {
      addEdge(target, i);
      repeated.push(target); // степень цели выросла на 1
    }
    for (let k = 0; k < m; k += 1) repeated.push(i); // новая мысль получила степень m
  }

  const nodeT = new Float32Array(n);
  const nodeActive = new Uint8Array(n);
  const nodeType = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    nodeT[i] = n > 1 ? i / (n - 1) : 0;
    nodeActive[i] = i % inactiveEvery === inactiveEvery - 1 ? 0 : 1;
    nodeType[i] = i % typeCount;
  }

  const edgeT = new Float32Array(edgeCount);
  for (let e = 0; e < edgeCount; e += 1) {
    const a = edgeSource[e];
    const b = edgeTarget[e];
    edgeT[e] = nodeT[a] > nodeT[b] ? nodeT[a] : nodeT[b];
  }

  // Батчи таймлайна: nodes [floor(b*n/B), floor((b+1)*n/B)), рёбра с t <= t(последнего узла батча).
  const ranges = [];
  let edgeCursor = 0;
  for (let b = 0; b < timelineBatches; b += 1) {
    const nodeStart = Math.floor((b * n) / timelineBatches);
    const nodeEnd = Math.floor(((b + 1) * n) / timelineBatches);
    const limitT = nodeEnd > 0 ? nodeT[nodeEnd - 1] + 1e-6 : -1;
    const edgeStart = edgeCursor;
    while (edgeCursor < edgeCount && edgeT[edgeCursor] <= limitT) edgeCursor += 1;
    ranges.push({ nodeStart, nodeEnd, edgeStart, edgeEnd: edgeCursor });
  }
  // Хвост (если из-за погрешности float последние рёбра не попали) — в последний батч.
  if (edgeCursor < edgeCount) ranges[ranges.length - 1].edgeEnd = edgeCount;

  const positions = generatePositions(n, seed ^ 0x1f123bb5);

  return {
    profile,
    nodeCount: n,
    edgeCount,
    nodeT,
    nodeActive,
    nodeType,
    edgeSource,
    edgeTarget,
    edgeT,
    degree,
    ranges,
    positions,
  };
}

/** Детерминированные стартовые позиции в [0,1]^2 (независимая последовательность от графа). */
export function generatePositions(n, seed) {
  const rng = mulberry32(seed);
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n * 2; i += 1) out[i] = rng();
  return out;
}

/** Краткая статистика профиля для отчёта. */
export function graphStats(graph) {
  let maxDegree = 0;
  let sumDegree = 0;
  let inactive = 0;
  for (let i = 0; i < graph.nodeCount; i += 1) {
    const d = graph.degree[i];
    if (d > maxDegree) maxDegree = d;
    sumDegree += d;
    if (!graph.nodeActive[i]) inactive += 1;
  }
  return {
    nodes: graph.nodeCount,
    edges: graph.edgeCount,
    avgDegree: Number((sumDegree / graph.nodeCount).toFixed(2)),
    maxDegree,
    inactive,
    inactiveShare: Number((inactive / graph.nodeCount).toFixed(3)),
    batches: graph.ranges.length,
  };
}

/** Цвет узла в виде [r,g,b,a] (0..1) — для cosmos.gl и проверок ОВ11. */
export function nodeRgba(graph, i, inactiveAlpha = INACTIVE_RGBA[3]) {
  if (!graph.nodeActive[i]) {
    return [INACTIVE_RGBA[0] / 255, INACTIVE_RGBA[1] / 255, INACTIVE_RGBA[2] / 255, inactiveAlpha];
  }
  const hex = PALETTE[graph.nodeType[i] % PALETTE.length];
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return [r, g, b, 1];
}

/** CSS-строка цвета узла для sigma/force-graph. */
export function nodeCssColor(graph, i, inactiveAlpha = INACTIVE_RGBA[3]) {
  if (!graph.nodeActive[i]) {
    return `rgba(${INACTIVE_RGBA[0]}, ${INACTIVE_RGBA[1]}, ${INACTIVE_RGBA[2]}, ${inactiveAlpha})`;
  }
  return PALETTE[graph.nodeType[i] % PALETTE.length];
}
