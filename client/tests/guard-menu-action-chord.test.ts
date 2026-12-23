/**
 * Сторож требования `3cc99fb8` «Пункт меню показывает сочетание действия
 * реестра» (ошибка 2029119a).
 *
 * Держит три правила:
 * 1. Колонку сочетания рисует ТОЛЬКО общий словарь пунктов (`lib/menu.ts`):
 *    класс `.menu-item-chord` не появляется в других модулях рендерера, значит
 *    второго места сборки подписи нет.
 * 2. Пункты меню мысли и меню поля комментария несут `actionId`, и каждый
 *    `actionId` — id зарегистрированного действия (сверка с реестром после
 *    регистрации записей панелей и команд комментария).
 * 3. Самодельной склейки «Название (сочетание)» в подписях этих меню нет:
 *    сочетание — отдельная колонка, а не текст пункта.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ShimElement } from './dom-shim.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Ставит шим DOM, нужный импорту команд поля комментария. */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    body: new ShimElement('body'),
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.innerWidth = 1024;
  win.innerHeight = 768;
}

installShim();

const { getAction } = await import('../src/renderer/lib/action-registry.js');
const { initPanelCommands } = await import('../src/renderer/lib/panel-commands.js');
const { menuInternals } = await import('../src/renderer/canvas/context-menu.js');
const { buildCommentMenuItems } = await import('../src/renderer/editor/comment-commands.js');
const { store } = await import('../src/renderer/state.js');

initPanelCommands();

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/renderer',
);

/** Все `.ts`/`.tsx` модули рендерера (рекурсивно). */
function rendererSources(dir = RENDERER_ROOT, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) rendererSources(full, out);
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** Идентификаторы действий, которые меню мысли обязано подписывать. */
const THOUGHT_ACTION_IDS = [
  'thought.addParent',
  'thought.addChild',
  'thought.toggleActive',
  'thought.changeType',
  'thought.changeIcon',
  'thought.addAttachment',
  'thought.showEvents',
  'thought.findOnMap',
  'thought.togglePinned',
  'thought.delete',
];

/** Ошибка «сочетание вклеено в подпись пункта» (скобки с клавишами). */
function looksLikeChordInLabel(label: string): boolean {
  return /\((?:[^)]*\b(?:Ctrl|Alt|Shift|Meta|Cmd|Escape|Enter|Arrow|F\d{1,2})\b[^)]*)\)/.test(
    label,
  );
}

/** Исходник без комментариев: упоминание класса в документации — не сборка. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('сторож: сочетание в пункте меню — общий механизм', () => {
  it('колонку `.menu-item-chord` рисует только lib/menu.ts', () => {
    const offenders = rendererSources()
      .filter((file) => !file.endsWith(path.join('lib', 'menu.ts')))
      .filter((file) => withoutComments(fs.readFileSync(file, 'utf8')).includes('menu-item-chord'))
      .map((file) => path.relative(RENDERER_ROOT, file));
    assert.deepEqual(offenders, [], 'вторая точка сборки подписи сочетания недопустима');
  });

  it('каждый actionId меню мысли — зарегистрированное действие', () => {
    store.update({ networkId: 'net', activeView: 'map', focus: null, selection: [], editorTarget: null });
    const items = menuInternals.buildThoughtMenuItems(
      'net',
      { id: 'thought-menu-guard', title: 'Мысль', dir: 'siblings' },
      { findOnMapHandler: () => undefined },
    );
    const withAction = items.filter((item) => item.actionId !== undefined);
    const ids = withAction.map((item) => item.actionId as string);
    // Подменю «Добавить» — отдельный уровень: его пункты тоже с actionId.
    const add = items.find((item) => item.submenu !== undefined);
    assert.ok(add?.submenu !== undefined, 'подменю «Добавить» есть');
    ids.push(...add.submenu.map((item) => item.actionId).filter((id): id is string => id !== undefined));
    for (const id of THOUGHT_ACTION_IDS) {
      assert.ok(ids.includes(id), `у пункта ${id} есть actionId`);
      assert.ok(getAction(id) !== undefined, `actionId ${id} есть в реестре`);
    }
    for (const item of items) {
      assert.equal(
        looksLikeChordInLabel(item.label),
        false,
        `подпись «${item.label}» не склеивает сочетание`,
      );
    }
  });

  it('все зарегистрированные команды меню комментария несут actionId, сочетание — не в подписи', () => {
    const host = {
      getEditor: () => null,
      root: new ShimElement('div'),
    } as any;
    const items = buildCommentMenuItems(host);
    const commands = items.filter((item) => item.submenu === undefined && item.label !== '—');
    const registered = commands.filter((item) => item.actionId !== undefined);
    assert.ok(registered.length >= 20, 'подписаны все команды реестра контекста `comment-field`');
    for (const item of registered) {
      assert.ok(getAction(item.actionId as string) !== undefined, `actionId ${item.actionId} в реестре`);
    }
    for (const item of commands) {
      assert.equal(
        looksLikeChordInLabel(item.label),
        false,
        `подпись «${item.label}» не склеивает сочетание`,
      );
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '3d9193be1b0c6ae4';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'колонку `.menu-item-chord` рисует только lib/menu.ts', hash: 'd8d5918a28d8941f' },
  { name: 'каждый actionId меню мысли — зарегистрированное действие', hash: '3d961b2f45040674' },
  { name: 'все зарегистрированные команды меню комментария несут actionId, сочетание — не в подписи', hash: '72c52978a2e9a0d4' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-menu-action-chord.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
