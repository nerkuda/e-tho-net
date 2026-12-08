/**
 * Коалесценция пересборки вкладки «Граф» (T1 тех.проекта 32e63179, задача
 * 608c9f2f; круг 2 — поведенческая проверка).
 *
 * Одно изменение свойства-связи приходит ДВУМЯ realtime-событиями:
 * `property-value.*` и его проекция `link.*`. Панель должна пересобраться
 * один раз на пачку событий в окне {@link GRAPH_RELOAD_COALESCE_MS}, а не
 * дважды. Окно — trailing: событие внутри окна не продлевает его, а пачка
 * всегда даёт ровно одну пересборку после затишья.
 *
 * Модуль не знает ни DOM, ни API — его поведение проверяется обычным тестом
 * с подменой таймеров (`node:test` mock timers), а не сверкой исходника.
 */

/** Окно коалесценции пересборки по realtime-событиям, мс. */
export const GRAPH_RELOAD_COALESCE_MS = 50;

/** Отложенные пересборки по ключу (в панели ключ — состояние вкладки). */
export interface GraphReloadCoalescer<K> {
  /** Поставить пересборку ключа: пачка событий в окне даёт один вызов. */
  schedule(key: K, reload: () => void): void;
  /** Снять отложенную пересборку ключа (панель уничтожена/пересобрана). */
  cancel(key: K): void;
  /** Есть ли отложенная пересборка этого ключа (для проверок и отладки). */
  hasPending(key: K): boolean;
}

/**
 * Создаёт коалесцер: один отложенный таймер на все ключи, потому что открытая
 * панель «Граф» одна. Повторный `schedule` того же ключа ничего не делает —
 * окно уже тикает; другой ключ заменяет отложенную пересборку.
 */
export function createGraphReloadCoalescer<K>(
  windowMs: number = GRAPH_RELOAD_COALESCE_MS,
): GraphReloadCoalescer<K> {
  let pending: { key: K; timer: ReturnType<typeof setTimeout> } | null = null;

  const isKey = (key: K): boolean => pending !== null && Object.is(pending.key, key);

  return {
    schedule(key, reload) {
      // Та же панель уже ждёт окна: не сбрасываем таймер, иначе непрерывный
      // поток событий откладывал бы пересборку бесконечно.
      if (isKey(key)) return;
      if (pending !== null) clearTimeout(pending.timer);
      const timer = setTimeout(() => {
        // Устаревший таймер (ключ заменён/снят) пересборку не запускает.
        if (pending === null || pending.timer !== timer) return;
        pending = null;
        reload();
      }, windowMs);
      pending = { key, timer };
    },
    cancel(key) {
      if (pending !== null && Object.is(pending.key, key)) {
        clearTimeout(pending.timer);
        pending = null;
      }
    },
    hasPending(key) {
      return isKey(key);
    },
  };
}
