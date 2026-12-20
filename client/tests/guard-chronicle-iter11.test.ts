/**
 * Сторож приёмки №11 (0.10.1, задача 45df70ed). Фиксирует структурные
 * инварианты, на которых держатся запреты поведения требования 165323a7
 * («Устойчивость»):
 *
 *  - сворачивание/разворачивание группы дат меняет ленту НА МЕСТЕ
 *    (`findDaySection` + `applyDayCollapsed`), а не полной пересборкой —
 *    иначе теряются фокус клавиатуры и позиция прокрутки (ошибки ab78e7b5,
 *    407b1827);
 *  - перерисовка ленты при правке записи/real-time сохраняет позицию прокрутки
 *    (`preserveScroll`, lib/ui/scroll-anchor.ts — уровень 1 тех.проекта
 *    1d48df6d: якорь по ключу строки вместо простого `scrollTop`);
 *  - фокусируемый узел поля «мысли» — кнопка «+ мысль» (`.diary-chip-add`),
 *    а не пустой контейнер привязок (ошибка 02b4d513).
 *
 * Сторож зелёный на исправленном коде и краснеет, если эти пути откатят.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER = resolve(import.meta.dirname, '..', 'src', 'renderer');
const CHRONICLE = readFileSync(resolve(RENDERER, 'screens', 'chronicle', 'chronicle.ts'), 'utf8');
const FEED_NAV = readFileSync(resolve(RENDERER, 'screens', 'chronicle', 'feed-nav.ts'), 'utf8');

describe('сторож: группы дат переключаются на месте, прокрутка и поле «мысли» (165323a7)', () => {
  it('сворачивание группы меняет её состояние на месте, без полной пересборки', () => {
    assert.match(
      CHRONICLE,
      /findDaySection\(feedList,\s*day\)/,
      'сворачивание ищет секцию дня в текущем DOM',
    );
    assert.match(
      CHRONICLE,
      /applyDayCollapsed\(section,\s*collapsed,\s*dayGroupLabels\(\)\)/,
      'сворачивание применяет состояние к существующей секции (in-place)',
    );
  });

  it('перерисовка ленты обновляет список инкрементально, не теряя прокрутку', () => {
    // Уровень 2 тех.проекта 1d48df6d: полная пересборка через preserveScroll
    // заменена keyed-сверкой — identity неизменных карточек держит прокрутку.
    assert.match(
      CHRONICLE,
      /reconcileKeyed\(list,\s*days,\s*\{/,
      'renderFeed обновляет ленту инкрементально (правка/real-time)',
    );
    assert.ok(
      !/preserveScroll\(feedWrap/.test(CHRONICLE),
      'полная пересборка ленты упразднена (уровень 2)',
    );
  });

  it('поле «мысли» в навигации — сама кнопка «+ мысль»', () => {
    assert.match(
      FEED_NAV,
      /querySelector<HTMLElement>\('\.diary-chip-add'\)/,
      'фокусируемый узел поля «мысли» — кнопка «+ мысль»',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '648179808f23ac17';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'сворачивание группы меняет её состояние на месте, без полной пересборки', hash: '99a7ad124c78fbfb' },
  { name: 'перерисовка ленты обновляет список инкрементально, не теряя прокрутку', hash: '614972200e8eb206' },
  { name: 'поле «мысли» в навигации — сама кнопка «+ мысль»', hash: 'fcda60315b74274a' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-chronicle-iter11.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
