/**
 * Слой серверных пользовательских настроек уровня «пользователь × сервер»
 * (L3s, ADR `3a829d25`; серверное хранение — задача `f57524ab`).
 *
 * Это «связка настроек ↔ диспетчера»: значения читаются с сервера
 * (`GET /api/v1/users/me/settings`), применяются к диспетчеру сочетаний
 * `lib/keymap.ts` (`setKeymapOverrides`) и записываются обратно
 * (`PUT /api/v1/users/me/settings/{key}`). Модуль не знает про UI; им
 * пользуются загрузка при подключении (`app.ts`) и редактор сочетаний.
 *
 * Ключи переназначений (0.17.1, ADR `c4ea4ea8`):
 * - `keymap_overrides` — единственный источник переназначений этой версии:
 *   плоская карта «actionId → сочетание» по всем действиям реестра;
 * - `comment_hotkeys` — legacy-ключ команд комментария: читается ТОЛЬКО когда
 *   `keymap_overrides` нет или его значение невалидно (не объект), требование
 *   `ee90d9d1`. Новый клиент в него не пишет; первая запись `keymap_overrides`
 *   переносит в неё все действующие переназначения — миграция завершается.
 *
 * Обязанности клиента (ADR `0011f77a`): разбор и канонизация сочетания
 * (`normalizeChord`) и проверка принадлежности `actionId` реестру. Записи
 * чужой версии клиента при применении не участвуют, но при записи сохраняются
 * дословно: запись всегда полной картой (требование `6bb82d4e`), слияние —
 * здесь, на клиенте, сервер значение не сливает.
 *
 * Локальное хранение этих значений запрещено (ADR `3a829d25`): они общие для
 * всех сетей и устройств пользователя.
 */

import { USER_SETTING_KEY } from '@etn/shared';

import * as actionRegistry from './action-registry.js';
import type { ActionDef } from './action-registry.js';
import { etn } from './etn.js';
import { normalizeChord, setKeymapOverrides, type KeymapOverrides } from './keymap.js';

/**
 * `id` действий из ЭКСПОРТОВ `*_ACTION_DEFS` модуля реестра. Нужны, потому что
 * часть групп регистрируется лениво (при первом открытии диалога, меню, лупы):
 * в момент загрузки настроек их ещё нет в {@link actionRegistry.allActions}, а
 * считать такие `actionId` неизвестными нельзя — иначе назначенное
 * пользователем сочетание молча не применится.
 */
function collectDeclaredActionIds(registryModule: Record<string, unknown>): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [name, value] of Object.entries(registryModule)) {
    if (!name.endsWith('_ACTION_DEFS') || !Array.isArray(value)) continue;
    for (const def of value as readonly ActionDef[]) {
      if (typeof def.id === 'string' && def.id !== '') ids.add(def.id);
    }
  }
  return ids;
}

/** Объявленные группы реестра: набор `id` не меняется за время жизни пакета. */
const declaredActionIds: ReadonlySet<string> = collectDeclaredActionIds(
  actionRegistry as unknown as Record<string, unknown>,
);

/**
 * Действия, известные этой версии клиента: объявленные группы реестра ПЛЮС всё,
 * что уже зарегистрировано в нём. Второе слагаемое обязательно: глобальные
 * действия (`app.*`, `canvas.*`) объявлены не в реестре, а в `app.ts`
 * (`GLOBAL_ACTIONS` регистрируется оттуда `initKeyboard`), и без их учёта
 * переназначение глобального действия не применилось бы, а его сброс не удалил
 * бы запись.
 * Набор не кэшируется: он растёт по мере ленивой регистрации групп.
 */
function knownActionIds(): ReadonlySet<string> {
  const ids = new Set(declaredActionIds);
  for (const action of actionRegistry.allActions()) ids.add(action.id);
  return ids;
}

/** Сырая карта `keymap_overrides`, прочитанная с сервера (для read-modify-write). */
let serverKeymapOverrides: Record<string, string> = {};

/** Значение настройки — карта «ключ → значение» (не массив и не `null`). */
function isSettingMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Структурно годные записи карты: непустой ключ и непустое строковое значение.
 * Прочее — мусор чужого формата: сервер такие записи не хранит (валидация
 * d7dc2e8f), а если они всё же пришли, отправлять их обратно нельзя — PUT
 * отклонил бы всю карту.
 */
function storableEntries(map: Record<string, unknown>): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [key, value] of Object.entries(map)) {
    if (key === '' || typeof value !== 'string' || value === '') continue;
    entries[key] = value;
  }
  return entries;
}

/**
 * Разбирает серверное значение `comment_hotkeys` в переопределения сочетаний.
 * Допустима только карта «строка → непустая строка»: постороннее значение
 * (не объект, массив, нестроковые/пустые сочетания) отбрасывается — слой
 * настроек не должен ломать диспетчер чужой формой.
 *
 * Legacy-ключ разбирается по прежним правилам (0.12.1): формат сочетания и
 * набор ключей не проверяются — значения написаны старыми клиентами, и
 * поведение под ними меняться не должно (ADR `0011f77a` §3).
 */
export function parseCommentHotkeys(value: unknown): KeymapOverrides {
  if (!isSettingMap(value)) return {};
  const overrides: Record<string, string> = {};
  for (const [command, chord] of Object.entries(value)) {
    if (command === '' || typeof chord !== 'string' || chord.trim() === '') continue;
    overrides[command] = chord;
  }
  return overrides;
}

/**
 * Разбирает серверное значение `keymap_overrides` в действующие переопределения
 * (ADR `0011f77a`, задача 9230c527): карта «actionId → сочетание», сочетание
 * приводится к каноническому виду (`normalizeChord`), неразбираемое (одни
 * модификаторы) и пустое отбрасывается, `actionId` вне реестра этой версии
 * клиента не применяется. Одна негодная запись не мешает остальным.
 */
export function parseKeymapOverrides(value: unknown): KeymapOverrides {
  if (!isSettingMap(value)) return {};
  const known = knownActionIds();
  const overrides: Record<string, string> = {};
  for (const [actionId, chord] of Object.entries(storableEntries(value))) {
    if (!known.has(actionId)) continue;
    const canonical = normalizeChord(chord);
    if (canonical === null) continue;
    overrides[actionId] = canonical;
  }
  return overrides;
}

/**
 * Загружает серверные пользовательские настройки и применяет их к диспетчеру
 * сочетаний. Вызывается после успешного подключения (общая точка —
 * `restoreSession`, см. `app.ts`); ошибку загрузки обрабатывает вызывающий —
 * недоступные настройки не должны блокировать подключение, а уже действующий
 * набор при сбое не сбрасывается (сценарий `b95b4cd0`).
 *
 * Приоритет ключей (требование `ee90d9d1`): если `keymap_overrides` есть и это
 * объект — применяется только он и `comment_hotkeys` не читается вовсе (так
 * миграция завершается первой же записью). Legacy-ключ — резервный источник,
 * когда нового ключа нет или его значение невалидно (не объект).
 */
export async function loadUserSettings(): Promise<void> {
  const settings = await etn.me.getSettings();
  const raw = settings[USER_SETTING_KEY.KEYMAP_OVERRIDES];
  if (isSettingMap(raw)) {
    serverKeymapOverrides = storableEntries(raw);
    setKeymapOverrides(parseKeymapOverrides(raw));
    return;
  }
  serverKeymapOverrides = {};
  setKeymapOverrides(parseCommentHotkeys(settings[USER_SETTING_KEY.COMMENT_HOTKEYS]));
}

/** Сбрасывает пользовательские сочетания к умолчаниям (без записи на сервер). */
export function resetUserSettings(): void {
  serverKeymapOverrides = {};
  setKeymapOverrides({});
}

/**
 * Карта для записи: прочитанные с сервера записи, чьих `actionId` эта версия
 * клиента не знает, — дословно (требование `6bb82d4e`: чужая версия клиента
 * не должна терять свои переназначения), затем действующий набор известных
 * действий. Запись известного действия, которого нет в наборе, — сброс:
 * серверная карта полная, поэтому запись просто не попадает в payload.
 */
function buildKeymapOverridesPayload(next: KeymapOverrides): Record<string, string> {
  const known = knownActionIds();
  const payload: Record<string, string> = {};
  for (const [actionId, chord] of Object.entries(serverKeymapOverrides)) {
    if (!known.has(actionId)) payload[actionId] = chord;
  }
  for (const [actionId, chord] of Object.entries(next)) {
    if (!known.has(actionId)) continue;
    const canonical = typeof chord === 'string' ? normalizeChord(chord) : null;
    if (canonical === null) continue;
    payload[actionId] = canonical;
  }
  return payload;
}

/**
 * Сохраняет переназначения всех действий реестра (`PUT
 * /users/me/settings/keymap_overrides`) полной картой (ADR `c4ea4ea8` §6,
 * требование `941cc289`): `next` — действующий набор известных переопределений
 * (сочетание или `null` — снято), записи чужих `actionId` берутся из
 * прочитанной карты. `comment_hotkeys` не пишется: единственный писатель нового
 * ключа — редактор сочетаний, старого ключа у нового клиента нет.
 *
 * Локально набор применяется только ПОСЛЕ успешного PUT (как сегодня): при
 * ошибке сервера диспетчер остаётся с прежними сочетаниями, а прочитанный кэш
 * карты не меняется — повторная запись ничего не потеряет.
 */
export async function saveKeymapOverrides(next: KeymapOverrides): Promise<void> {
  const payload = buildKeymapOverridesPayload(next);
  await etn.me.setSetting(USER_SETTING_KEY.KEYMAP_OVERRIDES, payload);
  serverKeymapOverrides = payload;
  setKeymapOverrides(parseKeymapOverrides(payload));
}

/**
 * Сохраняет пользовательские сочетания комментария на сервере
 * (`PUT /users/me/settings/comment_hotkeys`). Пустые/нестроковые значения не
 * шлём — сервер принимает только карту «команда → непустая строка». Локально
 * набор применяет вызывающий (`setKeymapOverrides`), чтобы не расходиться с
 * тем, что реально уехало на сервер.
 *
 * Legacy-писатель: существует только для старого диалога сочетаний комментария,
 * который выводится из продукта задачей `de6044d4`; там же удаляется и эта
 * функция. Новый код сюда не пишет (решение пользователя 2026-11-25).
 */
export async function saveCommentHotkeys(overrides: KeymapOverrides): Promise<void> {
  const payload: Record<string, string> = {};
  for (const [command, chord] of Object.entries(overrides)) {
    if (typeof chord === 'string' && chord.trim() !== '') payload[command] = chord;
  }
  await etn.me.setSetting(USER_SETTING_KEY.COMMENT_HOTKEYS, payload);
}
