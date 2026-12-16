/**
 * Ошибка 29894765 «Вкладка "События" не восстанавливает вид при возврате».
 *
 * Симптом: `view_mode` вкладки равен `activity`, в снимке вкладки есть
 * сохранённый отбор, но при открытии сети экран откатывается к карте. Корень —
 * локальный предикат `knownView` в `app.ts` знал только `structures`,
 * `chronicle`, `publications` (вид `activity` отбрасывался, восстановление
 * падало на legacy-ключ/карту).
 *
 * Контракт: перечень видов рабочего стола — ОДИН канонический список
 * (`WORKSPACE_VIEWS` в `state.ts`), предикат вида и правило «снимок вкладки →
 * legacy-ключ → карта» проверяются таблицей по КАЖДОМУ виду. Пропуск вида в
 * предикате (поведение до фикса) краснит таблицу, а не один случай.
 *
 * Плюс type-level сторож: вид рабочей области (`WorkspaceView`), режим вида в
 * снимке вкладки (`TabViewMode` main-процесса) и словарь экранных панелей
 * (`ActionPanel`) обязаны совпадать — иначе `view_mode` нового экрана не
 * сохранится, не прочитается или панель выпадет из палитры команд.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TabViewMode } from '../src/main/ipc/contract.js';
import type { ActionPanel } from '../src/renderer/lib/action-registry.js';
import {
  WORKSPACE_VIEWS,
  isWorkspaceView,
  resolveWorkspaceView,
  type WorkspaceView,
} from '../src/renderer/state.js';

/**
 * Явная таблица «вид → подпись»: ожидаемый состав перечислен литералами, а не
 * ссылкой на тот же массив, иначе проверка была бы вакуумной.
 */
const EXPECTED_VIEWS: ReadonlyArray<readonly [WorkspaceView, string]> = [
  ['map', 'Карта'],
  ['structures', 'Структуры'],
  ['chronicle', 'Дневник'],
  ['activity', 'События'],
  ['publications', 'Публикации'],
];

describe('восстановление вида рабочей области (ошибка 29894765)', () => {
  it('канонический список видов — ровно пять видов без повторов', () => {
    const actual = [...WORKSPACE_VIEWS].sort();
    const expected = EXPECTED_VIEWS.map(([view]) => view).sort();
    assert.deepEqual(actual, expected);
    assert.equal(new Set(WORKSPACE_VIEWS).size, WORKSPACE_VIEWS.length, 'вид не повторяется');
  });

  for (const [view, label] of EXPECTED_VIEWS) {
    it(`вид «${label}» (${view}) распознаётся и восстанавливается из снимка вкладки`, () => {
      assert.equal(isWorkspaceView(view), true, 'вид известен предикату');
      assert.equal(resolveWorkspaceView(view, null), view, 'снимок вкладки восстанавливается');
      assert.equal(resolveWorkspaceView(null, view), view, 'legacy-ключ — запасной путь');
      assert.equal(
        resolveWorkspaceView(view, 'structures'),
        view,
        'снимок вкладки сильнее legacy-ключа',
      );
      assert.equal(
        resolveWorkspaceView('structures', view),
        'structures',
        'известный снимок вкладки не перебивается legacy-ключом',
      );
    });
  }

  it('неизвестные значения и отсутствие снимков дают карту', () => {
    for (const value of [null, undefined, '', 'events', 'Activity', 'maps', ' activities']) {
      assert.equal(isWorkspaceView(value), false, `${String(value)} — не вид рабочего стола`);
    }
    assert.equal(resolveWorkspaceView(null, null), 'map');
    assert.equal(resolveWorkspaceView('', ''), 'map');
    assert.equal(resolveWorkspaceView('events', 'book'), 'map');
  });

  it('тип режима вида вкладки (main) и вид рабочей области не расходятся', () => {
    // Оба направления проверяет typecheck: вид только в одном union — ошибка типа.
    const asTabModes: readonly TabViewMode[] = WORKSPACE_VIEWS;
    const asWorkspaceViews: readonly WorkspaceView[] = asTabModes;
    assert.equal(asWorkspaceViews.length, WORKSPACE_VIEWS.length);
  });

  it('словарь экранных панелей действий совпадает со словарём видов', () => {
    // `ActionPanel` объявлен «одним словарём панелей» с `WorkspaceView`
    // (`action-registry.ts`): вид, добавленный только в один union, — ошибка типа.
    const asPanels: readonly ActionPanel[] = WORKSPACE_VIEWS;
    const backToViews: readonly WorkspaceView[] = asPanels;
    assert.equal(backToViews.length, WORKSPACE_VIEWS.length);
  });
});
