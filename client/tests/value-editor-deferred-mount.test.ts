/**
 * Регресс ошибки 4275cebe: дефолт свойства-связи в редакторе типа (и в
 * редакторе свойства) показывал сырой id цели, пока значение не правили
 * руками. Причина — `refreshAfterRefs` в `buildLinkValueEditor` перерисовывал
 * поле после асинхронного резолва подписей только при `root.isConnected`, а
 * панели обоих редакторов строят таблицу ДО монтирования диалога: резолв
 * успевал завершиться у отсоединённого поля, и его результат выбрасывался.
 *
 * Тест воспроизводит именно этот порядок: поле собрано отсоединённым, резолв
 * имени завершается, и только потом поле попадает в документ. Подпись чипа
 * обязана быть именем цели сразу после монтирования, без правки значения
 * (запуск `save` не происходит).
 *
 * Харнесс — общий DOM-шим (Node, без jsdom), как в
 * `link-default-ownerless.test.ts`; `etn.thoughts.resolve` отвечает сразу.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NETWORK_ID = 'n1';
const TARGET_ID = 'target-1';
const TARGET_TITLE = 'Сосед круга 2b';

let sharedWindow: Record<string, unknown> = {};

/** Установка шима: document/window + `etn.thoughts.resolve` с именем цели. */
function installShim(): { body: ShimElement } {
  if ((globalThis as any).document === undefined) {
    (globalThis as any).document = {
      createElement: (tag: string) => new ShimElement(tag),
      createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
      documentElement: { style: {} },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => undefined,
      querySelector: () => null,
      activeElement: null,
      body: new ShimElement('body'),
    };
  }
  sharedWindow = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
  const etnApi = sharedWindow['etn'] as Record<string, unknown>;
  etnApi['thoughts'] = {
    findDuplicates: async () => [],
    resolve: async (_n: string, ids: string[]) =>
      ids.map((id) => ({
        id,
        title: id === TARGET_ID ? TARGET_TITLE : `Title of ${id}`,
        type_id: null,
        icon: null,
        icon_kind: 'emoji',
        icon_attachment_id: null,
        active: true,
        marked_for_deletion: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
      })),
  };
  if (etnApi['system'] === undefined) etnApi['system'] = {};
  (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });
  sharedWindow['innerWidth'] = 1024;
  sharedWindow['innerHeight'] = 768;
  sharedWindow['setTimeout'] = setTimeout;
  sharedWindow['clearTimeout'] = clearTimeout;
  sharedWindow['addEventListener'] = () => undefined;
  sharedWindow['removeEventListener'] = () => undefined;
  sharedWindow['dispatchEvent'] = () => undefined;
  return { body: (globalThis as any).document.body as ShimElement };
}

/** Даёт осесть асинхронной цепочке резолва подписей. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

/** Все мини-облачка `.prop-ref-cloud` в поддереве. */
function findAllClouds(root: ShimElement): ShimElement[] {
  const out: ShimElement[] = [];
  const walk = (node: ShimElement): void => {
    if (node.className.split(' ').includes('prop-ref-cloud')) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

/** Свойство-определение owner-less поля (дефолт привязки). */
const definition = {
  property_id: 'lk-prop',
  key: 'категория софта',
  value_type: 'link',
  config: {},
  required: false,
  inherited: false,
  defined_on: 'thought_type',
  defined_on_name: 'Тест',
};

describe('buildLinkValueEditor — дефолт связи переживает отложенное монтирование (4275cebe)', () => {
  it('чип показывает имя цели после монтирования, хотя резолв завершился до него', async () => {
    const { body } = installShim();
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const saved: unknown[] = [];
    const editor = buildLinkValueEditor({
      networkId: NETWORK_ID,
      definition: definition as any,
      // Дефолт привязки: только id, подпись догружается резолвом.
      values: [
        {
          link_id: '',
          target_id: TARGET_ID,
          target_title: null,
          target_type_id: null,
          comment: null,
        },
      ],
      save: async (next) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    // Панель «Свойства» собрана, но диалог её ещё не смонтировал.
    editor.isConnected = false;
    await flush();
    assert.equal(saved.length, 0, 'построение поля не пишет значение');

    // Диалог монтирует готовую панель — чип обязан быть уже подписан.
    body.append(editor);
    await flush();

    const clouds = findAllClouds(editor);
    assert.equal(clouds.length, 1, 'чип единственной цели дефолта');
    assert.equal(
      clouds[0]!.getAttribute('aria-label'),
      TARGET_TITLE,
      'подпись чипа — имя цели, а не сырой id',
    );
    assert.equal(
      clouds[0]!.findAll((node) => node.classList.contains('prc-title'))[0]?.textContent,
      TARGET_TITLE,
      'видимый текст чипа — имя цели',
    );
  });
});
