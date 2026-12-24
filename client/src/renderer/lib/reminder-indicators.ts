/**
 * Индикатор напоминаний в облачке мысли (0.16.1, задача 173f1540; элемент
 * интерфейса ba827eb6; ошибка c3fc4c4f).
 *
 * Один индикатор на ВСЕ напоминания субъекта, позиция — ПЕРЕД счётчиком
 * постоянного комментария (📝), как требует элемент. Ячейку строит ОБЩАЯ
 * фабрика облачка (`lib/thought-cloud.ts`) во всех профилях
 * (`canvas`/`tree`/`chip`/`graph`) — в этом же модуле живёт её создание и
 * кэш. Ячейка есть ТОЛЬКО при активных напоминаниях владельца: нет
 * напоминаний — ячейки в DOM нет вовсе (не тусклая). Клик по индикатору ведёт
 * в карточку мысли (секцию напоминаний), Ctrl-наведение открывает общий
 * предпросмотр `lib/hover-preview.ts` со списком всех напоминаний субъекта
 * (даты и повторы).
 *
 * Почему отдельный модуль, а не `lib/cloud-indicators.ts`: счётчики комментариев
 * и вложений читаются по одному запросу на мысль, а напоминания — ОДНИМ списком
 * владельца на сеть (`GET /reminders` без периода). Второй механизм подписок на
 * те же облачка ради другого источника данных только раздвоил бы жизненный
 * цикл; здесь источник один — кэш списка, обновляемый событием
 * `reminders.changed` и событиями видимости субъекта (корзина, `active`,
 * `show_inactive`; ошибка 71cb791e).
 *
 * Напоминания per-user (ADR 03e429ed), поэтому в DOM они появляются только у
 * владельца — остальным сервер их не отдаёт.
 */

import type { Reminder } from '@etn/shared';

import { div, el, span } from './dom.js';
import { etn } from './etn.js';
import { registerHoverPreviewResolver, markReminderPreview } from './hover-preview.js';
import { t } from './i18n.js';
import { reminderPreviewLines } from './reminder-label.js';
import { onRoutedRealtimeEvent } from './live/index.js';
import { isReminderSubjectVisibilityEvent } from './live/reminder-events.js';
import { store } from '../state.js';

/** Класс ячейки индикатора напоминаний. */
export const REMINDER_INDICATOR_CLASS = 'ind ind-reminder';

/** Ячейка по смысловым классам: без пробела-комбинатора (понятно и DOM-шиму). */
const REMINDER_CELL_SELECTOR = `.${REMINDER_INDICATOR_CLASS.split(' ').join('.')}`;

/**
 * Облачка всех профилей фабрики: `.cloud` (canvas/tree/graph) и чип.
 * Профиль таймлапса исключён: он малый и без индикатора активности
 * (требование 7a6e7cdd) — синхронизация не должна возвращать ⏰ ему.
 */
const CLOUD_SELECTOR =
  '.cloud[data-id]:not(.cloud-profile-timelapse), .prop-ref-cloud[data-id]';

/** Кэш: id мысли → её напоминания (только активные строки владельца). */
let remindersByThought = new Map<string, Reminder[]>();
/** Сеть, для которой загружен кэш. */
let cachedNetworkId: string | null = null;
/** Единственная подписка на события (ставится при первом запросе). */
let unsubscribe: (() => void) | null = null;
/** Запрос уже в полёте — коалесинг волн событий. */
let loading: Promise<void> | null = null;

/** Разложить список напоминаний по субъектам-мыслям. */
function groupByThought(reminders: readonly Reminder[]): Map<string, Reminder[]> {
  const map = new Map<string, Reminder[]>();
  for (const reminder of reminders) {
    if (reminder.state !== 'active' || reminder.subject_type !== 'thought') continue;
    const list = map.get(reminder.subject_id) ?? [];
    list.push(reminder);
    map.set(reminder.subject_id, list);
  }
  return map;
}

/**
 * Создать ячейку индикатора для облачка мысли. Ставится ПЕРВОЙ в ряду
 * индикаторов — перед 📝 (элемент ba827eb6); `null` — у мысли нет активных
 * напоминаний, ячейки в DOM быть не должно (ошибка c3fc4c4f).
 */
export function reminderIndicatorCell(thoughtId: string, thoughtTitle: string): HTMLElement | null {
  if (!remindersByThought.has(thoughtId)) return null;
  const cell = span('⏰', REMINDER_INDICATOR_CLASS);
  cell.classList.add('active');
  cell.title = t('reminder.flagTitle');
  // Клик — карточка мысли с секцией напоминаний: Ctrl-предпросмотр не мешает
  // обычному клику (он открывается только с зажатым Ctrl).
  markReminderPreview(cell, thoughtId, thoughtTitle);
  return cell;
}

/**
 * Привести кэш к уже отрисованным облачкам всех профилей: напоминание у мысли
 * появилось — ячейка встаёт на штатное место, не осталось — убирается.
 * Вызывается после каждой перерисовки облачка (виртуализация пересоздаёт
 * узлы) и после загрузки/смены списка.
 */
export function syncReminderIndicatorCells(): void {
  // Юнит-тесты монтируют холст без документа/селекторов — синхронизации тогда
  // нечего обходить (не ошибка среды, а отсутствие облачков).
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  for (const cloud of document.querySelectorAll<HTMLElement>(CLOUD_SELECTOR)) {
    const id = cloud.dataset['id'];
    if (id === undefined) continue;
    const cell = cloud.querySelector<HTMLElement>(REMINDER_CELL_SELECTOR);
    const has = remindersByThought.has(id);
    if (has && cell === null) {
      // Мысль уже отрисована без напоминаний: ячейку ставим в то же место,
      // которое занимает фабрика при сборке облачка.
      const created = reminderIndicatorCell(id, cloudThoughtTitle(cloud));
      if (created !== null) insertReminderCell(cloud, created);
      continue;
    }
    if (!has) cell?.remove();
  }
}

/** Полное имя мысли для Ctrl-предпросмотра — подсказка заголовка облачка. */
function cloudThoughtTitle(cloud: HTMLElement): string {
  const titleEl = cloud.querySelector<HTMLElement>('.cloud-title, .prc-title');
  return titleEl?.title ?? '';
}

/**
 * Поставить ячейку ⏰ в уже отрисованное облачко: в ряд индикаторов профилей
 * `canvas`/`tree` — ПЕРВОЙ (перед счётчиками 📝/📅/📎), в пилюлях
 * `chip`/`graph` — сразу за названием. Порядок — тот же, что задаёт фабрика
 * облачка при сборке (`lib/thought-cloud.ts`).
 */
function insertReminderCell(cloud: HTMLElement, cell: HTMLElement): void {
  const row = cloud.querySelector<HTMLElement>('.cloud-ind');
  if (row !== null) {
    row.prepend(cell);
    return;
  }
  const titleEl = cloud.querySelector<HTMLElement>('.cloud-title, .prc-title');
  if (titleEl !== null && titleEl.parentElement !== null) {
    titleEl.parentElement.insertBefore(cell, titleEl.nextSibling);
    return;
  }
  cloud.append(cell);
}

/** Перечитать напоминания владельца и синхронизировать ячейки облачков. */
export async function refreshReminderIndicators(): Promise<void> {
  startReminderIndicatorEvents();
  const networkId = store.state.networkId;
  if (networkId === null) {
    remindersByThought = new Map();
    cachedNetworkId = null;
    syncReminderIndicatorCells();
    return;
  }
  if (loading !== null) return loading;
  // Смена сети: кэш прошлой сети не должен подкрашивать облачка новой —
  // сбрасываем сразу, не дожидаясь ответа.
  if (cachedNetworkId !== networkId) {
    remindersByThought = new Map();
    cachedNetworkId = null;
    syncReminderIndicatorCells();
  }
  // `etn.reminders` читается ВНУТРИ цепочки промисов: в юнит-тестах моста может
  // не быть вовсе (`window.etn` отсутствует), и отказ обязан попасть в `catch`,
  // а не вылететь синхронно из монтирования холста.
  loading = Promise.resolve()
    .then(() => etn.reminders.list(networkId))
    .then((result) => {
      // Смена сети во время запроса — ответ уже не про текущий контекст.
      if (store.state.networkId !== networkId) return;
      remindersByThought = groupByThought(result.reminders);
      cachedNetworkId = networkId;
      syncReminderIndicatorCells();
    })
    .catch(() => {
      // Недоступный сервер: облачка остаются без ячеек ⏰, карта работает.
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/**
 * Подписка на события: `reminders.changed` приходит только владельцу и
 * перерисовывает индикаторы без захода в календарь (сценарий S4). Видимость
 * субъекта (корзина, `active`, `show_inactive`) меняет набор строк без этого
 * события — общий классификатор `live/reminder-events.ts` (ошибка 71cb791e).
 */
export function startReminderIndicatorEvents(): void {
  if (unsubscribe !== null) return;
  unsubscribe = onRoutedRealtimeEvent((event) => {
    if (event.network_id !== store.state.networkId) return;
    if (event.type !== 'reminders.changed' && !isReminderSubjectVisibilityEvent(event)) return;
    void refreshReminderIndicators();
  });
}

/** Сброс кэша и подписки (смена сети/размонтирование/тесты). */
export function resetReminderIndicators(): void {
  unsubscribe?.();
  unsubscribe = null;
  remindersByThought = new Map();
  cachedNetworkId = null;
  loading = null;
}

/** Тело предпросмотра: список всех напоминаний субъекта. */
function previewBody(reminders: readonly Reminder[]): HTMLElement {
  const body = div('reminder-preview');
  for (const line of reminderPreviewLines(reminders))
    body.append(el('div', 'reminder-preview-row', line));
  return body;
}

// Резолвер Ctrl-предпросмотра регистрируется один раз при импорте модуля
// (его импортирует холст, владеющий ячейками).
registerHoverPreviewResolver('reminder', async (trigger) => {
  const thoughtId = trigger.dataset['hpOwnerId'];
  if (thoughtId === undefined) return null;
  const reminders = remindersByThought.get(thoughtId) ?? [];
  if (reminders.length === 0) return null;
  return {
    title: trigger.dataset['hpTitle'] ?? t('reminder.flagTitle'),
    body: previewBody(reminders),
  };
});

/** Тестовый шов: прямой набор кэша без сети. */
export const reminderIndicatorInternals = {
  setCache: (reminders: readonly Reminder[]): void => {
    remindersByThought = groupByThought(reminders);
  },
  cachedNetwork: (): string | null => cachedNetworkId,
};
