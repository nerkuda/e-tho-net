/**
 * Флаг напоминаний в шапке редактора мысли (0.16.1, задача 173f1540; элемент
 * интерфейса 24ad3735).
 *
 * Рядом с отметкой «Актуально» показывается ЧЕЛОВЕКОЧИТАЕМОЕ представление
 * повтора («ежегодно 8 марта», «каждое 18-е»), а не просто признак «есть
 * напоминание» (решение пользователя 0.16.1). Несколько напоминаний
 * перечисляются через «·».
 *
 * Напоминаний нет — флаг показывает ghost-команду «Напомнить…»: это
 * ЕДИНСТВЕННАЯ точка создания первого напоминания из GUI (блокер приёмки
 * 173f1540), прятать её при нуле нельзя.
 *
 * Клик открывает меню действий по напоминаниям субъекта: создать, изменить
 * расписание, отложить ближайшее вхождение, убрать его и удалить напоминание.
 * «Отложить»/«Убрать» пишут только exceptions — расписание не меняется
 * (требование 86cb7451).
 *
 * **Адрес вхождения.** Команды действуют на ближайшее ВИДИМОЕ вхождение, и
 * считает его тот же движок `@etn/shared` (`nextCandidate`), которым сервер
 * получает `next_at`. Адресуется МОМЕНТ ВХОЖДЕНИЯ (`occurrence_at`), а `until`
 * отсчитывается от момента ПОКАЗА — так же, как в панели задач (`row.moment`).
 * После snooze `next_at` — уже момент показа, и передать его адресом нельзя:
 * сервер отвечает 409 «нет активного вхождения» (блокер репроверки 173f1540).
 *
 * Подписи строит `lib/reminder-label.ts` (общий словарь с облачком и панелью);
 * формат меню — `lib/menu.ts`. Подписка на `reminders.changed` — одна на модуль
 * (реестр живых флагов), как у индикаторов облачков (`lib/cloud-indicators.ts`).
 */

import {
  exceptionMap,
  nextCandidate,
  type Reminder,
  type ReminderNextCandidate,
} from '@etn/shared';

import { shiftInstant } from '../lib/dates.js';
import {
  closeMenuOwnedBy,
  menuAction,
  menuSubmenu,
  showMenuAt,
  MENU_SEPARATOR,
} from '../lib/menu.js';
import { openReminderEditor } from '../lib/reminder-editor.js';
import { reminderLabel, remindersFlagText } from '../lib/reminder-label.js';
import { errText } from '../lib/dom.js';
import { etn } from '../lib/etn.js';
import { t } from '../lib/i18n.js';
import { onRoutedRealtimeEvent } from '../lib/live/index.js';
import { isReminderSubjectVisibilityEvent } from '../lib/live/reminder-events.js';
import { notice } from '../lib/notice.js';
import { uiButton } from '../lib/ui/button.js';
import { store } from '../state.js';

/** Класс флага (DOM-пробы и сторож). */
export const REMINDER_FLAG_CLASS = 'editor-reminder-flag';

/**
 * Владелец меню флага в словаре `lib/menu.ts`: по этой метке флаг закрывает
 * только СВОЁ меню, не задевая открытое пользователем (ошибка 0ffa00e4).
 */
export const REMINDER_FLAG_MENU_OWNER = 'reminder-flag';

/** Открытие редактора напоминания (шов подмены в тестах). */
export type ReminderEditorOpener = typeof openReminderEditor;

/** Опции создания флага. */
export interface ReminderFlagOptions {
  networkId: string;
  thoughtId: string;
  thoughtTitle: string;
  /** Напоминания субъекта изменились (открытые списки/бейдж перечитывают). */
  onChange?: () => void;
  /** Подмена редактора: тесты проверяют «клик ведёт в редактор» без диалога. */
  openEditor?: ReminderEditorOpener;
}

/** Рукоятка флага: перечитать после смены мысли в том же редакторе. */
export interface ReminderFlagHandle {
  root: HTMLButtonElement;
  /** Открыть редактор напоминания: ближайшее живое расписание или создание. */
  openEditor: () => void;
  /** Перечитать напоминания субъекта и обновить подпись. */
  refresh: () => Promise<void>;
  /** Перевести флаг на другую мысль (шапка редактора живёт при смене сущности). */
  setTarget: (thoughtId: string, thoughtTitle: string) => void;
}

/** Сдвиги «Отложить»: тот же набор, что у панели задач. */
const SNOOZE_SHIFTS: ReadonlyArray<{
  labelKey: 'tasks.shiftDay' | 'tasks.shiftWeek' | 'tasks.shiftMonth';
  shift: { days?: number; months?: number };
}> = [
  { labelKey: 'tasks.shiftDay', shift: { days: 1 } },
  { labelKey: 'tasks.shiftWeek', shift: { days: 7 } },
  { labelKey: 'tasks.shiftMonth', shift: { months: 1 } },
];

/** Живой флаг в реестре подписки `reminders.changed`. */
interface LiveFlag {
  networkId: string;
  root: HTMLElement;
  refresh: () => Promise<void>;
}

const liveFlags = new Set<LiveFlag>();
let flagsSubscription: (() => void) | null = null;

/**
 * Зарегистрировать флаг в ЕДИНОЙ подписке на `reminders.changed` и смену
 * видимости субъекта: второй клиент/панель меняет напоминания, корзина или
 * `active` субъекта убирают строку из списка владельца (ошибка 71cb791e) —
 * шапка обновляет подпись без перезагрузки редактора. Подписка одна на модуль:
 * пересборка шапки создаёт новый флаг, а старый узел отваливается и выпадает из
 * реестра по `isConnected`.
 */
function watchFlag(flag: LiveFlag): void {
  liveFlags.add(flag);
  if (flagsSubscription !== null) return;
  flagsSubscription = onRoutedRealtimeEvent((event) => {
    if (event.type !== 'reminders.changed' && !isReminderSubjectVisibilityEvent(event)) return;
    for (const entry of [...liveFlags]) {
      if (entry.root.isConnected === false) {
        liveFlags.delete(entry);
        continue;
      }
      if (event.network_id !== entry.networkId) continue;
      void entry.refresh();
    }
  });
}

/** Сброс реестра подписки (тесты; в рантайме не вызывается). */
export function resetReminderFlagsForTests(): void {
  flagsSubscription?.();
  flagsSubscription = null;
  liveFlags.clear();
}

/**
 * Создать флаг напоминаний. `refresh()` вызывается при сборке шапки, смене
 * мысли (`headerRetarget`), после каждой команды меню, по `reminders.changed`
 * и по смене видимости субъекта (ошибка 71cb791e).
 */
export function createReminderFlag(options: ReminderFlagOptions): ReminderFlagHandle {
  // Кнопка — фасад словаря `lib/ui/button.ts` (ghost): флаг выглядит как
  // текстовая команда рядом с отметкой «Актуально», своего контрола нет.
  const root = uiButton({ role: 'ghost', size: 's', class: REMINDER_FLAG_CLASS });
  root.hidden = true;
  const openReminderEditorDialog = options.openEditor ?? openReminderEditor;
  let subjectId = options.thoughtId;
  let subjectTitle = options.thoughtTitle;
  let reminders: Reminder[] = [];

  const notifyChanged = (): void => {
    options.onChange?.();
  };

  /** Перечитать напоминания субъекта. */
  const refresh = async (): Promise<void> => {
    try {
      const result = await etn.reminders.list(options.networkId, {
        subject_type: 'thought',
        subject_id: subjectId,
      });
      // Только живые строки: снятое напоминание не должно давать подпись,
      // пункт меню и «есть напоминания» — иначе пустое состояние не наступит.
      reminders = result.reminders.filter((reminder) => reminder.state === 'active');
      const text = remindersFlagText(reminders);
      // Ноль напоминаний — не пустое место, а команда создания первого: другой
      // точки `reminders.create` в клиенте нет (блокер приёмки 173f1540).
      const createLabel = t('reminder.addFlag');
      root.textContent = text === '' ? createLabel : text;
      root.hidden = false;
      root.title = t('reminder.flagTitle');
      root.setAttribute(
        'aria-label',
        text === '' ? createLabel : `${t('reminder.flagTitle')}: ${text}`,
      );
    } catch {
      // Недоступный сервер/сеть: флаг не мешает работе редактора и не предлагает
      // команду, которая гарантированно не сохранится.
      root.hidden = true;
    }
  };

  /** Выполнить команду и перечитать флаг. */
  const runAction = (action: () => Promise<unknown>): void => {
    void action()
      .then(() => refresh())
      .then(() => notifyChanged())
      .catch((err: unknown) => notice(t('reminder.actionFailed', [errText(err)]), 'error'));
  };

  /**
   * После редактора (сохранение расписания ИЛИ команда «не напоминать»):
   * перечитать напоминания субъекта и уведомить владельца флага.
   */
  const afterEdit = (): void => {
    void refresh().then(notifyChanged);
  };

  /**
   * Ближайшее видимое вхождение напоминания: тот же движок, которым сервер
   * считает `next_at` (`nextCandidate`). `null` — вхождений не осталось:
   * «Отложить»/«Убрать» недоступны.
   */
  const visibleOccurrence = (reminder: Reminder): ReminderNextCandidate | null => {
    const anchorMs = Date.parse(reminder.anchor_at);
    if (!Number.isFinite(anchorMs)) return null;
    return nextCandidate(
      reminder.schedule,
      anchorMs,
      exceptionMap(reminder.exceptions),
      Date.now(),
    );
  };

  /**
   * «Отложить» вхождение: `until` считается от МОМЕНТА ПОКАЗА вхождения, а на
   * сервер уходит адрес МОМЕНТА ВХОЖДЕНИЯ (`occurrence_at`). После snooze
   * `next_at` — момент показа, и он не вхождение: адрес `next_at` сервер
   * отвергает 409 (блокер репроверки 173f1540). Та же пара полей, что у панели
   * задач (`row.moment` + `row.occurrenceAt`).
   */
  const snooze = (
    reminder: Reminder,
    occurrence: ReminderNextCandidate | null,
    shift: { days?: number; months?: number },
  ): void => {
    if (occurrence === null) return;
    const until = shiftInstant(new Date(occurrence.showing_at).toISOString(), shift);
    const occurrenceAt = new Date(occurrence.occurrence_at).toISOString();
    runAction(() => etn.reminders.snooze(options.networkId, reminder.id, until, occurrenceAt));
  };

  /**
   * «Убрать» вхождение: адрес — тот же момент вхождения, что у «Отложить».
   * Для отложенного вхождения исключение переписывается на `dismiss` (иначе
   * убрать показанное вхождение было бы нечем).
   */
  const dismiss = (reminder: Reminder, occurrence: ReminderNextCandidate | null): void => {
    if (occurrence === null) return;
    runAction(() =>
      etn.reminders.dismiss(
        options.networkId,
        reminder.id,
        new Date(occurrence.occurrence_at).toISOString(),
      ),
    );
  };

  /** Меню действий одного напоминания. */
  const reminderMenu = (reminder: Reminder): ReturnType<typeof menuAction> => {
    // Подпись пункта — СВОЯ у каждого напоминания (повтор/момент), иначе подменю
    // нескольких напоминаний выглядели бы одинаково.
    const label = reminderLabel(reminder) || t('reminder.flagTitle');
    // Вхождение фиксируется при открытии меню: оно общее для «Отложить» и
    // «Убрать» и задаёт как адрес, так и доступность пунктов.
    const occurrence = visibleOccurrence(reminder);
    const hasOccurrence = occurrence !== null;
    return menuSubmenu(label, [
      menuAction(t('reminder.editSchedule'), () => {
        void openReminderEditorDialog({
          subjectType: 'thought',
          subjectId: subjectId,
          reminder,
          subjectTitle: subjectTitle,
          onSaved: afterEdit,
          onRemoved: afterEdit,
        });
      }),
      menuSubmenu(
        t('reminder.snoozeOccurrence'),
        SNOOZE_SHIFTS.map((item) =>
          menuAction(t(item.labelKey), () => snooze(reminder, occurrence, item.shift), {
            disabled: !hasOccurrence,
          }),
        ),
        { disabled: !hasOccurrence },
      ),
      menuAction(t('reminder.dismissOccurrence'), () => dismiss(reminder, occurrence), {
        disabled: !hasOccurrence,
      }),
      menuAction(t('reminder.remove'), () =>
        runAction(() => etn.reminders.remove(options.networkId, reminder.id)),
      ),
    ]);
  };

  /** Меню флага: создать + действия по каждому напоминанию субъекта. */
  const openMenu = (): void => {
    const rect = root.getBoundingClientRect();
    const items = [
      menuAction(t('reminder.create'), () => {
        void openReminderEditorDialog({
          subjectType: 'thought',
          subjectId: subjectId,
          subjectTitle: subjectTitle,
          onSaved: afterEdit,
          onRemoved: afterEdit,
        });
      }),
      MENU_SEPARATOR,
      ...reminders.map((reminder) => reminderMenu(reminder)),
    ];
    showMenuAt(rect.left, rect.bottom, items, {
      owner: REMINDER_FLAG_MENU_OWNER,
    });
  };

  root.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (reminders.length === 0) {
      // Напоминаний нет — сразу редактор: меню из одного пункта бессмысленно.
      void openReminderEditorDialog({
        subjectType: 'thought',
        subjectId: subjectId,
        subjectTitle: subjectTitle,
        onSaved: afterEdit,
        onRemoved: afterEdit,
      });
      return;
    }
    if (store.state.networkId === null) return;
    openMenu();
  });

  // Клавиатура: `<button>` активируется Enter/Space нативно — локальный
  // keydown-перехват не нужен (единственная точка перехвата — lib/keymap.ts).

  watchFlag({ networkId: options.networkId, root, refresh });
  void refresh();

  return {
    root,
    /** Команда реестра «Напоминание» (задача 8572ef40): тот же редактор, что у меню флага. */
    openEditor: () => {
      const existing = reminders[0];
      void openReminderEditorDialog({
        subjectType: 'thought',
        subjectId,
        subjectTitle,
        ...(existing === undefined ? {} : { reminder: existing }),
        onSaved: afterEdit,
        onRemoved: afterEdit,
      });
    },
    refresh,
    setTarget: (thoughtId, thoughtTitle) => {
      subjectId = thoughtId;
      subjectTitle = thoughtTitle;
      // Перенацеливание шапки — фоновое событие, а не жест пользователя: оно
      // закрывает ТОЛЬКО меню флага. Чужое меню (пользователя, сети, карты),
      // открытое в этот момент, остаётся на месте — раньше глобальный closeMenu()
      // сносил его через 20–40 мс (ошибка 0ffa00e4).
      closeMenuOwnedBy(REMINDER_FLAG_MENU_OWNER);
      void refresh();
    },
  };
}
