/**
 * Обновление сети — единая доменная реализация (ADR 8c93f03a, веха 7 версии
 * 0.8.2). Обе точки входа — `PATCH /networks/:id` и патч-ветка
 * `etn.networks.write` — раньше были построчными копиями одной и той же
 * логики; ради копии MCP-слой импортировал хелпер из `routes/networks.ts` —
 * единственную инверсию зависимости сервера. Теперь логика живёт здесь,
 * а фасады только разбирают вход, вызывают {@link updateNetwork} и
 * отправляют real-time событие своего контекста.
 *
 * Авторизация (owner|admin) остаётся в фасадах: REST проверяет её через
 * members-кэш, MCP — через `systemDb.getMemberRole`; домен получает уже
 * авторизованного актора.
 */

import { EtnError, normalizeLanguageTag, validateTypeRoles, type Network, type UpdateNetworkInput } from '@etn/shared';

import type { SystemDb } from '../db/system-db.js';
import type { NetworkService } from './network-service.js';
import type { AssignHomeThoughtResult } from './network-home-service.js';

/**
 * Привести поле markdown-самоописания PATCH-тела к значению для записи
 * (task O5): `undefined` — сохранить текущее, `null` или пустая строка —
 * очистить, непустая строка — записать. Вынесено из `routes/networks.ts`,
 * откуда его раньше импортировал MCP-фасад.
 */
export function normalizeOptionalText(
  incoming: string | null | undefined,
  current: string | null,
): string | null {
  if (incoming === undefined) {
    return current;
  }
  if (incoming === null) {
    return null;
  }
  if (typeof incoming !== 'string') {
    return current;
  }
  return incoming.length === 0 ? null : incoming;
}

/** Поля самоописания сети с жёстким серверным пределом (требование 2da0e70e). */
export type NetworkSelfDescriptionField = 'description' | 'when_to_use';

/**
 * Предел самоописания сети — 600 знаков Unicode (требование `2da0e70e`).
 *
 * Считаются КОДОВЫЕ ТОЧКИ, не UTF-16-единицы (N17): суррогатная пара — один
 * знак, строка никогда не разрезается посередине пары. Поэтому зодовая
 * `.max(600)` здесь не годится — она считает UTF-16 code units.
 */
export const NETWORK_SELF_DESCRIPTION_MAX_CHARS = 600;

/**
 * Число знаков Unicode (code points) в строке. `for…of` обходит строку по
 * кодовым точкам, поэтому эмодзи-суррогат считается одним знаком.
 */
export function networkTextLength(value: string): number {
  let length = 0;
  for (const _char of value) {
    length += 1;
  }
  return length;
}

/**
 * Проверить предел одного поля самоописания сети.
 *
 * `null`/`undefined` предела не нарушают. Нарушение — `VALIDATION_ERROR`
 * (422 на REST) с `details: { field, value }`: одинаково во всех каналах —
 * `POST /networks` (там проверяется только `description`), `PATCH
 * /networks/{id}` и MCP `etn.ops { action: "networks.write" }`.
 */
export function assertNetworkSelfDescriptionLimit(
  field: NetworkSelfDescriptionField,
  value: string | null | undefined,
): void {
  if (value === null || value === undefined) {
    return;
  }
  const length = networkTextLength(value);
  if (length > NETWORK_SELF_DESCRIPTION_MAX_CHARS) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `${field} must be at most ${NETWORK_SELF_DESCRIPTION_MAX_CHARS} Unicode code points; got ${length}.`,
      { field, value },
    );
  }
}

/**
 * Разобрать `description`/`when_to_use` патча и проверить предел ТОЛЬКО
 * изменяемых значений — требование `7faff500`: значение, равное хранимому,
 * не проверяется, поэтому уже сохранённое длинное самоописание не делает
 * сеть нередактируемой (клиент шлёт `PATCH` полным набором изменённых полей).
 *
 * Одна функция на оба входа: домен применяет возвращённые значения, а
 * MCP-фасад вызывает её ДО списания бюджета записи, чтобы отказ по пределу
 * не тратил бюджет и не писал `audit_log`.
 */
export function resolveNetworkSelfDescriptionPatch(
  existing: Pick<Network, 'description' | 'when_to_use'>,
  patch: Pick<UpdateNetworkInput, 'description' | 'when_to_use'>,
): { description: string | null; when_to_use: string | null } {
  const description = normalizeOptionalText(patch.description, existing.description);
  const whenToUse = normalizeOptionalText(patch.when_to_use, existing.when_to_use);
  if (description !== existing.description) {
    assertNetworkSelfDescriptionLimit('description', description);
  }
  if (whenToUse !== existing.when_to_use) {
    assertNetworkSelfDescriptionLimit('when_to_use', whenToUse);
  }
  return { description, when_to_use: whenToUse };
}

/** Актор обновления: кто сделал и (для MCP) отметка канала вызова. */
export interface UpdateNetworkActor {
  userId: string;
  /** Пометка `via` для `audit_log` (ставит только MCP-фасад). */
  via?: string;
}

/** Результат обновления: свежая карточка сети + изменённые поля. */
export interface UpdateNetworkResult {
  network: Network;
  /**
   * Только реально изменившиеся поля — для real-time события
   * `network.updated` (04-realtime.md §4.6); фасад шлёт событие, если
   * объект не пуст.
   */
  changes: Record<string, unknown>;
}

/**
 * Применить патч к сети (общая ветка PATCH-операции).
 *
 * Патч, не меняющий ни одного поля, — no-op: карточка сети не перезаписывается,
 * `audit_log` и `network.updated` не появляются, `networks.updated_at` не
 * двигается (для повтора HOME это прямо требует спека `7de2f3e0`).
 *
 * @param systemDb   — открытая `_system.db` (репозиторий сетей/аудита).
 * @param networkService — для `validateTypeRoles` (проверка id типов по data.db).
 * @param existing   — карточка сети ДО обновления (фасад уже прочитал её,
 *                    чтобы сформулировать свою ошибку NOT_FOUND).
 * @param patch      — разобранное тело запроса.
 * @param actor      — автор (и опциональная отметка `via`).
 */
export function updateNetwork(
  systemDb: SystemDb,
  networkService: Pick<NetworkService, 'validateTypeRoles' | 'setHomeThought'>,
  existing: Network,
  patch: UpdateNetworkInput,
  actor: UpdateNetworkActor,
): UpdateNetworkResult {
  const displayName =
    typeof patch.display_name === 'string'
      ? patch.display_name.trim() || existing.display_name
      : existing.display_name;
  // Markdown self-description fields (task O5): null/empty clears, undefined
  // preserves. Предел 600 знаков проверяется только у изменяемых значений
  // (требование 7faff500) — в том числе в MCP-фасаде до списания бюджета.
  const { description, when_to_use: whenToUse } = resolveNetworkSelfDescriptionPatch(
    existing,
    patch,
  );
  const conventions = normalizeOptionalText(patch.conventions, existing.conventions);
  const examples = normalizeOptionalText(patch.examples, existing.examples);
  // type_roles (task ba024a45 / 0.7.2, ADR 46d17a91): partial update —
  // absent keys preserve, present keys (включая явный null) переопределяют.
  // Мерж — до второй ступени валидации, чтобы устаревший id ловился даже
  // когда вызывающий ставит только одну роль.
  const mergedRoles =
    patch.type_roles === undefined
      ? existing.type_roles
      : { ...existing.type_roles, ...validateTypeRoles(patch.type_roles) };
  const validatedRoles = networkService.validateTypeRoles(existing.id, mergedRoles);

  // Первый день недели сети (требование 1b77decd, 0.13.1): `undefined` —
  // сохранить текущий; иначе обязан быть целым 1..7 (ISO пн..вс).
  let firstDayOfWeek = existing.first_day_of_week;
  if (patch.first_day_of_week !== undefined) {
    const value = patch.first_day_of_week;
    if (!Number.isInteger(value) || value < 1 || value > 7) {
      throw new EtnError(
        'VALIDATION_ERROR',
        "first_day_of_week must be an integer from 1 (Monday) to 7 (Sunday).",
        { field: 'first_day_of_week', value },
      );
    }
    firstDayOfWeek = value;
  }

  // Язык сети (ADR daab6ac4 §2, задача f99f0542): `undefined` — сохранить
  // текущий; `null` — «использовать язык сервера»; строка — конкретный тег,
  // канонизируется. Наличие каталога перевода сервер не проверяет.
  let language = existing.language;
  if (patch.language !== undefined) {
    if (patch.language === null) {
      language = null;
    } else {
      const normalized = normalizeLanguageTag(patch.language);
      if (normalized === null) {
        throw new EtnError(
          'VALIDATION_ERROR',
          'language must be null or a valid BCP-47 language tag.',
          { field: 'language', value: patch.language },
        );
      }
      language = normalized;
    }
  }

  // HOME сети (требование 7de2f3e0, задача 1013b281): `undefined` — не
  // трогать; id — назначить. Операция идёт ПЕРВОЙ доменной записью: её
  // отказы (чужая/неактивная/помеченная/несуществующая мысль) не должны
  // оставлять частично записанную карточку сети. `null` не принимается —
  // сеть без HOME аномальна (REST тело не валидируется схемой, поэтому
  // проверка типа здесь, а не только в MCP-контракте).
  let homeResult: AssignHomeThoughtResult | null = null;
  if (patch.home_thought_id !== undefined) {
    if (typeof patch.home_thought_id !== 'string' || patch.home_thought_id.trim() === '') {
      throw new EtnError(
        'VALIDATION_ERROR',
        'home_thought_id must be a non-empty thought id.',
        { field: 'home_thought_id', value: patch.home_thought_id },
      );
    }
    homeResult = networkService.setHomeThought(
      existing.id,
      patch.home_thought_id.trim(),
      actor.userId,
    );
  }

  // Real-time (E3, 04-realtime.md §4.6): только изменённые поля — подписчики
  // мержат на месте. Список считается ДО записи: пустой список — no-op патч.
  const changes: Record<string, unknown> = {};
  if (displayName !== existing.display_name) changes['display_name'] = displayName;
  if (description !== existing.description) changes['description'] = description;
  if (whenToUse !== existing.when_to_use) changes['when_to_use'] = whenToUse;
  if (conventions !== existing.conventions) changes['conventions'] = conventions;
  if (examples !== existing.examples) changes['examples'] = examples;
  if (JSON.stringify(validatedRoles) !== JSON.stringify(existing.type_roles)) {
    changes['type_roles'] = validatedRoles;
  }
  if (firstDayOfWeek !== existing.first_day_of_week) {
    changes['first_day_of_week'] = firstDayOfWeek;
  }
  if (language !== existing.language) {
    changes['language'] = language;
  }
  // Смена мысли-входа (задача 1013b281): повторное назначение той же HOME —
  // no-op, события нет.
  const appliedHome = homeResult !== null && !homeResult.unchanged ? homeResult : null;
  if (appliedHome !== null) {
    changes['home_thought_id'] = appliedHome.home_thought_id;
  }

  // Ни одного изменённого поля — no-op: карточка сети не перезаписывается,
  // `audit_log` не растёт, `networks.updated_at` не двигается. Спека
  // (`7de2f3e0`, `4a2ed9dc`) требует для повтора HOME «ни записи, ни события»;
  // общее правило честнее частного: патч без изменений следа не оставляет.
  if (Object.keys(changes).length === 0) {
    return { network: existing, changes };
  }

  systemDb.updateNetwork(existing.id, {
    displayName,
    description,
    when_to_use: whenToUse,
    conventions,
    examples,
    type_roles: validatedRoles,
    first_day_of_week: firstDayOfWeek,
    language,
  });
  systemDb.insertAuditLog({
    actorUserId: actor.userId,
    networkId: existing.id,
    category: 'network',
    action: 'network.update',
    targetType: 'network',
    targetId: existing.id,
    details: {
      display_name: displayName,
      description,
      when_to_use: whenToUse,
      conventions,
      examples,
      type_roles: validatedRoles,
      first_day_of_week: firstDayOfWeek,
      language,
      // Только реальная смена входа: повтор HOME не оставляет в details следа.
      ...(appliedHome === null ? {} : { home_thought_id: appliedHome.home_thought_id }),
      ...(actor.via !== undefined ? { via: actor.via } : {}),
    },
  });

  const network = systemDb.getNetworkById(existing.id);
  if (network === null) {
    throw new EtnError('INTERNAL', "The network disappeared right after the update.", {
      network_id: existing.id,
    });
  }
  return { network, changes };
}
