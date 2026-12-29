/**
 * DOM construction helpers for the vanilla renderer.
 *
 * Small wrappers over `document.createElement` that keep the UI code terse.
 * All text is assigned via `textContent` (never `innerHTML`) unless the caller
 * explicitly renders server-produced HTML (search snippets, comment bodies) —
 * those paths use {@link renderHtml} and are documented at call sites.
 */

import { PROPERTY_SIDE_ERROR_REASON, isNotConnectedErrorMessage } from '@etn/shared';

import { getLang, hasMessage, t, formatDate, formatDateTime } from './i18n.js';
import type { MessageKey } from './i18n.js';
import { splitHighlightRuns } from './pure.js';

/** Creates an element with an optional class and text. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Creates a `<div>` with an optional class. */
export function div(className?: string): HTMLDivElement {
  return el('div', className);
}

/** Creates a `<span>` with text and an optional class. */
export function span(text: string, className?: string): HTMLSpanElement {
  return el('span', className, text);
}

/** Creates a `<button>` with a click handler, optional class and tooltip. */
export function button(
  label: string,
  onClick: () => void,
  className?: string,
  title?: string,
): HTMLButtonElement {
  const node = el('button', className, label);
  node.type = 'button';
  if (title !== undefined) node.title = title;
  node.addEventListener('click', onClick);
  return node;
}

/** Removes every child of a node. */
export function clear(node: HTMLElement): void {
  while (node.firstChild !== null) {
    node.removeChild(node.firstChild);
  }
}

/**
 * Renders server-produced HTML (sanitised on the server: XSS-free markdown
 * renderer, `<mark>` snippets) into a node. Only call with trusted server HTML.
 */
export function renderHtml(node: HTMLElement, html: string): void {
  node.innerHTML = html;
}

/** Sets the native tooltip (full text shown on hover). */
export function setTooltip(node: HTMLElement, text: string): void {
  node.title = text;
}

/**
 * Рисует текст с подсветкой совпадений: отрезки, попавшие в термы
 * ({@link splitHighlightRuns}), оборачиваются в `<mark>` — тем же видом, что
 * серверные сниппеты поиска, — остальное идёт текстовыми узлами. Термов нет
 * (или совпадений нет) — обычный текст; `innerHTML` не используется.
 */
export function renderHighlightedText(
  node: HTMLElement,
  text: string,
  terms: readonly string[],
): void {
  const runs = splitHighlightRuns(text, terms);
  if (!runs.some((run) => run.hit)) {
    // Совпадений нет — текст как есть, без разметки (и без лишних узлов).
    node.textContent = text;
    return;
  }
  node.replaceChildren();
  for (const run of runs) {
    if (run.hit) {
      node.append(el('mark', undefined, run.text));
    } else {
      node.append(document.createTextNode(run.text));
    }
  }
}

/** Structural view of an error carrying the main-process wire fields. */
interface ErrorLike {
  code?: unknown;
  details?: unknown;
  message?: unknown;
  name?: unknown;
  /**
   * `request_id` канонического конверта ошибки (живёт в `EtnError.requestId`,
   * IPC-конверт переносит его полем `request_id`). Наличие id — признак того,
   * что ответил САМ сервер, а не прокси/транспорт (ошибка df6ce440).
   */
  requestId?: unknown;
}

function asErrorLike(err: unknown): ErrorLike | null {
  if (typeof err === 'object' && err !== null) return err as ErrorLike;
  return null;
}

/**
 * `true` when the failure is OUR link-down rejection (main-process gate or a
 * cancelled REST request, defect de34b35b). The main process marks both with
 * `details.kind === 'connection-lost'`; the renderer receives a revived
 * `EtnError`, but the check is structural so a plain IPC/replay object works
 * too.
 *
 * Также распознаётся канонический отказ main «Not connected…»: он приходит БЕЗ
 * `details.kind` (plain `Error` из `requireRest`), но означает ровно обрыв
 * связи и обязан приводить к тому же словарному тексту и повторному чтению
 * после переподключения (ошибка f803afb6). Строка и её разбор — единственный
 * источник в `@etn/shared` (`isNotConnectedErrorMessage`), чтобы смена
 * формулировки в main не разъезжалась с renderer.
 */
export function isConnectionLostError(err: unknown): boolean {
  const like = asErrorLike(err);
  const details = like?.details;
  if (typeof details === 'object' && details !== null) {
    if ((details as { kind?: unknown }).kind === 'connection-lost') return true;
  }
  const message =
    typeof like?.message === 'string' ? like.message : typeof err === 'string' ? err : '';
  return isNotConnectedErrorMessage(message);
}

/**
 * `true` when the server refused the write because the same object already
 * exists (`DUPLICATE`): повторное создание постоянного комментария, связь
 * той же тройки и т.п. Проверка структурная (как у
 * {@link isConnectionLostError}): подходит и `EtnError`, и объект конверта IPC.
 * Нужна восстановлению после обрыва связи (ошибка ecdb2e7a): «уже существует»
 * — это не сбой, а повод усыновить существующую запись.
 */
export function isDuplicateError(err: unknown): boolean {
  return asErrorLike(err)?.code === 'DUPLICATE';
}

/**
 * `true` when the write was refused because the server is updating
 * (`SERVER_UPDATING`, задача 479e37ed). Штатное обслуживание, а не сбой: для
 * цикла досыла черновиков это такой же повод остановить волну, как обрыв связи
 * — текст останется в черновике и уйдёт после восстановления сервера.
 * Проверка структурная (как у {@link isConnectionLostError}): подходит и
 * `EtnError`, и объект конверта IPC.
 */
export function isServerUpdatingError(err: unknown): boolean {
  return asErrorLike(err)?.code === 'SERVER_UPDATING';
}

/**
 * Raw transport failures that must never reach the user as-is (they name
 * `fetch`, sockets and abort codes). Matched against the message of an
 * `Error`.
 */
const RAW_NETWORK_ERROR_RE =
  /fetch failed|failed to fetch|networkerror|econn(?:refused|reset|aborted)|etimedout|ehostunreach|enotfound|сетевая ошибка/i;

/**
 * Неудачное завершение отменённой ТРАНСПОРТНОЙ операции без серверного кода
 * (`AbortError`, «aborted»). К серверным ошибкам шаблон не применяется:
 * их английский `message` разбирается по `code`/`details` (ADR daab6ac4), а
 * слово «aborted» в тексте (бюджет обхода иерархии) — не отмена пользователем
 * (ошибка d7334ead).
 */
const ABORT_ERROR_RE = /\babort(?:ed)?\b/i;

/**
 * Converts any thrown value into a readable Russian message (замечания
 * заказчика после проверки GUI: «Дружелюбные сообщения»).
 *
 * - `connection-lost` (`details.kind`) → «нет соединения с сервером»;
 * - `INTERNAL` с `details.kind = 'safe-storage-unavailable'` или
 *   `'client-log-unavailable'` → локализованный отказ main (ошибка e0c0ef0c);
 * - транспортная отмена (`AbortError`/`ABORT_ERR`) → «действие отменено»
 *   (пользовательская отмена — не сетевой сбой; verifier remark);
 * - `INTERNAL` and raw transport errors (`fetch failed`, `ECONN*`,
 *   `ETIMEDOUT`, «Сетевая ошибка») → «сервер недоступен, попробуйте позже» —
 *   technical words, codes and stacks never leak;
 * - `503 SERVER_UPDATING` → «сервер обновляется» со сроком из
 *   `details.retry_after` (задача 479e37ed): штатное обслуживание не выдаётся
 *   за недоступность сервера;
 * - `422` по адресу стороны свойства-связи (`details.field === 'side'`), при
 *   коллизии display-имён (`details.reason === 'property-ambiguous'`) и при
 *   недопустимом типе значения (`details.reason === 'target-type-mismatch'`) и
 *   попытке связать мысль с самой собой (`details.reason === 'self-link'`) →
 *   формулировка пользователя по `details.reason`: серверный текст адресован
 *   API/агентам и называет `side`/`source`/`target` (ошибки d9bc6012, 884919f6);
 * - серверные ошибки (`code` есть) — словарный текст по цепочке
 *   `code` → `details.reason`/`details.issue` → общий текст (ADR daab6ac4):
 *   `error.message` английский и пользователю не показывается, причина по
 *   тексту не определяется; превышение бюджета обхода «в иерархии»
 *   (`details.reason === 'hierarchy_budget'`) — текст с числами по `details`
 *   (ошибка d7334ead);
 * - локальные ошибки без `code` (проверки клиента, сообщения main) — свой
 *   текст как есть (транспортная отмена без кода распознаётся шаблоном
 *   сообщения).
 *
 * `hints` — знания вызывающего, которых нет в серверном конверте (сейчас —
 * имя типа-владельца строки привязки, ошибка eb3afd06).
 */
export function errText(err: unknown, hints?: ErrTextHints): string {
  if (isConnectionLostError(err)) return t('errors.connectionLost');
  const like = asErrorLike(err);
  // Транспортная отмена (DOMException/fetch `AbortError` — имя переживает
  // contextBridge/IPC; Node-код отмены запроса `ABORT_ERR`). Не серверный отказ.
  if (like?.name === 'AbortError' || like?.code === 'ABORT_ERR') {
    return t('errors.actionCancelled');
  }
  // `INTERNAL` с `request_id` — канонический отказ САМОГО сервера: он ответил,
  // но не смог выполнить запрос. Это не «сервер недоступен» и не повод
  // советовать «попробуйте позже» без кода: пользователь видит точную
  // формулировку и `request_id` для поддержки (ошибка df6ce440 — загрузка
  // вложения 3,5 МБ получала 500, а показывалось «сервер недоступен»).
  // Без `request_id` (транспортный сбой, голый 5xx прокси) — прежний текст.
  if (like?.code === 'INTERNAL') {
    const kind =
      typeof like.details === 'object' && like.details !== null
        ? (like.details as { kind?: unknown }).kind
        : undefined;
    if (kind === 'safe-storage-unavailable') return t('errors.safeStorageUnavailable');
    if (kind === 'client-log-unavailable') return t('errors.clientLogUnavailable');
    return typeof like.requestId === 'string' && like.requestId !== ''
      ? t('errors.serverInternal', like.requestId)
      : t('errors.serverUnavailable');
  }
  if (like?.code === 'SERVER_UPDATING') return serverUpdatingText(like.details);
  const message = err instanceof Error ? err.message : String(err);
  if (RAW_NETWORK_ERROR_RE.test(message)) return t('errors.serverUnavailable');
  const sideText = propertySideErrorText(like);
  if (sideText !== null) return sideText;
  const bindingTypeText = bindingTypeMissingText(like, hints?.typeName);
  if (bindingTypeText !== null) return bindingTypeText;
  const fieldText = propertyFieldErrorText(like);
  if (fieldText !== null) return fieldText;
  // Серверная ошибка (`code` есть) разбирается по `code`/`details` ДО шаблона
  // отмены: его английский `message` может содержать слово «aborted» в
  // значении «прерван бюджетом» (ошибка d7334ead, ADR daab6ac4).
  const serverText = serverErrorText(like);
  if (serverText !== null) return serverText;
  // Шаблон отмены — только для транспортной отмены без серверного кода.
  if (ABORT_ERROR_RE.test(message)) return t('errors.actionCancelled');
  return message;
}

/**
 * Текст серверной ошибки по машиночитаемым полям (ADR daab6ac4, п. 4):
 * `code` → уточняющий `details.reason`/`details.issue` → общий текст.
 *
 * `error.message` здесь не используется вовсе: он английский и адресован
 * разработчикам, агентам и журналам. Неизвестный код или причина дают общий
 * локализованный текст, а не серверную строку; параметров из сообщения не
 * берём — только из `details`.
 */
const CODE_ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  VALIDATION_ERROR: 'errors.code.VALIDATION_ERROR',
  BAD_REQUEST: 'errors.code.BAD_REQUEST',
  UNAUTHORIZED: 'errors.code.UNAUTHORIZED',
  FORBIDDEN: 'errors.code.FORBIDDEN',
  NOT_FOUND: 'errors.code.NOT_FOUND',
  VERSION_CONFLICT: 'errors.code.VERSION_CONFLICT',
  DUPLICATE: 'errors.code.DUPLICATE',
  LOCKED: 'errors.code.LOCKED',
  LOCK_NOT_FOUND: 'errors.code.LOCK_NOT_FOUND',
  RATE_LIMITED: 'errors.code.RATE_LIMITED',
  PROTECTED_ENTITY: 'errors.code.PROTECTED_ENTITY',
  CLIENT_VERSION_UNSUPPORTED: 'errors.code.CLIENT_VERSION_UNSUPPORTED',
  UPDATE_INSTALLER_FAILED: 'errors.code.UPDATE_INSTALLER_FAILED',
};

/**
 * Человекочитаемые имена ролей сети (`type_roles`) — из словаря настроек, где
 * эти же роли выбираются. Неизвестная роль (сеть новее клиента) показывается
 * своим ключом как есть: врать пользователю про незнакомую роль хуже, чем
 * назвать её технически.
 */
const TYPE_ROLE_LABELS: Readonly<Record<string, MessageKey>> = {
  table_of_contents: 'settings.label.uzlovoyTypeRazdela',
  instructions: 'settings.label.typeInstructionAgents',
};

/** Имя роли сети для текста ошибки (ошибка d4802371). */
function typeRoleLabel(role: string): string {
  const key = TYPE_ROLE_LABELS[role];
  return key === undefined ? role : t(key);
}

/** Целое положительное число из `details` (счётчик бюджета); иначе `null`. */
function positiveIntOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * Текст превышения бюджета обхода «в иерархии» (ошибка d7334ead, ADR
 * daab6ac4). Сервер шлёт `VALIDATION_ERROR` с `details.reason =
 * 'hierarchy_budget'`, `cause` (`max_nodes` | `timeout`), `collected` (сколько
 * узлов собрано) и `limit` (предел: узлы или миллисекунды). Английский
 * `message` со словом «aborted» пользователю не показывается. Сервер старше
 * 0.18.1 без `collected`/`cause` получает общий текст без чисел — без лжи о
 * причине и без «действие отменено».
 */
function hierarchyBudgetText(details: {
  cause?: unknown;
  collected?: unknown;
  limit?: unknown;
}): string {
  const collected = positiveIntOrNull(details.collected);
  const limit = positiveIntOrNull(details.limit);
  if (collected === null || limit === null) return t('errors.hierarchyBudgetGeneric');
  if (details.cause === 'timeout') {
    return t('errors.hierarchyBudgetTimeout', [Math.max(1, Math.ceil(limit / 1000)), collected]);
  }
  if (details.cause === 'max_nodes') return t('errors.hierarchyBudget', [collected, limit]);
  return t('errors.hierarchyBudgetGeneric');
}

function serverErrorText(like: ErrorLike | null): string | null {
  const code = typeof like?.code === 'string' ? like.code : null;
  if (code === null) return null;
  const details = like?.details;
  if (typeof details === 'object' && details !== null) {
    const record = details as {
      code?: unknown;
      reason?: unknown;
      issue?: unknown;
      role?: unknown;
      status?: unknown;
      field?: unknown;
      limit?: unknown;
      cause?: unknown;
      collected?: unknown;
    };
    // Потолок тела/файла (HTTP 413 от прокси или сервера) — это не «сервер
    // недоступен»: неканонический отказ по размеру получает собственный текст
    // (ошибка df6ce440).
    if (code === 'VALIDATION_ERROR' && record.status === 413) {
      return t('errors.payloadTooLarge');
    }
    // Доменный отказ загрузки вложения несёт машинный лимит
    // (`details.field = "data_base64"`, `details.limit`) — показываем
    // фактический предел сервера вместо общего «проверьте введённые данные»
    // (ошибка df6ce440: 422 о превышении размера теряло причину).
    if (
      code === 'VALIDATION_ERROR' &&
      record.field === 'data_base64' &&
      typeof record.limit === 'number' &&
      Number.isFinite(record.limit) &&
      record.limit > 0
    ) {
      return t(
        'attachments.fileGreaterMbLimitAttachments',
        Math.floor(record.limit / (1024 * 1024)),
      );
    }
    // Ошибка d4802371: отказ по роли сети (`details.role`) получает адресный
    // текст — общий «проверьте введённые данные» не объясняет, что тип занят
    // ролью и её надо снять в настройках сети. Остальные VALIDATION_ERROR
    // идут прежним путём (code → details.reason/issue → общий текст).
    if (code === 'VALIDATION_ERROR' && typeof record.role === 'string' && record.role !== '') {
      return t('thoughtTypes.deleteRoleBlocked', typeRoleLabel(record.role));
    }
    // Превышение бюджета обхода «в иерархии» (ошибка d7334ead): причина с
    // числами по `details`, а не английский текст со словом «aborted».
    if (code === 'VALIDATION_ERROR' && record.reason === 'hierarchy_budget') {
      return hierarchyBudgetText(record);
    }
    // Локальная валидация main при добавлении подключения (ошибка e0c0ef0c):
    // адрес сервера и пустой API-key получают свои формулировки вместо
    // общего «проверьте введённые данные».
    if (code === 'VALIDATION_ERROR' && record.code === 'server_address_invalid') {
      return t('errors.serverAddressInvalid');
    }
    if (code === 'VALIDATION_ERROR' && record.code === 'api_key_empty') {
      return t('errors.apiKeyEmpty');
    }
    const token =
      typeof record.reason === 'string'
        ? record.reason
        : typeof record.issue === 'string'
          ? record.issue
          : null;
    if (token !== null) {
      const reasonKey = `errors.code.${code}.${token}` as MessageKey;
      if (hasMessage(getLang(), reasonKey)) return t(reasonKey);
    }
  }
  const key = CODE_ERROR_KEYS[code];
  if (key !== undefined) return t(key);
  return t('errors.unknownCode');
}

/**
 * Текст для `503 SERVER_UPDATING` (задача 479e37ed): штатное обновление сервера
 * — не «сервер недоступен». Срок берётся из `details.retry_after` серверного
 * конверта; нечисловое/нулевое значение — общая формулировка без срока.
 */
function serverUpdatingText(details: unknown): string {
  const retry =
    typeof details === 'object' && details !== null
      ? (details as { retry_after?: unknown }).retry_after
      : undefined;
  if (typeof retry === 'number' && Number.isFinite(retry) && retry > 0) {
    return t('errors.serverUpdating', Math.ceil(retry));
  }
  return t('errors.serverUpdatingNoRetry');
}

/**
 * Текст для `422`, адресующего запись свойства-связи: выбор — по
 * машиночитаемому `details.reason` (общий контракт с сервером,
 * `PROPERTY_SIDE_ERROR_REASON`), а не по разбору серверного сообщения.
 * Причина `property-ambiguous` приходит с `field: 'property'` — коллизия
 * display-имён разных свойств сети (0.14.1, доработка d9bc6012); остальные
 * причины адресуют сторону (`field: 'side'`). `null` — ошибка не про сторону
 * свойства: текст остаётся серверным.
 */
function propertySideErrorText(like: ErrorLike | null): string | null {
  if (like?.code !== 'VALIDATION_ERROR') return null;
  const details = like.details;
  if (typeof details !== 'object' || details === null) return null;
  const { field, reason } = details as { field?: unknown; reason?: unknown };
  if (reason === PROPERTY_SIDE_ERROR_REASON.ambiguous) return t('errors.propertyNameAmbiguous');
  if (reason === PROPERTY_SIDE_ERROR_REASON.targetType) return t('errors.propertyTargetType');
  if (reason === PROPERTY_SIDE_ERROR_REASON.selfLink) return t('errors.propertySelfLink');
  if (field !== 'side') return null;
  return reason === PROPERTY_SIDE_ERROR_REASON.mismatch
    ? t('errors.propertySideMismatch')
    : t('errors.propertySideRequired');
}

/**
 * Поля записи свойства, которые сервер называет в `details.field`
 * (`VALIDATION_ERROR`): у каждого — свой пользовательский текст. Ошибка
 * 0033ea14: диалог показывал общий «проверьте введённые данные» и не давал
 * понять, какое ограничение не принято. Идентификаторы типов не выводим —
 * они ничего не говорят пользователю (см. `error-text.test.ts`).
 */
const PROPERTY_FIELD_ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  // Природа свойства и справочник (`server/src/domain/property-service.ts`).
  key: 'errors.propertyNameInvalid',
  name: 'errors.propertyNameInvalid',
  name_forward: 'errors.propertyNameInvalid',
  name_reverse: 'errors.propertyNameInvalid',
  value_type: 'errors.propertyValueTypeInvalid',
  description: 'errors.propertyDescriptionInvalid',
  owner_type: 'errors.propertyOwnerTypeInvalid',
  property: 'errors.propertyRefInvalid',
  property_id: 'errors.propertyRefInvalid',
  value: 'errors.propertyValueInvalid',
  // Ограничения и оформление свойства-связи.
  'config.link_type_id': 'errors.propertyLinkTypeMissing',
  parent_link_type_id: 'errors.propertyLinkParentInvalid',
  'config.direction': 'errors.propertyDirectionInvalid',
  'config.allowed_target_type_ids': 'errors.propertyAllowedTargetTypeMissing',
  allowed_target_type_ids: 'errors.propertyAllowedTargetTypeMissing',
  'config.allowed_source_type_ids': 'errors.propertyAllowedSourceTypeMissing',
  allowed_source_type_ids: 'errors.propertyAllowedSourceTypeMissing',
  'config.default_value_target': 'errors.propertyDefaultTargetInvalid',
  link_color: 'errors.propertyLinkDecorationInvalid',
  link_style: 'errors.propertyLinkDecorationInvalid',
  link_width: 'errors.propertyLinkDecorationInvalid',
  // Роль привязки и форма тела подключения.
  required: 'errors.propertyBindingFieldInvalid',
  position: 'errors.propertyBindingFieldInvalid',
  mode: 'errors.propertyModeInvalid',
};

/**
 * Динамические имена `details.field` записи свойства (ошибка 84a39e75):
 * сервер строит их из имени свойства или конфигурации —
 * `<имя свойства>.default_value_target` и т. п. Разбираем ТОЛЬКО известные
 * суффиксы и шаблоны элементов: неизвестное имя остаётся нераспознанным,
 * чтобы общий текст не выдавал догадку за причину.
 */
const PROPERTY_CONFIG_FIELD_SUFFIX_KEYS: ReadonlyArray<readonly [string, MessageKey]> = [
  ['.default_value_target', 'errors.propertyDefaultTargetInvalid'],
  ['.link_type_id', 'errors.propertyLinkTypeMissing'],
  ['.direction', 'errors.propertyDirectionInvalid'],
  ['.allowed_target_type_ids', 'errors.propertyAllowedTargetTypeMissing'],
  ['.allowed_source_type_ids', 'errors.propertyAllowedSourceTypeMissing'],
];

/** Элемент пакетной правки порядка свойств: `items[N].<поле>` (`property-order-service.ts`). */
const PROPERTY_ORDER_FIELD_RE = /^items\[\d+]\.(position|property_id|side)$/;

const PROPERTY_ORDER_FIELD_KEYS: Readonly<Record<string, MessageKey>> = {
  position: 'errors.propertyOrderPositionInvalid',
  property_id: 'errors.propertyOrderPropertyInvalid',
  side: 'errors.propertyOrderSideInvalid',
};

/** Ключ подписи для точного или динамического имени поля записи свойства. */
function propertyFieldErrorKey(field: string): MessageKey | undefined {
  const exact = PROPERTY_FIELD_ERROR_KEYS[field];
  if (exact !== undefined) return exact;
  const order = PROPERTY_ORDER_FIELD_RE.exec(field);
  if (order !== null) return PROPERTY_ORDER_FIELD_KEYS[order[1] as string];
  for (const [suffix, key] of PROPERTY_CONFIG_FIELD_SUFFIX_KEYS) {
    if (field.length > suffix.length && field.endsWith(suffix)) return key;
  }
  return undefined;
}

/**
 * Отказ «тип-владелец привязки свойства не найден» (ошибка eb3afd06).
 *
 * Сервер отдаёт `NOT_FOUND` с `details.field = "type_property.owner_id"`
 * (контракт — `server/src/domain/property-service.ts`,
 * `BINDING_TYPE_MISSING_FIELD`), `details.type_name`/`details.type_id` —
 * удалённый тип, `details.side` — сторона привязки. Пользователю нужны оба
 * адреса: строка ограничения («Типы источников»/«Типы назначений»/«Типы
 * мыслей») и сам тип; иначе остаётся общий «объект не найден».
 *
 * `null` — ошибка другого класса: работает обычная цепочка `errText`.
 */
const BINDING_TYPE_MISSING_FIELD = 'type_property.owner_id';

/**
 * Подсказки вызывающего для текста отказа (ошибка eb3afd06).
 *
 * `typeName` — имя типа-владельца строки привязки, которое клиент уже знает
 * (снимок `TypeRowDraft.thoughtTypeName` в редакторе свойства). В ОСНОВЕ тип
 * удалён физически, и `details.type_name` от сервера не приходит; без
 * подсказки остаётся только короткий id, хотя имя видно в той же таблице.
 */
export interface ErrTextHints {
  typeName?: string;
}

/** Короткий id типа, когда имени нет ни в подсказке, ни в `details`. */
function shortTypeId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8);
}

function bindingTypeMissingText(
  like: ErrorLike | null,
  hintedTypeName?: string,
): string | null {
  if (like?.code !== 'NOT_FOUND') return null;
  const details = like.details;
  if (typeof details !== 'object' || details === null) return null;
  const record = details as {
    field?: unknown;
    side?: unknown;
    id?: unknown;
    type_id?: unknown;
    type_name?: unknown;
  };
  if (record.field !== BINDING_TYPE_MISSING_FIELD) return null;
  // Имя из строки редактора важнее серверных полей: сервер в основе имени не
  // знает (тип удалён физически), а пользователь видит его в той же таблице.
  const hint =
    typeof hintedTypeName === 'string' && hintedTypeName.trim() !== ''
      ? hintedTypeName.trim()
      : null;
  const name =
    hint ??
    (typeof record.type_name === 'string' && record.type_name.trim() !== ''
      ? record.type_name.trim()
      : typeof record.type_id === 'string' && record.type_id !== ''
        ? shortTypeId(record.type_id)
        : typeof record.id === 'string' && record.id !== ''
          ? shortTypeId(record.id)
          : null);
  if (name === null) return null;
  const row =
    record.side === 'source'
      ? t('propertyManager.typesIstochnikov')
      : record.side === 'target'
        ? t('propertyManager.typesNaznacheniy')
        : t('propertyManager.typesThoughts');
  return t('errors.propertyBindingTypeMissing', [name, row]);
}

/**
 * Причина отказа записи свойства по `details.field` и `details.fields`
 * (ошибки 0033ea14, 84a39e75, DoD 3). Неизвестные серверу поля тела — тоже
 * конкретная причина: перечисляем их, а не отдаём общий текст кода. `null` —
 * причина не про поля свойства: работает обычная цепочка `errText`.
 */
function propertyFieldErrorText(like: ErrorLike | null): string | null {
  if (like?.code !== 'VALIDATION_ERROR') return null;
  const details = like.details;
  if (typeof details !== 'object' || details === null) return null;
  const record = details as { field?: unknown; fields?: unknown };
  if (typeof record.field === 'string') {
    const key = propertyFieldErrorKey(record.field);
    if (key !== undefined) return t(key);
  }
  if (
    Array.isArray(record.fields) &&
    record.fields.length > 0 &&
    record.fields.every((field): field is string => typeof field === 'string')
  ) {
    return t('errors.propertyUnknownFields', record.fields.join(', '));
  }
  return null;
}

/** Formats an ISO date as a short date of the current UI language. */
export function fmtDate(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return formatDate(date);
}

/** Formats an ISO timestamp as short date + medium time of the current language. */
export function fmtDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatDateTime(date);
}

/** True when `text` looks like an http(s) URL. */
export function isHttpUrl(text: string): boolean {
  return /^https?:\/\//i.test(text.trim());
}

/** The four font-style flags of a thought/thought-type (02-data-model.md §3.1.1). */
export interface FontFlags {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

/**
 * Applies font flags to a flat (non-canvas) element via inline styles. The
 * `font-bold`/… utility classes only exist scoped to `.cloud … .cloud-title`
 * (styles.css), so type lists and combobox rows must style themselves inline —
 * exactly like their colours do.
 */
export function applyFontFlags(target: HTMLElement, flags: FontFlags): void {
  target.style.fontWeight = flags.bold ? '600' : '';
  target.style.fontStyle = flags.italic ? 'italic' : '';
  target.style.textDecorationLine =
    flags.underline && flags.strike
      ? 'underline line-through'
      : flags.underline
        ? 'underline'
        : flags.strike
          ? 'line-through'
          : '';
}

/**
 * Placeholder for a value: replaces missing inputs with a default and avoids
 * `null`/`undefined` in typed code paths.
 */
export function orDefault<T>(value: T | null | undefined, fallback: T): T {
  return value ?? fallback;
}

/**
 * Minimal selection shape {@link hasTextSelection} reads — a structural
 * subset of DOM `Selection` so the predicate stays unit-testable under Node
 * (the same trick as `ShortcutEventLike` in lib/dialog.ts).
 */
export interface TextSelectionLike {
  rangeCount: number;
  isCollapsed: boolean;
  toString(): string;
  getRangeAt(index: number): { getClientRects(): { length: number } };
}

/**
 * True when the selection is a real, visible DOM text selection that the
 * native Ctrl+C must honour instead of the global thought-copy handler
 * (error b6690109): non-collapsed, non-whitespace text inside *rendered*
 * content — e.g. text selected in a comment's view mode (`.comment-view`),
 * which is not an editable surface.
 *
 * The client-rects check drops phantom selections: a range can survive in
 * DOM that is no longer rendered (e.g. the hidden CM6 subtree after a
 * markdown field returns to view mode). Such a selection has no rects and
 * must not block the thought copy.
 */
export function hasTextSelection(selection: TextSelectionLike | null): boolean {
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return false;
  if (selection.toString().trim() === '') return false;
  return selection.getRangeAt(0).getClientRects().length > 0;
}

/**
 * Places a body-mounted, fixed-position dropdown under `anchor`, flipping up
 * when the bottom screen edge interferes — the shared placement of the
 * property-value pickers (08-ui-spec.md §6.3). The list is never narrower than
 * the anchor and never wider than `maxWidth`. `minWidth` поднимает нижнюю
 * границу ширины (поле «Свойство связи» просит список заметно шире узкого
 * поля ввода — имена сторон и пары не помещались, ошибка 5817b009).
 */
export function positionBodyDropdown(
  list: HTMLElement,
  anchor: HTMLElement,
  maxWidth = 320,
  minWidth = 0,
): void {
  if (minWidth > 0) list.style.minWidth = `${minWidth}px`;
  const rect = anchor.getBoundingClientRect();
  const listRect = list.getBoundingClientRect();
  const cap = Math.max(maxWidth, minWidth);
  const width = Math.max(rect.width, minWidth, Math.min(listRect.width, cap));
  const left = Math.max(6, Math.min(rect.left, window.innerWidth - width - 6));
  let top = rect.bottom + 2;
  if (top + listRect.height > window.innerHeight - 6 && rect.top > listRect.height + 6) {
    top = Math.max(6, rect.top - listRect.height - 2);
  }
  list.style.left = `${Math.round(left)}px`;
  list.style.top = `${Math.round(top)}px`;
  list.style.width = `${Math.round(width)}px`;
}
