/**
 * Диалог «Статистика мыслесети» (задача c69b078d, 0.9.1).
 *
 * Проверяются: модель строк таблицы (порядок, подписи, пустые разбивки у
 * онтологии, дневниковых записей и слоёв), нулевой кейс дневниковых записей,
 * итоговая строка по вложениям и сборка диалога на
 * DOM-шиме — заголовок из словаря, таблица фасада `lib/ui/table` и футер
 * «Закрыть». Числа приходят из подменённого `window.etn.networks.statistics`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { NetworkStats } from '@etn/shared';

import { ShimElement } from './dom-shim.js';
import { readRendererCss } from './renderer-css.js';

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
);

const FIXTURE: NetworkStats = {
  thought_types: 5,
  link_types: 3,
  properties: 7,
  thoughts: { total: 12, active: 9, inactive: 2, trashed: 1 },
  links: { total: 20, active: 18, inactive: 1, trashed: 1 },
  publications: { total: 6, active: 4, inactive: 1, trashed: 1 },
  diary_entries: 7,
  shelves: 3,
  tasks: { total: 4, open: 3, done: 1, subjects_active: 3, subjects_inactive: 1 },
  reminders: 2,
  layers: 2,
  attachments: { total: 5, files: 2, file_size_bytes: 1536 },
};

function installShim(): void {
  /** Элемент сетки Vaadin в шиме: фасад зовёт методы, которых у ShimElement нет. */
  const gridElement = (): ShimElement => {
    const el = new ShimElement('vaadin-grid') as ShimElement & {
      clearCache?: () => void;
      generateCellPartNames?: () => void;
      scrollToIndex?: (index: number) => void;
      getEventContext?: () => null;
    };
    el.clearCache = () => undefined;
    // Подсветка текущей строки (ошибка 85dea121) — лёгкая перегенерация частей
    // видимых ячеек вместо clearCache; фасад зовёт её на смене текущей строки.
    el.generateCellPartNames = () => undefined;
    el.scrollToIndex = () => undefined;
    el.getEventContext = () => null;
    return el;
  };
  (globalThis as any).document = {
    createElement: (tag: string) => (tag === 'vaadin-grid' ? gridElement() : new ShimElement(tag)),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    activeElement: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

installShim();

const { buildStatisticsRows, formatAttachmentsSummary, showNetworkStatisticsDialog } =
  await import('../src/renderer/screens/network-stats.js');
const { store } = await import('../src/renderer/state.js');

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Найти открытый диалог по классу подложки. */
function backdrop(): ShimElement {
  const found = body().children.find((c) => c.classList.contains('dialog-backdrop'));
  assert.ok(found !== undefined, 'диалог смонтирован');
  return found;
}

after(() => {
  body().replaceChildren();
  store.update({ networkId: null });
});

describe('модель строк статистики (c69b078d)', () => {
  it('порядок и подписи строк — по требованиям диалога', () => {
    const rows = buildStatisticsRows(FIXTURE);
    assert.deepEqual(
      rows.map((r) => r.label),
      [
        'Типы мыслей',
        'Типы связей',
        'Свойства мыслей',
        'Мысли',
        'Связи',
        'Публикации',
        'Дневниковые записи',
        'Задачи',
        'Напоминания',
        'Полки',
        'Слои',
      ],
    );
    assert.deepEqual(
      rows.map((r) => r.key),
      [
        'thought_types',
        'link_types',
        'properties',
        'thoughts',
        'links',
        'publications',
        'diary_entries',
        'tasks',
        'reminders',
        'shelves',
        'layers',
      ],
    );
  });

  it('разбивка заполнена только у мыслей, связей, публикаций и задач; у дневниковых записей, напоминаний, онтологии, полок и слоёв — пусто', () => {
    const byKey = new Map(buildStatisticsRows(FIXTURE).map((r) => [r.key, r]));
    for (const key of ['thought_types', 'properties', 'diary_entries', 'reminders', 'shelves', 'layers']) {
      const row = byKey.get(key)!;
      assert.equal(row.active, null, `${key}: нет разбивки`);
      assert.equal(row.inactive, null);
      assert.equal(row.trashed, null);
    }
    assert.deepEqual(byKey.get('thoughts'), {
      key: 'thoughts',
      label: 'Мысли',
      total: 12,
      active: 9,
      inactive: 2,
      trashed: 1,
    });
    assert.deepEqual(byKey.get('links'), {
      key: 'links',
      label: 'Связи',
      total: 20,
      active: 18,
      inactive: 1,
      trashed: 1,
    });
    assert.deepEqual(byKey.get('publications'), {
      key: 'publications',
      label: 'Публикации',
      total: 6,
      active: 4,
      inactive: 1,
      trashed: 1,
    });
    assert.deepEqual(byKey.get('diary_entries'), {
      key: 'diary_entries',
      label: 'Дневниковые записи',
      total: 7,
      active: null,
      inactive: null,
      trashed: null,
    });
    assert.deepEqual(byKey.get('shelves'), {
      key: 'shelves',
      label: 'Полки',
      total: 3,
      active: null,
      inactive: null,
      trashed: null,
    });
  });

  it('дневниковые записи: нулевое значение — строка видна, итог 0, разбивка пуста (0.17.3)', () => {
    const stats: NetworkStats = { ...FIXTURE, diary_entries: 0 };
    const row = new Map(buildStatisticsRows(stats).map((r) => [r.key, r])).get('diary_entries');
    assert.deepEqual(row, {
      key: 'diary_entries',
      label: 'Дневниковые записи',
      total: 0,
      active: null,
      inactive: null,
      trashed: null,
    });
  });

  it('строки «Задачи» и «Напоминания» показывают поля DTO (ошибка 7ccde558)', () => {
    // Данные нарочно расходятся с FIXTURE: у задач в колонках актуальности —
    // открытые/выполненные, а не subjects_active/subjects_inactive (для разбивки
    // по субъектам в пятиколоночном формате нет колонки).
    const stats: NetworkStats = {
      ...FIXTURE,
      tasks: { total: 10, open: 7, done: 3, subjects_active: 9, subjects_inactive: 1 },
      reminders: 4,
    };
    const byKey = new Map(buildStatisticsRows(stats).map((r) => [r.key, r]));
    assert.deepEqual(byKey.get('tasks'), {
      key: 'tasks',
      label: 'Задачи',
      total: 10,
      active: 7,
      inactive: 3,
      trashed: null,
    });
    assert.deepEqual(byKey.get('reminders'), {
      key: 'reminders',
      label: 'Напоминания',
      total: 4,
      active: null,
      inactive: null,
      trashed: null,
    });
  });

  it('итог по вложениям — «Вложений: N, файлов N, общий размер <размер>»', () => {
    assert.equal(
      formatAttachmentsSummary(FIXTURE),
      'Вложений: 5, файлов 2, общий размер 1,5 КБ',
    );
  });
});

describe('сборка диалога «Статистика мыслесети» (c69b078d)', () => {
  it('рисует заголовок из словаря, таблицу и футер «Закрыть»', async () => {
    let requestedNetwork: string | null = null;
    (globalThis as any).window.etn = {
      networks: {
        statistics: async (id: string): Promise<NetworkStats> => {
          requestedNetwork = id;
          return FIXTURE;
        },
      },
    };
    store.update({ networkId: 'net-1' });

    await showNetworkStatisticsDialog();

    assert.equal(requestedNetwork, 'net-1', 'запрошена статистика открытой сети');
    const dialog = backdrop();
    assert.equal(dialog.querySelector('.dialog-title')?.textContent, 'Статистика мыслесети');
    assert.ok(
      dialog.querySelector('.dialog-box')?.classList.contains('dialog-stats') === true,
      'диалог несёт модификатор ширины dialog-stats (ошибка 8ca000f0)',
    );
    assert.ok(
      dialog.flatText().includes('Вложений: 5, файлов 2, общий размер 1,5 КБ'),
      'итог по вложениям виден в теле диалога',
    );
    assert.ok(
      dialog.findAll('ui-table').length > 0 || dialog.findAll((n) => n.tagName === 'vaadin-grid').length > 0,
      'таблица фасада смонтирована в теле диалога',
    );
    // Состав под flex-правило ошибки 3ebd988f: диалог строит обёртку
    // `.admin-table-wrap` с таблицей фасада (`.ui-table`) прямым потомком —
    // иначе `:has(> .ui-table)` не сработает и таблица снова получит
    // неопределённую высоту.
    const statsWrap = dialog.querySelector('.admin-table-wrap');
    assert.ok(
      statsWrap !== null &&
        statsWrap.children.some((child) => child.classList.contains('ui-table')),
      'диалог кладёт таблицу фасада (`.ui-table`) прямым потомком `.admin-table-wrap`',
    );
    // Строка дневниковых записей доехала до таблицы диалога: строго между
    // «Публикации» и «Задачи», с итогом из DTO и пустой разбивкой (0.17.3).
    const grid = dialog.findAll((n) => n.tagName === 'vaadin-grid')[0] as
      | (ShimElement & { items?: unknown[] })
      | undefined;
    const rows = (grid?.items ?? []) as Array<{
      key: string;
      label: string;
      total: number;
      active: number | null;
      inactive: number | null;
      trashed: number | null;
    }>;
    const diaryIndex = rows.findIndex((r) => r.key === 'diary_entries');
    assert.ok(diaryIndex > 0, 'строка diary_entries есть в таблице диалога');
    assert.equal(rows[diaryIndex - 1]?.key, 'publications');
    assert.equal(rows[diaryIndex + 1]?.key, 'tasks');
    assert.equal(rows[diaryIndex]?.label, 'Дневниковые записи');
    assert.equal(rows[diaryIndex]?.total, 7);
    assert.equal(rows[diaryIndex]?.active, null);
    assert.equal(rows[diaryIndex]?.inactive, null);
    assert.equal(rows[diaryIndex]?.trashed, null);
    const labels = dialog
      .findAll((n) => n.classList.contains('ui-btn'))
      .map((n) => n.textContent);
    assert.ok(labels.includes('Закрыть'), 'в футере есть «Закрыть»');
  });

  it('ширина формы — 650px токеном, шапка таблицы переносит строки (8ca000f0)', () => {
    // Ширина — тот же `--dialog-w`, что у ролей размера, но от токена; селектор
    // модификатора перебивает правило роли по специфичности.
    assert.match(
      readRendererCss(),
      /\.dialog-box\[data-dialog-size\]\.dialog-stats\s*\{[^}]*--dialog-w:\s*var\(--dialog-w-stats\)/s,
      'ширина диалога статистики не задана модификатором dialog-stats',
    );
    assert.match(
      readFileSync(path.join(RENDERER_ROOT, 'styles', 'tokens.css'), 'utf8'),
      /--dialog-w-stats:\s*650px\s*;/,
      'ширина 650px обязана быть токеном --dialog-w-stats, а не литералом',
    );
    // Длинные заголовки колонок переносятся: шапке таблицы статистики разрешён
    // перенос (иначе nowrap распирает узкие колонки значений, грабли f2a047ee).
    assert.match(
      readFileSync(path.join(RENDERER_ROOT, 'lib', 'ui', 'table.css'), 'utf8'),
      /\.dialog-stats \.ui-table \.ui-table-grid::part\(header-cell\)\s*\{[^}]*white-space:\s*normal/s,
      'шапке таблицы статистики не разрешён перенос строк',
    );
  });

  it('CSS-правило .admin-table-wrap:has(> .ui-table) — flex-колонка (ограниченная высота таблицы, ошибка 3ebd988f)', () => {
    // Корень ошибки 3ebd988f: `.admin-table-wrap` ограничивает высоту только
    // `max-height` (неопределённая высота), поэтому `.ui-table { height: 100% }`
    // не разрешается, и вендорская сетка держит свою `:host { height: 400px }`
    // поверх потолка 380px: у обёртки полоса прокрутки, у `#table` вторая, а
    // Vaadin снимает/возвращает рамку последней строки по `overflow~='bottom'`
    // — бесконечная перераскладка. Flex-колонка на обёртке даёт `.ui-table`
    // определённую высоту и единственную полосу прокрутки — внутри сетки, как
    // в остальных списках фасада. Здесь проверяется само CSS-правило; то, что
    // диалог действительно собирает `.admin-table-wrap` с `.ui-table` внутри,
    // проверяет тест сборки выше.
    const dialogsCss = readFileSync(
      path.join(RENDERER_ROOT, 'styles', 'dialogs.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(
      dialogsCss,
      /\.admin-table-wrap:has\(\s*>\s*\.ui-table\s*\)\s*\{(?=[^}]*\bdisplay:\s*flex\b)(?=[^}]*\bflex-direction:\s*column\b)/s,
      'обёртка `.admin-table-wrap` с таблицей фасада обязана быть flex-колонкой',
    );
  });

  it('ошибка запроса показывается диалогом ошибки, а не пустой сводкой', async () => {
    body().replaceChildren();
    (globalThis as any).window.etn = {
      networks: {
        statistics: async () => {
          throw new Error('нет связи');
        },
      },
    };
    store.update({ networkId: 'net-1' });

    await showNetworkStatisticsDialog();

    const dialog = backdrop();
    assert.equal(dialog.querySelector('.dialog-title')?.textContent, 'Статистика мыслесети');
    assert.ok(dialog.flatText().includes('нет связи'), 'текст ошибки показан');
  });
});
