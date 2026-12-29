/**
 * Юнит-тесты хелперов движка таймлапса (`lib/timelapse/engine.ts`), вынесенных
 * из DOM-адаптера для проверки в Node: подпись типа связи по наведению
 * (ревизия 3: связь без типа подписи не имеет — баг `linkTypeName(null)`),
 * отрисовка иконки облачка, включая дефолтный глиф `'default'` (З.5), и кэши
 * метрик наполнения облачка с fallback-контекстом замера (волна 25).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  arrowHeadGeometry,
  drawCloudIcon,
  fillMetricsForNode,
  linkTypeLabel,
  measureFillText,
  type CloudFillTextCache,
} from '../src/renderer/lib/timelapse/engine.js';
import { cloudFillMetrics } from '../src/renderer/lib/timelapse/layout.js';

describe('linkTypeLabel (подпись связи только для назначенного типа, З.2)', () => {
  const linkTypes = [
    { id: 'root', name_forward: 'Основной тип' },
    { id: 't-depends', name_forward: 'зависит от' },
    { id: 't-empty', name_forward: '   ' },
  ];

  it('связь без типа (typeId === null) не получает подпись — корневой тип не подставляется', () => {
    assert.equal(linkTypeLabel(null, linkTypes), null);
  });

  it('связь с назначенным типом подписывается его прямым именем', () => {
    assert.equal(linkTypeLabel('t-depends', linkTypes), 'зависит от');
    assert.equal(linkTypeLabel('root', linkTypes), 'Основной тип');
  });

  it('неизвестный/удалённый тип и пустое имя — подписи нет', () => {
    assert.equal(linkTypeLabel('missing', linkTypes), null);
    assert.equal(linkTypeLabel('t-empty', linkTypes), null);
    assert.equal(linkTypeLabel('t-depends', []), null);
  });
});

describe('drawCloudIcon (иконка детального облачка, З.5)', () => {
  interface DrawCall {
    img: unknown;
    args: number[];
  }

  function fakeCtx(calls: { text: string[]; drawn: DrawCall[]; fonts?: string[] }) {
    let currentFont = '';
    const ctx = {
      save(): void {},
      restore(): void {},
      fillText(text: string): void {
        calls.text.push(text);
        calls.fonts?.push(currentFont);
      },
      drawImage(img: unknown, ...args: number[]): void {
        calls.drawn.push({ img, args });
      },
      get font(): string {
        return currentFont;
      },
      set font(value: string) {
        currentFont = value;
      },
      textAlign: '',
      textBaseline: '',
      fillStyle: '',
    };
    return ctx as unknown as CanvasRenderingContext2D;
  }

  it("иконка 'default' (дефолтное облачко формы v1) рисуется растром и возвращает true", () => {
    const calls = { text: [] as string[], drawn: [] as DrawCall[] };
    const raster = { naturalWidth: 64, naturalHeight: 64, width: 64, height: 64 };
    let requested = 0;
    const drawn = drawCloudIcon(
      fakeCtx(calls),
      { kind: 'default', text: '' },
      100,
      50,
      18,
      '#5c6675',
      () => {
        requested += 1;
        return raster as unknown as HTMLImageElement;
      },
    );
    assert.equal(drawn, true, 'иконка дефолтного глифа отрисована');
    assert.equal(requested, 1, 'растр дефолтной иконки запрошен');
    assert.equal(calls.drawn.length, 1);
    assert.equal(calls.drawn[0]?.img, raster);
    // Квадрат 18×18 с центром (100, 50): левый верхний угол (91, 41), сторона 18.
    assert.deepEqual(calls.drawn[0]?.args, [91, 41, 18, 18]);
    assert.deepEqual(calls.text, []);
  });

  it('пока растр дефолтной иконки не готов — иконка не рисуется и возвращает false', () => {
    const calls = { text: [] as string[], drawn: [] as DrawCall[] };
    const drawn = drawCloudIcon(
      fakeCtx(calls),
      { kind: 'default', text: '' },
      0,
      0,
      18,
      '#5c6675',
      () => null,
    );
    assert.equal(drawn, false);
    assert.equal(calls.drawn.length, 0);
  });

  it('эмодзи рисуется текстом по центру; пустой эмодзи и нулевой размер — false', () => {
    const calls = { text: [] as string[], drawn: [] as DrawCall[] };
    const ctx = fakeCtx(calls);
    assert.equal(
      drawCloudIcon(ctx, { kind: 'emoji', text: '💡' }, 30, 40, 16, '#111111', () => null),
      true,
    );
    assert.deepEqual(calls.text, ['💡']);
    assert.equal(
      drawCloudIcon(ctx, { kind: 'emoji', text: '' }, 30, 40, 16, '#111111', () => null),
      false,
    );
    assert.equal(
      drawCloudIcon(ctx, { kind: 'emoji', text: '💡' }, 30, 40, 0, '#111111', () => null),
      false,
    );
  });

  it('иконка пропорциональна высоте облачка (0.4h) и растёт с зумом — кегль 18→35 px (волна 25)', () => {
    const fonts: string[] = [];
    const calls = { text: [] as string[], drawn: [] as DrawCall[], fonts };
    const ctx = fakeCtx(calls);
    const zoom2 = cloudFillMetrics(112, 44);
    const zoom4 = cloudFillMetrics(224, 88);
    assert.ok(Math.abs(zoom2.iconSize - 17.6) < 1e-9);
    assert.ok(Math.abs(zoom4.iconSize - 35.2) < 1e-9);
    assert.ok(Math.abs(zoom2.iconSize - 0.4 * 44) < 1e-9, 'иконка = 0.4 высоты облачка');
    assert.ok(Math.abs(zoom4.iconSize - 0.4 * 88) < 1e-9, 'иконка = 0.4 высоты облачка');
    assert.ok(zoom4.iconSize > zoom2.iconSize, 'иконка растёт вместе с облачком');
    drawCloudIcon(ctx, { kind: 'emoji', text: '💡' }, 0, 0, zoom2.iconSize, '#111', () => null);
    drawCloudIcon(ctx, { kind: 'emoji', text: '💡' }, 0, 0, zoom4.iconSize, '#111', () => null);
    assert.equal(fonts.length, 2);
    assert.ok(fonts[0]?.startsWith('18px '), 'эмодзи-иконка 18 px на 112×44');
    assert.ok(fonts[1]?.startsWith('35px '), 'эмодзи-иконка 35 px на 224×88');
  });

  it('кегль надписи подбирается по мере и растёт с облачком (не фиксирован 12, волна 25)', () => {
    const measure = (text: string, fontPx: number): number => text.length * 0.6 * fontPx;
    const small = cloudFillMetrics(112, 44, 'Москва', measure);
    const big = cloudFillMetrics(224, 88, 'Москва', measure);
    assert.ok(small.fontPx > 12, 'на 112×44 кегль вырос с 12');
    assert.ok(big.fontPx > small.fontPx, 'на 224×88 кегль больше');
    assert.equal(small.fontPx % 2, 0);
    assert.equal(big.fontPx % 2, 0);
    assert.ok(small.fontPx <= 64 && big.fontPx <= 64);
  });
});

describe('кэши наполнения облачка (волна 25)', () => {
  interface TestNode {
    title: string;
    bold: boolean;
    italic: boolean;
    textCache: CloudFillTextCache;
  }

  function fakeMeasureContext(fonts: string[]): CanvasRenderingContext2D {
    let current = '';
    return {
      save(): void {},
      restore(): void {},
      get font(): string {
        return current;
      },
      set font(value: string) {
        current = value;
      },
      measureText(text: string): { width: number } {
        fonts.push(current);
        const size = Number(/(\d+)px/.exec(current)?.[1] ?? 12);
        return { width: text.length * 0.6 * size };
      },
    } as unknown as CanvasRenderingContext2D;
  }

  it('measureFillText: без offscreen-канваса меряет переданным ctx и кэширует по `fontSpec|text`', () => {
    const cache = new Map<string, number>();
    const fonts: string[] = [];
    const ctx = fakeMeasureContext(fonts);
    const width = measureFillText('Москва', '600 12px sans-serif', cache, ctx);
    assert.equal(width, 6 * 0.6 * 12);
    assert.equal(measureFillText('Москва', '600 12px sans-serif', cache, ctx), width);
    assert.equal(fonts.length, 1, 'повторный замер берётся из кэша по fontSpec|text');
    assert.ok(cache.has('600 12px sans-serif|Москва'));
    assert.equal(measureFillText('Москва', '400 12px sans-serif', cache, ctx), width);
    assert.equal(fonts.length, 2, 'другой шрифт — другой ключ кэша');
    assert.equal(
      measureFillText('Москва', '600 12px sans-serif', new Map(), null),
      0,
      'без контекста — 0',
    );
  });

  it('смена начертания узла пересчитывает наполнение (fillKey включает weight/italic)', () => {
    const cache = new Map<string, number>();
    const fonts: string[] = [];
    const ctx = fakeMeasureContext(fonts);
    const node: TestNode = {
      title: 'Москва',
      bold: false,
      italic: false,
      textCache: { fillKey: '', fill: null },
    };
    const normal = fillMetricsForNode(node, 112, 44, 'sans-serif', cache, ctx);
    assert.equal(node.textCache.fillKey, 'Москва|112|44|400|');
    const calls = fonts.length;
    assert.ok(calls > 0, 'первый расчёт измерил текст');
    assert.equal(fillMetricsForNode(node, 112, 44, 'sans-serif', cache, ctx), normal);
    assert.equal(fonts.length, calls, 'тот же стиль — кэш узла без замеров');
    node.bold = true;
    node.italic = true;
    const boldItalic = fillMetricsForNode(node, 112, 44, 'sans-serif', cache, ctx);
    assert.equal(node.textCache.fillKey, 'Москва|112|44|600|italic ');
    assert.notEqual(boldItalic, normal, 'смена начертания — метрики пересчитаны');
    assert.ok(fonts.length > calls, 'начертание перемерено');
    assert.ok(
      fonts.slice(calls).every((font) => font.startsWith('italic 600 ')),
      'новые замеры — жирный курсив',
    );
  });

  it('сброс fillKey/fill (applyNodeDetails) заставляет пересчитать метрики полотна', () => {
    const cache = new Map<string, number>();
    const fonts: string[] = [];
    const ctx = fakeMeasureContext(fonts);
    const node: TestNode = {
      title: 'Москва',
      bold: true,
      italic: true,
      textCache: { fillKey: '', fill: null },
    };
    const first = fillMetricsForNode(node, 112, 44, 'sans-serif', cache, ctx);
    node.textCache.fillKey = '';
    node.textCache.fill = null;
    const second = fillMetricsForNode(node, 112, 44, 'sans-serif', cache, ctx);
    assert.notEqual(second, first, 'кэш узла сброшен — метрики посчитаны заново');
    assert.equal(node.textCache.fillKey, 'Москва|112|44|600|italic ');
    assert.deepEqual(second, first, 'при тех же размерах и стиле метрики совпадают');
  });
});

/** Точное сравнение с допуском (плавающая арифметика геометрии стрелки). */
function near(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≠ ${expected}`);
}

describe('arrowHeadGeometry (стрелки направления связей, волна 10)', () => {
  // Волна 31: облачко — пилюля (скругление = половина высоты, как cloudCornerRadius).
  const cloud = (halfWidth: number, halfHeight: number) => ({
    halfWidth,
    halfHeight,
    radius: 0,
    cornerRadius: halfHeight,
  });
  // Прямоугольная форма (cornerRadius = 0) — угол, а не дуга.
  const rect = (halfWidth: number, halfHeight: number) => ({
    halfWidth,
    halfHeight,
    radius: 0,
    cornerRadius: 0,
  });
  const point = (radius: number) => ({ halfWidth: 0, halfHeight: 0, radius, cornerRadius: 0 });

  it('облачка: остриё на границе цели, стрелка направлена от источника к цели', () => {
    const arrow = arrowHeadGeometry(0, 0, 1000, 0, cloud(60, 25), cloud(80, 30), 1);
    assert.ok(arrow !== null);
    near(arrow.tipX, 920);
    near(arrow.tipY, 0);
    near(arrow.leftX, 910);
    near(arrow.rightX, 910);
    near(arrow.leftY, 4.5);
    near(arrow.rightY, -4.5);
    // Обратное направление — остриё у другого конца, тот же наклон к цели.
    const back = arrowHeadGeometry(1000, 0, 0, 0, cloud(80, 30), cloud(60, 25), 1);
    assert.ok(back !== null);
    near(back.tipX, 60);
    near(back.leftX, 70);
  });

  it('длина и ширина стрелки — экранные px: при зуме 2 графовые размеры вдвое меньше', () => {
    const arrow = arrowHeadGeometry(0, 0, 1000, 0, cloud(60, 25), cloud(80, 30), 2);
    assert.ok(arrow !== null);
    near(arrow.tipX, 920);
    near(arrow.tipX - arrow.leftX, 5, 1e-6);
    near((arrow.tipX - arrow.leftX) * 2, 10, 1e-6);
    near((arrow.leftY - arrow.tipY) * 2, 4.5, 1e-6);
  });

  it('режим точек: остриё на границе радиуса цели, учитывается радиус источника', () => {
    const arrow = arrowHeadGeometry(0, 0, 100, 0, point(5), point(15), 1);
    assert.ok(arrow !== null);
    near(arrow.tipX, 85);
    near(arrow.leftX, 75);
    near(arrow.leftY, 4.5);
    // Короткий видимый отрезок укорачивает стрелку.
    const short = arrowHeadGeometry(0, 0, 18, 0, point(5), point(5), 1);
    assert.ok(short !== null);
    near(short.tipX, 13);
    near(short.tipX - short.leftX, 8 * 0.9, 1e-6);
    near(short.leftY, 4.5 * 0.72, 1e-6);
    // Видимый отрезок меньше 4 экранных px — стрелки нет.
    assert.equal(arrowHeadGeometry(0, 0, 13, 0, point(5), point(5), 1), null);
  });

  it('очень дальняя линия: у цели та же стрелка 10 px, без переполнения', () => {
    const arrow = arrowHeadGeometry(0, 0, 1e7, 0, cloud(60, 25), cloud(80, 30), 1);
    assert.ok(arrow !== null);
    assert.ok(Number.isFinite(arrow.tipX) && Number.isFinite(arrow.leftX));
    near(arrow.tipX, 1e7 - 80, 1e-3);
    near(arrow.tipX - arrow.leftX, 10, 1e-6);
    near(arrow.leftY, 4.5, 1e-6);
  });

  it('диагональ: остриё на прямоугольной границе цели (cornerRadius = 0), основание перпендикулярно оси', () => {
    const arrow = arrowHeadGeometry(0, 0, 100, 100, rect(20, 20), rect(20, 20), 1);
    assert.ok(arrow !== null);
    const clear = 20 / Math.SQRT1_2;
    near(arrow.tipX, 100 - clear * Math.SQRT1_2, 1e-6);
    near(arrow.tipY, 100 - clear * Math.SQRT1_2, 1e-6);
    const baseX = (arrow.leftX + arrow.rightX) / 2;
    const baseY = (arrow.leftY + arrow.rightY) / 2;
    near(arrow.tipX - baseX, 10 * Math.SQRT1_2, 1e-6);
    near(arrow.tipY - baseY, 10 * Math.SQRT1_2, 1e-6);
    const half = Math.hypot(arrow.leftX - arrow.rightX, arrow.leftY - arrow.rightY) / 2;
    near(half, 4.5, 1e-6);
    // Основание стрелки по нормали к направлению (скалярное произведение 0).
    const dot =
      (arrow.leftX - baseX) * (arrow.tipX - baseX) +
      (arrow.leftY - baseY) * (arrow.tipY - baseY);
    near(dot, 0, 1e-6);
  });

  it('нулевая длина и некорректный масштаб не ломают геометрию', () => {
    assert.equal(arrowHeadGeometry(5, 5, 5, 5, cloud(10, 10), cloud(10, 10), 1), null);
    const fallback = arrowHeadGeometry(0, 0, 100, 0, cloud(10, 10), cloud(10, 10), 0);
    assert.ok(fallback !== null);
    near(fallback.tipX - fallback.leftX, 10);
  });

  it('пилюля: остриё на дуге контура облачка, а не в углу прямоугольника (волна 31)', () => {
    // Облачко 120×60 (степень 10–14): полуширина 60, полувысота 30, скругление 30 —
    // торцы-полукруги с центрами (±30, 0); направление луча чуть выше горизонтали.
    const pill = cloud(60, 30);
    const tx = 1000;
    const ty = 300;
    const dist = Math.hypot(tx, ty);
    const ux = tx / dist;
    const uy = ty / dist;
    const arrow = arrowHeadGeometry(0, 0, tx, ty, cloud(60, 30), pill, 1);
    assert.ok(arrow !== null);
    // Луч выходит через дугу правого торца: центр дуги (tx − 30, ty), радиус 30.
    const capX = tx - Math.sign(ux) * (pill.halfWidth - pill.cornerRadius);
    const capY = ty - Math.sign(uy) * (pill.halfHeight - pill.cornerRadius);
    near(Math.hypot(arrow.tipX - capX, arrow.tipY - capY), pill.cornerRadius, 1e-6);
    // Прямоугольная отсечка дала бы угол дальше от центра: остриё обязано быть
    // ближе к центру, чем граница прямоугольника.
    const rectClear = Math.min(pill.halfWidth / Math.abs(ux), pill.halfHeight / Math.abs(uy));
    const pillClear = Math.hypot(arrow.tipX - tx, arrow.tipY - ty);
    assert.ok(pillClear < rectClear - 1e-3, `пилюля ${pillClear} не ближе прямоугольника ${rectClear}`);
    // Остриё внутри габаритного прямоугольника и основание перпендикулярно оси.
    assert.ok(Math.abs(arrow.tipX - tx) <= pill.halfWidth + 1e-6);
    assert.ok(Math.abs(arrow.tipY - ty) <= pill.halfHeight + 1e-6);
    const baseX = (arrow.leftX + arrow.rightX) / 2;
    const baseY = (arrow.leftY + arrow.rightY) / 2;
    near((arrow.tipX - baseX) * uy - (arrow.tipY - baseY) * ux, 0, 1e-6);
  });
});
