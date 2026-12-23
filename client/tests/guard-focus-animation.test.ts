/**
 * Сторож плавной смены фокуса на карте (спека «FLIP-анимация холста», задача
 * e9f0af94).
 *
 * Правило: длительности и сглаживание фазовой хореографии задаются ТОЛЬКО
 * токенами `--anim-focus-*` (`styles/tokens.css`), а не магическими числами в
 * коде. Оркестратор `canvas/transition.ts` читает их через `getComputedStyle`,
 * поэтому:
 *   1. в модуле перехода нет числовых `…ms` и числовых `duration`;
 *   2. сами токены объявлены в `:root` и обнуляются при
 *      `prefers-reduced-motion: reduce` — иначе reduce-motion пришлось бы
 *      дублировать веткой в коде.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readRendererCss } from './renderer-css.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRANSITION = path.join(CLIENT_ROOT, 'src', 'renderer', 'canvas', 'transition.ts');
const CANVAS = path.join(CLIENT_ROOT, 'src', 'renderer', 'canvas', 'canvas.ts');

/** Токены, которыми живёт фазовая хореография и проявление при смене сети. */
const TOKENS = [
  '--anim-focus-flight',
  '--anim-focus-settle',
  '--anim-focus-fade',
  '--anim-focus-ease',
  '--anim-network-reveal',
] as const;

/** Строка — комментарий? (в пояснениях единицы и имена токенов допустимы). */
function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

describe('guard: плавная смена фокуса — длительности из токенов', () => {
  it('в canvas/transition.ts нет магических ms и числовых duration', () => {
    const source = fs.readFileSync(TRANSITION, 'utf8');
    const offenders: string[] = [];
    source.split('\n').forEach((line, index) => {
      if (isComment(line)) return;
      if (/\b\d+(?:\.\d+)?ms\b/.test(line)) offenders.push(`${index + 1}: ${line.trim()}`);
      if (/\bduration:\s*\d/.test(line)) offenders.push(`${index + 1}: ${line.trim()}`);
    });
    assert.deepEqual(
      offenders,
      [],
      'длительности фаз задаются токенами --anim-focus-*, а не числами в коде',
    );
  });

  it('токены объявлены в :root и обнулены при prefers-reduced-motion', () => {
    const css = readRendererCss();
    // Корневые токены читаются из собранного CSS: блоки тем в Vite-ассете
    // ЕСТЬ (`[data-theme='current']`, `[data-mode='light'|'dark']`), а вот
    // старой однотемной формы `[data-theme='dark'] {` в нём не осталось
    // (ADR de24adef). Прежний срез по этому маркеру молча терялся — ревизия
    // задачи 2bf4b53e; граница теперь блок reduced-motion.
    const rootEnd = css.indexOf('@media (prefers-reduced-motion: reduce)');
    const root = css.slice(0, rootEnd === -1 ? css.length : rootEnd);
    for (const token of TOKENS) {
      assert.match(root, new RegExp(`${token}\\s*:`), `${token} не объявлен в :root styles.css`);
    }
    const reducedEnd = css.indexOf('prefers-reduced-motion: reduce');
    assert.ok(reducedEnd >= 0, 'нет блока prefers-reduced-motion: reduce');
    const reduced = css.slice(reducedEnd);
    for (const token of ['--anim-focus-flight', '--anim-focus-settle', '--anim-focus-fade', '--anim-network-reveal']) {
      assert.match(
        reduced,
        new RegExp(`${token}\\s*:\\s*0ms`),
        `${token} не обнулён при prefers-reduced-motion — reduce-motion пришлось бы дублировать в коде`,
      );
    }
  });

  // Дефект 1 приёмки e9f0af94: новый фокус мелькал в центре, потому что между
  // пересборкой фокус-облачка и стартом перехода стоял `await` — браузер успевал
  // нарисовать кадр с новым содержимым, пока переход ещё не спрятал его.
  // Инвариант: пересборка и `playFocusTransition` обязаны быть в одной
  // синхронной задаче.
  it('canvas.ts: между пересборкой фокуса и стартом перехода нет await', () => {
    const source = fs.readFileSync(CANVAS, 'utf8');
    const start = source.indexOf('renderFocusRow(focus);');
    const end = source.indexOf('playFocusTransition(host, snapshot');
    assert.ok(start >= 0, 'в canvas.ts не найдена пересборка фокус-облачка');
    assert.ok(end > start, 'в canvas.ts не найден запуск перехода после пересборки');
    const between = source.slice(start, end);
    assert.ok(
      !/\bawait\b/.test(between),
      'между renderFocusRow и playFocusTransition есть await — новый фокус мелькнёт в центре до начала полёта',
    );
  });

  // Смена мыслесети — не хореография смены фокуса: прежний расклад убирается
  // одномоментно, а новый проявляется ОДНИМ общим fade-in. Фокус-переход на
  // смене сети не играется (задача 70a99f09).
  it('canvas.ts: смена сети гасит фокус-анимацию и запускает общее проявление', () => {
    const source = fs.readFileSync(CANVAS, 'utf8');
    assert.match(
      source,
      /!networkChanged && \(focusChanged \|\| zoneAnimationPending\)/,
      'фокус-хореография обязана быть выключена при смене сети (networkChanged)',
    );
    assert.match(
      source,
      /playNetworkReveal\(host, drawLinksNow\)/,
      'первый рендер новой сети обязан запускать общее проявление расклада',
    );
    // Проявление — в той же синхронной задаче, что и пересборка.
    const start = source.indexOf('renderFocusRow(focus);');
    const end = source.indexOf('playNetworkReveal(host, drawLinksNow)');
    assert.ok(start >= 0 && end > start, 'не найдена связка пересборки и проявления');
    assert.ok(
      !/\bawait\b/.test(source.slice(start, end)),
      'между пересборкой и проявлением есть await — расклад мелькнёт до проявления',
    );
  });

  // Пока предыдущий асинхронный рендер ждёт данные, новый триггер делает его
  // устаревшим: право перерисовать DOM — только у самого свежего рендера. Без
  // этого обе дорисовки пересобирали карту по очереди (мелькание при загрузке
  // сети, задача 70a99f09).
  it('canvas.ts: устаревший рендер не трогает DOM (последний рендер выигрывает)', () => {
    const source = fs.readFileSync(CANVAS, 'utf8');
    assert.match(
      source,
      /const generation = \+\+renderGeneration;/,
      'каждый рендер обязан получить своё поколение',
    );
    const guard = source.indexOf('if (generation !== renderGeneration) return;');
    const paint = source.indexOf('renderFocusRow(focus);');
    assert.ok(guard >= 0, 'нет проверки поколения рендера');
    assert.ok(paint > guard, 'проверка поколения обязана стоять ДО пересборки DOM');
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '77fa9e605f3cc171';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'в canvas/transition.ts нет магических ms и числовых duration', hash: '60715e44a4bbfd11' },
  { name: 'токены объявлены в :root и обнулены при prefers-reduced-motion', hash: '3051f5d500d76197' },
  { name: 'canvas.ts: между пересборкой фокуса и стартом перехода нет await', hash: '846503001b759291' },
  { name: 'canvas.ts: смена сети гасит фокус-анимацию и запускает общее проявление', hash: '4d02b4462a8cb0e3' },
  { name: 'canvas.ts: устаревший рендер не трогает DOM (последний рендер выигрывает)', hash: '6d0d4f704a4dc3ff' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-focus-animation.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
