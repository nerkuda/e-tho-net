/**
 * Тесты контракта хелпера захватов `lib/lock-guard.ts` (ошибка `85edaad1`).
 *
 * Контракт {@link acquireOrShowBlocked}: «неудачный захват не блокирует работу»
 * — любая ошибка (включая бросок `requireNetworkId()` при закрытой сети)
 * оборачивается исходом `failed`, а не пробрасывается наружу. Вызывающие
 * (`trash.ts`, `comments.ts`, `editor.ts`, `property-manager.ts`,
 * `type-manager.ts`) навешивают `.then(...)` без `.catch`, поэтому исключение
 * из хелпера грозило unhandled rejection.
 *
 * Реальный `EditorView`/DOM не поднимается: нужен лишь минимальный шим для
 * `notice()` (тост в пустой ветке сбоя). Модуль `lock-guard.ts` тянет
 * `../app.js`, поэтому импорт — динамический, ПОСЛЕ установки шима.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { LockEntityType } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/** Минимальный `document`/`window` под `notice()` и косвенные чтения модулей. */
function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

shimDom();

const { store } = await import('../src/renderer/state.js');
const { acquireOrShowBlocked, blockedByLockMessage } = await import(
  '../src/renderer/lib/lock-guard.js'
);
const { setLang } = await import('../src/renderer/lib/i18n.js');

/**
 * Кладёт дублёр моста `etn`. `lib/etn.ts` читает мост лениво: при
 * определённом `window` — из `window.etn`, иначе из `globalThis.etn`
 * (шим `notice()` определяет `window` ради `setTimeout`). Пишем в оба места.
 */
function installEtn(locks: { acquire: (...args: string[]) => Promise<unknown> }): void {
  (globalThis as any).etn = { locks };
  const win = (globalThis as any).window;
  if (win !== undefined) win.etn = { locks };
}

describe('lock-guard: неудачный захват не блокирует (85edaad1)', () => {
  it('закрытая сеть: requireNetworkId внутри try → исход failed, без броска', async () => {
    const prevNetworkId = store.state.networkId;
    let acquireCalls = 0;
    installEtn({
      acquire: async () => {
        acquireCalls += 1;
        return {};
      },
    });
    // Сеть закрыта — `requireNetworkId()` бросает «Сеть не открыта.».
    store.update({ networkId: null });

    try {
      const outcome = await acquireOrShowBlocked('thought', 'thought-x');
      assert.equal(outcome.kind, 'failed', 'исход — failed, а не выброшенное исключение');
      assert.ok(outcome.kind === 'failed' && outcome.error instanceof Error, 'ошибка сохранена');
      assert.equal(acquireCalls, 0, 'сетевой вызов не делается без открытой сети');
    } finally {
      store.update({ networkId: prevNetworkId });
    }
  });

  it('открытая сеть: захват уходит на сервер и даёт исход acquired', async () => {
    const prevNetworkId = store.state.networkId;
    let acquireCalls = 0;
    installEtn({
      acquire: async (_net: string, entityType: string, entityId: string) => {
        acquireCalls += 1;
        return {
          id: 'lock-1',
          entity_type: entityType,
          entity_id: entityId,
          user_id: 'me',
          client_id: null,
          acquired_at_ms: 0,
        };
      },
    });
    store.update({ networkId: 'net-open' });

    try {
      const outcome = await acquireOrShowBlocked('thought', 'thought-y');
      assert.equal(outcome.kind, 'acquired');
      assert.equal(acquireCalls, 1, 'захват ушёл на сервер при открытой сети');
    } finally {
      store.update({ networkId: prevNetworkId });
    }
  });
});

describe('lock-guard: сообщение о захвате называет вид сущности (вложение)', () => {
  it('LOCKED на вложении: «вложение», а не общее «объект»', () => {
    const holder = {
      id: 'lock-a',
      entity_type: 'attachment',
      entity_id: 'attachment-1',
      user_id: 'user-1',
      client_id: null,
      acquired_at_ms: 0,
    };
    const message = blockedByLockMessage('attachment', holder);
    assert.match(message, /вложение/i, `ожидали вид «вложение», получили: ${message}`);
    assert.doesNotMatch(message, /объект/i, `общее «объект» недопустимо: ${message}`);
  });
});

describe('lock-guard: сообщение о захвате — вид сущности и порядок слов во всех языках', () => {
  const ENTITY_TYPES = [
    'thought',
    'link',
    'thought_type',
    'link_type',
    'property',
    'attachment',
    'comment',
  ] as const;

  const EXPECTED: Record<'ru' | 'en' | 'zh', Record<(typeof ENTITY_TYPES)[number], string>> = {
    ru: {
      thought: 'Эту мысль редактирует user-1 — поля заблокированы.',
      link: 'Эту связь редактирует user-1 — поля заблокированы.',
      thought_type: 'Этот тип мысли редактирует user-1 — поля заблокированы.',
      link_type: 'Этот тип связи редактирует user-1 — поля заблокированы.',
      property: 'Это свойство редактирует user-1 — поля заблокированы.',
      attachment: 'Это вложение редактирует user-1 — поля заблокированы.',
      comment: 'Этот комментарий редактирует user-1 — поля заблокированы.',
    },
    en: {
      thought: 'user-1 is editing this thought — fields are locked.',
      link: 'user-1 is editing this link — fields are locked.',
      thought_type: 'user-1 is editing this thought type — fields are locked.',
      link_type: 'user-1 is editing this link type — fields are locked.',
      property: 'user-1 is editing this property — fields are locked.',
      attachment: 'user-1 is editing this attachment — fields are locked.',
      comment: 'user-1 is editing this comment — fields are locked.',
    },
    zh: {
      thought: 'user-1 正在编辑此想法——字段已锁定。',
      link: 'user-1 正在编辑此链接——字段已锁定。',
      thought_type: 'user-1 正在编辑此想法类型——字段已锁定。',
      link_type: 'user-1 正在编辑此链接类型——字段已锁定。',
      property: 'user-1 正在编辑此属性——字段已锁定。',
      attachment: 'user-1 正在编辑此附件——字段已锁定。',
      comment: 'user-1 正在编辑此评论——字段已锁定。',
    },
  };

  function holderOf(entityType: string) {
    return {
      id: `lock-${entityType}`,
      entity_type: entityType,
      entity_id: `${entityType}-1`,
      user_id: 'user-1',
      client_id: null,
      acquired_at_ms: 0,
    };
  }

  /** Вернуть язык интерфейса в исходный после проверки перевода. */
  function withLang(code: string, run: () => void): void {
    try {
      setLang(code);
      run();
    } finally {
      setLang('ru');
    }
  }

  for (const lang of ['ru', 'en', 'zh'] as const) {
    it(`${lang}: полные строки для всех видов сущностей`, () => {
      withLang(lang, () => {
        for (const entityType of ENTITY_TYPES) {
          const message = blockedByLockMessage(entityType, holderOf(entityType));
          assert.equal(message, EXPECTED[lang][entityType], `${lang}/${entityType}: ${message}`);
        }
      });
    });
  }

  it('en: держатель — в начале, после «is editing» подпись вида — со строчной буквы', () => {
    withLang('en', () => {
      for (const entityType of ENTITY_TYPES) {
        const message = blockedByLockMessage(entityType, holderOf(entityType));
        assert.ok(
          message.startsWith('user-1 is editing '),
          `держатель — субъект в начале сообщения: ${message}`,
        );
        const entityPart = message.slice('user-1 is editing '.length);
        assert.match(entityPart, /^[a-z]/, `подпись вида — со строчной буквы: ${message}`);
      }
    });
  });

  it('неизвестный вид: общая подпись (ru/zh прежние, en — «an object»)', () => {
    const message = (): string =>
      blockedByLockMessage('unknown-kind' as LockEntityType, holderOf('unknown-kind'));
    withLang('ru', () => {
      assert.equal(message(), 'Объект редактирует user-1 — поля заблокированы.');
    });
    withLang('en', () => {
      assert.equal(message(), 'user-1 is editing an object — fields are locked.');
    });
    withLang('zh', () => {
      assert.equal(message(), 'user-1 正在编辑对象——字段已锁定。');
    });
  });
});
