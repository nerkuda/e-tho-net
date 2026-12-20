/**
 * Сторож видимости чек-боксов task-списков (ошибка 5c6cc7d3, версия 0.15.1).
 *
 * Правило. Чек-бокс `- [ ]` / `- [x]` — это ИНДИКАТОР состояния, который рисует
 * единый рендерер `@etn/markdown` (`<input class="task-list-item-checkbox" …
 * disabled>`; класс правки `cm-md-task-checkbox` ставит `editor/md-live.ts`).
 * Его вид обязан задаваться токенами темы БЕЗ приглушения:
 *   1. `opacity: 1` — вендор (`@layer wa-native`) приглушает отключённый
 *      контрол до 0.5, и рамка `--border-strong` растворялась в фоне (в тёмной
 *      теме чек-боксы были не видны);
 *   2. контур — `--text-dim` (контраст как у вторичного текста), заливка —
 *      `--surface-2`, у отмеченного — `--accent` и галочка `--accent-fg`;
 *   3. цвета — только `var(--…)`, без hex-литералов;
 *   4. селектор — по классу рендерера БЕЗ класса-хоста: правило вида живёт в
 *      одном месте, а хостов просмотра много (просмотр комментария и
 *      хронологии через `.md-field-view.comment-view`, вложения, документ
 *      публикации, попап предпросмотра — `.comment-view`; лента «Дневника» —
 *      собственный `.diary-body`). Привязка к одному хосту оставила бы
 *      остальные с приглушённым вендорским видом (класс, а не случай — стандарт
 *      deb29881, прецедент 49ebba76).
 *
 * Поведенческая часть подтверждает, что класс в CSS — это именно класс,
 * который эмитит единый рендерер (рендерер переименует класс — сторож
 * покраснеет), и что список задач получает `contains-task-list`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { renderMarkdown } from '@etn/markdown';

import { readRendererCss } from './renderer-css.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/** CSS рендерера в порядке манифеста (тот же бандл, что видит клиент). */
const CSS = readRendererCss();

/** Блочные комментарии → пробелы (номера строк сохраняются). */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

interface CssRule {
  /** Текст до `{` (селекторы через запятую). */
  prelude: string;
  /** Всё между `{` и `}`. */
  body: string;
}

/** Правила верхнего уровня, в чьём селекторе есть подстрока `needle`. */
function rulesWith(needle: string): CssRule[] {
  const code = stripComments(CSS);
  const out: CssRule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of code.matchAll(re)) {
    const prelude = m[1]!.trim();
    if (prelude.includes(needle)) out.push({ prelude, body: m[2]! });
  }
  return out;
}

/** Коллекция правил: склеенный prelude (нормализованные пробелы). */
function preludeOf(rule: CssRule): string {
  return rule.prelude.replace(/\s+/g, ' ').trim();
}

/** Правило целится в элемент списка (ul/ol/li), а не в слово с «li» внутри. */
function isListRule(rule: CssRule): boolean {
  return rule.prelude
    .split(',')
    .some((sel) => /(?:^|[\s>+~])(?:ul|ol|li)(?=$|[\s.:#[>+~])/.test(sel.trim()));
}

describe('guard: видимость чек-боксов task-списков (5c6cc7d3)', () => {
  const cssClass = 'task-list-item-checkbox';

  it('рендерер эмитит класс, на который опираются стили', () => {
    const html = renderMarkdown('- [ ] снятая\n- [x] отмеченная');
    assert.match(html, /class="task-list-item-checkbox"/, 'чек-бокс несёт класс рендерера');
    assert.match(html, /class="contains-task-list"/, 'список задач помечен contains-task-list');
    assert.match(html, /class="task-list-item"/, 'пункт задачи помечен task-list-item');
    assert.ok(
      html.includes('type="checkbox" disabled'),
      'чек-бокс задачи отключён (индикатор состояния, не контрол)',
    );
  });

  it('вид чек-бокса задан токенами без приглушения и без класса-хоста', () => {
    const rules = rulesWith(cssClass);
    assert.ok(rules.length > 0, `в CSS нет правил для .${cssClass}`);

    const base = rules.find(
      (r) => preludeOf(r).includes(`input.${cssClass}`) && !preludeOf(r).includes(':checked'),
    );
    assert.ok(base !== undefined, 'нет базового правила input.task-list-item-checkbox');
    const basePrelude = preludeOf(base);
    assert.ok(
      basePrelude.includes('.cm-md-task-checkbox'),
      'базовое правило обязано быть парным: класс правки cm-md-task-checkbox',
    );
    assert.ok(
      !basePrelude.includes('.comment-view') && !basePrelude.includes('.diary-body'),
      'селектор привязан к хосту: остальные места просмотра markdown останутся без вида',
    );
    assert.match(
      base.body,
      /(?:^|[\s;])opacity:\s*1\s*;/,
      'приглушение disabled (opacity: 0.5) обязано быть снято',
    );
    assert.match(
      base.body,
      /border-color:\s*var\(--text-dim\)/,
      'контур — токен --text-dim (контраст как у вторичного текста)',
    );
    assert.match(
      base.body,
      /background-color:\s*var\(--surface-2\)/,
      'заливка неотмеченного — токен --surface-2',
    );

    const checked = rules.find(
      (r) =>
        preludeOf(r).includes(`input.${cssClass}:checked`) &&
        preludeOf(r).includes('.cm-md-task-checkbox:checked'),
    );
    assert.ok(checked !== undefined, 'нет правила отмеченного состояния (просмотр + правка)');
    assert.match(
      checked.body,
      /border-color:\s*var\(--accent\)/,
      'контур отмеченного — токен --accent',
    );
    assert.match(
      checked.body,
      /background-color:\s*var\(--accent\)/,
      'заливка отмеченного — токен --accent (состояния различимы)',
    );
    assert.match(
      checked.body,
      /(?:^|[\s;])color:\s*var\(--accent-fg\)/,
      'галочка отмеченного — токен --accent-fg (currentColor вендорской :checked::after)',
    );
  });

  it('в правилах чек-бокса нет hex-литералов (цвет — только из темы)', () => {
    for (const rule of rulesWith(cssClass)) {
      assert.doesNotMatch(
        rule.body,
        /#[0-9a-fA-F]{3,8}\b/,
        `hex-литерал в правиле «${preludeOf(rule)}»: цвет обязан идти из токена`,
      );
    }
  });

  it('маркер списка снят ТОЛЬКО у пункта-задачи (обычный пункт смешанного списка его сохраняет)', () => {
    // Пачка 8 (задача 92c4ecf5): правило на ul/ol.contains-task-list гасило
    // маркеры у ВСЕХ пунктов списка, и обычный пункт смешанного списка
    // («- [ ] задача» + «- просто пункт») оставался без буллета.
    const lists = rulesWith('contains-task-list');
    assert.ok(
      lists.every((r) => !/list-style:\s*none/.test(r.body)),
      'снятие маркера не ставится на САМ список: иначе обычные пункты теряют буллет/номер',
    );
    const item = rulesWith('li.task-list-item').find((r) => /list-style:\s*none/.test(r.body));
    assert.ok(item !== undefined, 'нет правила list-style: none для li.task-list-item');
    assert.ok(
      !preludeOf(item).includes('.comment-view') && !preludeOf(item).includes('.diary-body'),
      'снятие маркера привязано к хосту: в остальных местах просмотра останется точка/номер',
    );
    // Отступы не едут (DoD 1): снятие маркера — признак пункта, а не раскладка.
    // Пункт-задача не получает собственных полей, полоса списка остаётся
    // вендорской (`@layer wa-native`) и одинаковой у смешанного списка, поэтому
    // текст пунктов встаёт на то же место. Свойства структурные — в светлой и
    // тёмной теме раскладка одна и та же (цвета тут не участвуют).
    assert.doesNotMatch(
      item.body,
      /(?:^|[\s;])(?:padding|margin)[-a-z]*\s*:/,
      'правило снятия маркера не задаёт полей пункту (отступы не должны ехать)',
    );
    const listRules = [...rulesWith('ul'), ...rulesWith('ol'), ...rulesWith('li')].filter(
      isListRule,
    );
    assert.ok(listRules.length > 0, 'не найдено ни одного правила элементов списка');
    for (const rule of listRules) {
      assert.doesNotMatch(
        rule.body,
        /(?:^|[\s;])padding[-a-z]*\s*:/,
        `правило «${preludeOf(rule)}» задаёт padding списку/пункту: отступ под маркер изменится`,
      );
    }
    // Разметка смешанного списка: обычный пункт — без `task-list-item`, значит
    // правило снятия маркера его не покрывает и он показывает маркер списка.
    const mixed = renderMarkdown('- [ ] задача\n- просто пункт');
    assert.match(mixed, /<ul class="contains-task-list">/, 'смешанный список помечен');
    assert.match(mixed, /<li class="task-list-item">/, 'пункт-задача помечен task-list-item');
    assert.match(
      mixed,
      /<li>просто пункт<\/li>/,
      'обычный пункт — без класса задачи, маркер списка не снят',
    );
    const ordered = renderMarkdown('1. [ ] задача\n2. просто пункт');
    assert.match(
      ordered,
      /<ol class="contains-task-list">/,
      'нумерованный смешанный список помечен',
    );
    assert.match(
      ordered,
      /<li>просто пункт<\/li>/,
      'обычный пункт нумерованного списка — с номером',
    );
  });

  it('каретка гаттера правки выровнена по ВЕРХНЕМУ краю строки (пачка 8)', () => {
    const rule = rulesWith('.cm-md-collapse-gutter .cm-gutterElement')[0];
    assert.ok(rule !== undefined, 'нет правила .cm-md-collapse-gutter .cm-gutterElement');
    assert.match(
      rule.body,
      /align-items:\s*flex-start/,
      'маркер — у верхнего края перенесённой строки, как в просмотре',
    );
    assert.doesNotMatch(
      rule.body,
      /align-items:\s*center/,
      'центр по вертикали уводил треугольник к середине длинной строки',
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
const SELF_SOURCE_SKELETON_HASH = 'f355fc2d000bb358';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'рендерер эмитит класс, на который опираются стили', hash: 'e761155b33756ac1' },
  { name: 'вид чек-бокса задан токенами без приглушения и без класса-хоста', hash: '63bb24618c89a887' },
  { name: 'в правилах чек-бокса нет hex-литералов (цвет — только из темы)', hash: '7f67f442288c64ec' },
  { name: 'маркер списка снят ТОЛЬКО у пункта-задачи (обычный пункт смешанного списка его сохраняет)', hash: 'ec1d5720b5f2ffd7' },
  { name: 'каретка гаттера правки выровнена по ВЕРХНЕМУ краю строки (пачка 8)', hash: 'c2f0acc1669df63c' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-task-checkbox-visibility.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
