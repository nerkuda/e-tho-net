/**
 * Персист позиций каретки редактора в L4 `ui_state` (ТП 5, требование
 * `2699cf7a`, задача `9f500b76`).
 *
 * **Зачем модуль.** `lib/ui/current-element.ts` принимает от владельца колбэки
 * `read`/`write` и сам не знает ни про сеть, ни про БД. Чтение позиции при
 * возврате по F6 синхронное, а `ui_state` асинхронное — поэтому позиции
 * контейнеров одного окна грузятся одним JSON-блобом при монтировании в память,
 * а запись уходит отложенно (`debounced-writer`, как у остальных L4-состояний).
 *
 * **Ключ хранения.** `current-element` формирует `storageKey` как
 * `<containerId>` или `<containerId>: <tabId>` (L4+tab): в блобе редактора
 * позиции вкладок одной сети не перетирают друг друга. Отдельный ключ
 * `ui_state` на контейнер не нужен — один блоб на сеть.
 *
 * **Слияние при загрузке.** Загрузка не перетирает уже записанные в память
 * позиции: пользователь мог уйти по F6 раньше, чем приехал `ui_state`.
 */

import { UI_STATE_KEY } from '@etn/shared';

import { createDebouncedWriter } from '../lib/debounced-writer.js';
import { etn } from '../lib/etn.js';
import type { CaretKey, CaretPersist } from '../lib/ui/current-element.js';

/** Рукоятка персиста: колбэки для контейнера и предзагрузка блоба. */
export interface CaretStatePersist {
  /** Колбэки `read`/`write` для `registerCaretContainer`. */
  readonly persist: CaretPersist;
  /** Прочитать блоб из `ui_state` (асинхронно; повторный вызов — no-op). */
  load(): void;
}

/** Задержка записи блоба: как у прочих L4-состояний редактора. */
const PERSIST_DEBOUNCE_MS = 300;

/** Разобрать блоб позиций: строковые значения, остальное игнорируется. */
function parsePositions(raw: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (raw === null || raw === '') return out;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value !== '') out.set(key, value);
    }
  } catch {
    // Битый блоб — как отсутствие позиций: каретка встанет по правилу входа.
  }
  return out;
}

/** Мост L4 `ui_state` (в тестах и до подключения моста может отсутствовать). */
interface UiStateBridge {
  getState(networkId: string, key: string): Promise<string | null>;
  setState(networkId: string, key: string, value: string): Promise<unknown>;
}

function uiStateBridge(): UiStateBridge | null {
  const ui = (etn as { ui?: Partial<UiStateBridge> }).ui;
  if (ui === undefined || typeof ui.getState !== 'function' || typeof ui.setState !== 'function') {
    return null;
  }
  return { getState: ui.getState.bind(ui), setState: ui.setState.bind(ui) };
}

/**
 * Создать персист каретки редактора для сети. Позиции живут в памяти и
 * записываются в `ui_state` одним блобом `UI_STATE_KEY.EDITOR_CARET_POSITIONS`.
 */
export function createEditorCaretPersist(networkId: string): CaretStatePersist {
  const positions = new Map<string, string>();
  const bridge = uiStateBridge();
  let loaded = false;
  const writer = createDebouncedWriter((key, payload) => {
    if (bridge === null) return;
    void bridge.setState(networkId, key, payload).catch(() => undefined);
  }, PERSIST_DEBOUNCE_MS);

  const save = (): void => {
    writer.schedule(
      UI_STATE_KEY.EDITOR_CARET_POSITIONS,
      JSON.stringify(Object.fromEntries(positions)),
    );
  };

  return {
    persist: {
      read: (storageKey: string): string | null => positions.get(storageKey) ?? null,
      write: (storageKey: string, key: CaretKey): void => {
        if (key === null || key === '') positions.delete(storageKey);
        else positions.set(storageKey, key);
        save();
      },
    },
    load: (): void => {
      if (loaded) return;
      loaded = true;
      if (bridge === null) return;
      void bridge
        .getState(networkId, UI_STATE_KEY.EDITOR_CARET_POSITIONS)
        .then((raw) => {
          for (const [key, value] of parsePositions(raw)) {
            if (!positions.has(key)) positions.set(key, value);
          }
        })
        .catch(() => undefined);
    },
  };
}
