/**
 * Общие формы ответов REST-операций (задача 120385ba, версия 0.8.2).
 *
 * Единственный источник для форм ответов, которые НЕ являются простым DTO:
 * композиция сущности со счётчиками, «плоское» дополнение сущности
 * вычислительными полями, отчёты. Раньше такие формы объявлялись дважды —
 * сервер собирал объект инлайном и отправлял через `sendSuccess`, клиент
 * независимо писал такой же inline-тип в `rest-client.ts`. Обе стороны
 * компилировались, но расходились: клиент ждал `{ property, … }`, сервер
 * отдавал плоский `{ ...property }` (ошибка c83f0215, коммит d548888).
 *
 * Правило: если форма ответа не сводится к одному DTO — объявляй её здесь и
 * используй на обеих сторонах (`server`/`client`). Тогда рассинхрон ловит
 * `tsc`, а сторож `client/tests/guard-rest-response-contracts.test.ts`
 * не даёт вернуться inline-типам в `rest-client.ts`.
 */

import type { DuplicateMatchKind, IconKind, PropertyValueType } from '../enums.js';

import type { CrossNetworkTruncationReason } from './search.js';

import type { ActivityRow } from './activity.js';
import type { AuditLogEntry, ImportSummary } from './api.js';
import type { LayerEcho } from './layer.js';
import type { ApiKeyWithSecret, User } from './user.js';
import type {
  EffectiveThoughtCustomView,
  EffectiveThoughtTypeView,
  EffectiveThoughtView,
  ThoughtCustomView,
  ThoughtTypeView,
  ThoughtViewScope,
} from './thought-type-view.js';
import type { NetworkProperty } from './thought-type.js';
import type { ThoughtRef } from './thought.js';
import type { FocusNeighbor } from './thought.js';
import type { NetworksCatalog } from './network.js';
import type { CrossNetworkTokenIssue } from './query.js';
import type { FilterDiagnostic } from './filter-ast.js';
import type { StructureQueryResponse } from './structure.js';

/**
 * `POST /admin/users` — двойной ответ при создании пользователя с ключом:
 * сам пользователь + его одноразовый ключ (полный текст ключа виден один раз).
 */
export interface AdminUserWithKey {
  user: User;
  key: ApiKeyWithSecret;
}

/**
 * `GET /admin/audit` — страница журнала аудита. `total` — размер окна до
 * пагинации (в success-конверте едет в `meta`).
 */
export interface AuditListResult {
  entries: AuditLogEntry[];
  total: number;
}

/**
 * Этап задания обновления сервера — значения сущности «Задание обновления
 * сервера» 1f39811c (задача 0a27a63b). Терминальные — `done` и `failed`;
 * остальные означают «обновление идёт».
 */
export type UpdateJobStage =
  | 'preparing'
  | 'backing-up'
  | 'stopping'
  | 'installing'
  | 'starting'
  | 'health-check'
  | 'done'
  | 'rolling-back'
  | 'failed';

/**
 * Машиночитаемые причины сбоя задания обновления сервера — `UpdateJob.reason`
 * (задача 4f6c972a, ADR daab6ac4 §4).
 *
 * `error` задания — английский диагностический текст для разработчиков,
 * агентов и журналов; пользовательский текст клиент строит по ЭТИМ значениям
 * (и параметрам `failed_stage`/`exit_code`/`log_path`), не разбирая `error`.
 * Значения — протокольные идентификаторы, не локализуются (ADR §6).
 *
 *   * `installer-target` — runner не принял целевой ассет (не-HTTPS, нет
 *     ссылки/хеша);
 *   * `installer-download` — установщик не скачался;
 *   * `installer-hash` — SHA-256 скачанного установщика не сошёлся;
 *   * `installer-launch` — процесс установщика не стартовал;
 *   * `installer-exit` — установщик завершился ненулевым кодом (`exit_code`):
 *     сбой до замены файлов (файлы не тронуты, откат не нужен) либо после
 *     замены — тогда откат выполнил сам установщик;
 *   * `installer-precondition` — код 20: установщику нужен ручной режим;
 *   * `installer-timeout` — установщик не уложился в тайм-аут и оставлен
 *     работать;
 *   * `not-a-service` — сервер запущен не службой Windows, автообновление
 *     невозможно (сценарий 6b7c09a9);
 *   * `interrupted` — задание восстановлено при старте сервера: цель не
 *     достигнута, задание не возобновляется (`failed_stage` — где остановилось);
 *   * `internal` — непредвиденная ошибка задания.
 */
export const UPDATE_JOB_FAILURE_REASONS = [
  'installer-target',
  'installer-download',
  'installer-hash',
  'installer-launch',
  'installer-exit',
  'installer-precondition',
  'installer-timeout',
  'not-a-service',
  'interrupted',
  'internal',
] as const;
export type UpdateJobFailureReason = (typeof UPDATE_JOB_FAILURE_REASONS)[number];

/** Значение из `reason` задания — известная причина сбоя? */
export function isUpdateJobFailureReason(value: unknown): value is UpdateJobFailureReason {
  return (
    typeof value === 'string' &&
    (UPDATE_JOB_FAILURE_REASONS as readonly string[]).includes(value)
  );
}

/**
 * Задание обновления сервера в том виде, в каком его отдают admin-эндпоинты
 * (`POST /system/update/apply`, `GET /system/update/progress`) — поля
 * сущности 1f39811c плюс машиночитаемая причина сбоя (задача 4f6c972a).
 * Контракт общий: сервер собирает payload этим типом, клиент читает его же
 * (стандарт 01268f2d).
 */
export interface UpdateJob {
  id: string;
  target_version: string;
  stage: UpdateJobStage;
  /** ISO-8601 момента создания задания. */
  started_at: string;
  /**
   * Английский диагностический текст сбоя (`failed`). У восстановленного
   * после перезапуска задания `done` — справочное пояснение итога (какая
   * версия достигнута, когда); `null` — сбоя и пояснения нет (сущность
   * 1f39811c). Пользователю не показывается: причина строится по `reason`,
   * а когда поля нет (задания, сохранённые до его появления), клиент
   * показывает общий локализованный текст; из `error` берётся только путь
   * к журналу установщика (ADR daab6ac4 §4).
   */
  error: string | null;
  /**
   * Машиночитаемая причина сбоя (`failed`); `null` — сбоя нет либо задание
   * сохранено до появления поля. Пользовательский текст строится по ней.
   */
  reason: UpdateJobFailureReason | null;
  /**
   * Этап, на котором задание остановилось: для `interrupted` — последний
   * записанный этап до перезапуска процесса, для остальных сбоев — этап в
   * момент отказа. `null` — сбой не связан с этапом либо неизвестен.
   */
  failed_stage: UpdateJobStage | null;
  /**
   * Код возврата установщика (`installer-exit`); `null` — кода нет или сбой
   * произошёл до/без запуска установщика.
   */
  exit_code: number | null;
  /** Путь к журналу установщика; `null` — журнал не найден или не искался. */
  log_path: string | null;
  /** Путь к архиву БД; `null` — неизвестен (архив создаёт установщик). */
  backup_path: string | null;
}

/** Каналы проверки обновлений сервера (`ETN_UPDATE_CHANNEL`). */
export const UPDATE_CHANNELS = ['stable', 'prerelease'] as const;
/** Канал проверки обновлений сервера (`ETN_UPDATE_CHANNEL`). */
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/** Режимы развёртывания сервера (поле `deployment` кеша проверки). */
export const SERVER_DEPLOYMENTS = ['windows-service', 'standalone', 'docker'] as const;

/**
 * Режим развёртывания сервера (поле `deployment` кеша проверки, сущность
 * 6f79610d): служба Windows, обычный процесс или контейнер Docker.
 */
export type ServerDeployment = (typeof SERVER_DEPLOYMENTS)[number];

/**
 * `GET /api/v1/system/update` и `POST /api/v1/system/update/check` — снимок
 * кеша проверки обновлений (сущность 6f79610d) плюс инструкция обновления.
 * Сервер собирает payload с `satisfies SystemUpdateStatus` (`statusPayload`),
 * клиент читает тот же тип (стандарт 01268f2d, задача ca26c59d).
 */
export interface SystemUpdateStatus {
  /** Версия работающего сервера. */
  current_version: string;
  /** Доступная версия строго новее текущей; `null` — обновлений нет. */
  available_version: string | null;
  /** Канал проверки. */
  channel: UpdateChannel;
  /** ISO-8601 момента последней завершённой проверки; `null` — проверок не было. */
  checked_at: string | null;
  /** Текст последней ошибки проверки; `null` — последняя проверка успешна. */
  check_error: string | null;
  /** Ссылка на установщик; `null` — нет обновления или Docker. */
  download_url: string | null;
  /** SHA-256 установщика; `null` — нет обновления или Docker. */
  sha256: string | null;
  /** Режим развёртывания сервера; определяет доступность кнопки обновления. */
  deployment: ServerDeployment;
  /**
   * Инструкция обновления: для `docker` — команда обновления контейнера и
   * пояснение о сохранности данных (задача c79afe43), иначе `null`.
   */
  instruction: string | null;
}

/**
 * Кеш проверки обновлений (форма сущности 6f79610d) — `SystemUpdateStatus`
 * без `instruction`: сервер хранит ровно эти поля, а статус добавляет
 * инструкцию обновления. Тип выведен из общего контракта, чтобы поле,
 * случайно добавленное в кеш, не просочилось в ответ через spread
 * (задача bdd17318).
 */
export type UpdateCache = Omit<SystemUpdateStatus, 'instruction'>;

/**
 * `GET /api/v1/system/update/progress` — последнее задание обновления или
 * `null`, если заданий ещё не было. Общий контракт сервера и клиента
 * (стандарт 01268f2d).
 */
export interface SystemUpdateProgress {
  job: UpdateJob | null;
}

/** `POST /networks/{nid}/thoughts/{id}/focus-order` — порядок обхода фокуса. */
export interface FocusOrderResult {
  focus_thought_id: string;
  dir: string;
  ordered_ids: string[];
}

/**
 * `GET /networks/{nid}/thoughts/{id}/neighbors` — страница соседей с
 * метаданными пагинации (задача c8fa74ba). `items` — сами строки (форма
 * {@link FocusNeighbor}), `total`/`limit`/`offset` сервер отдаёт в `meta`
 * списка; клиент сводит их в одну форму источником порционной подгрузки
 * секторов карты мыслей и выпадающих списков целей.
 */
export interface NeighborPage {
  items: FocusNeighbor[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * `GET /networks/{nid}/thought-types/{id}/views` — собственные отборы типа
 * (`data`) плюс эффективный набор с учётом предков (`meta.effective`).
 */
export interface ThoughtTypeViewsResult {
  data: ThoughtTypeView[];
  meta: { effective: EffectiveThoughtTypeView[] };
}

/**
 * `GET /networks/{nid}/thoughts/{id}/views` — собственные внетиповые отборы
 * мысли (`data`) плюс полный эффективный набор с `?include_effective=true`
 * (`meta.effective`: типовые по цепочке + внетиповые, со `scope`/`defined_on`
 * и перекрытием, требование 045f539a).
 */
export interface ThoughtViewsResult {
  data: ThoughtCustomView[];
  meta: { effective?: EffectiveThoughtView[] };
}

/** Направления рёбер вершины отбора (мета прогона, `focus-filter-strip`). */
export interface ViewDirectionFlags {
  has_incoming: boolean;
  has_outgoing: boolean;
}

/** Нераспознанный токен определения отбора (мета прогона). */
export interface ViewUnresolvedToken {
  token: string;
  reason: string;
  message: string;
}

/** `meta` прогона отбора типа мысли (`POST /thoughts/{id}/views/{view}/run`). */
export interface RunThoughtTypeViewMeta {
  total: number;
  limit: number;
  offset: number;
  directions: Record<string, ViewDirectionFlags>;
  /**
   * Владелец исполненного отбора. `scope` различает типовой отбор и
   * внетиповой отбор самой мысли (требование 045f539a, 0.14.1); `defined_on`
   * называет владельца (тип или мысль). `type_id` заполняется ТОЛЬКО для
   * типового отбора — у внетипового владелец мысль, подменять её типом нельзя.
   */
  view: {
    id: string;
    name: string;
    scope: ThoughtViewScope;
    defined_on: string;
    type_id?: string;
  };
  sort?: string;
  order?: string;
  unresolved?: ViewUnresolvedToken[];
  /**
   * Жёлтая диагностика (требование 325efc13): свойство условия отвязано от типа
   * отбора — отбор исполнен по фактическим значениям вне типа. Пусто/отсутствует
   * — предупреждений нет. Красная диагностика приходит ошибкой `VALIDATION_ERROR`.
   */
  warnings?: FilterDiagnostic[];
}

/**
 * Ответ `POST /thought-types/{id}/views/{viewId}/move-to-thought`
 * (операция 85414fbd, 0.14.1): карточка отбора у НОВОГО владельца-мысли.
 * Именованный тип-алиас фиксирует форму ответа в общем контракте (прецедент
 * c83f0215): сервер связывает payload через `satisfies`, клиент читает этот же
 * тип и не заводит inline-форму.
 */
export type TypeViewMoveToThoughtResult = EffectiveThoughtCustomView;

/**
 * Ответ `POST /thoughts/{id}/views/{viewId}/move-to-type` (операция 85414fbd,
 * 0.14.1): карточка отбора у НОВОГО владельца-типа. `version` начинается
 * заново, `position` — в конец получателя (домен `thought-view-transfer.ts`).
 */
export type CustomViewMoveToTypeResult = ThoughtTypeView;

/** Результат прогона отбора: страница мыслей + мета (в success-конверте `meta`). */
export interface RunThoughtTypeViewResult {
  data: ThoughtRef[];
  meta: RunThoughtTypeViewMeta;
}

/** Счётчики справочника свойств (`GET /properties`, `GET /properties/{id}`). */
export interface RegistryPropertyCounters {
  types_count: number;
  values_count: number;
  /** Только для `value_type = 'link'`: привязки на стороне источника. */
  types_source_count?: number;
  /** Только для `value_type = 'link'`: привязки на стороне цели. */
  types_target_count?: number;
  /**
   * Только для `value_type = 'link'`: типы мыслей, подключившие свойство со
   * стороны источника (`type_properties.side = 'source'`). Вычисляется по
   * реестру привязок, не хранится (0.8.2, ошибка f8f8fa49): заполняешь
   * сторону НАЗНАЧЕНИЯ — допустимые источники берутся отсюда. Ключи
   * `config.allowed_*_type_ids` к этим полям отношения не имеют.
   */
  binding_source_type_ids?: string[];
  /**
   * Только для `value_type = 'link'`: типы мыслей, подключившие свойство со
   * стороны назначения (`type_properties.side = 'target'`). Вычисляется по
   * реестру привязок, не хранится: заполняешь сторону ИСТОЧНИКА — допустимые
   * цели берутся отсюда.
   */
  binding_target_type_ids?: string[];
}

/** Свойство справочника + счётчики привязок и значений. */
export type NetworkPropertyWithCounters = NetworkProperty & RegistryPropertyCounters;

/**
 * `PATCH /networks/{nid}/properties/{id}` — НОВОЕ свойство, «расплющенное»
 * вместе со следом конверсии `value_type` (не конверт `{ property, … }`).
 */
export type NetworkPropertyUpdateResult = NetworkProperty & {
  converted: number;
  dropped: number;
};

/**
 * `DELETE /networks/{nid}/properties/{id}` — id удалённого свойства и число
 * рёбер, потерявших `type_id` и ставших структурными (`null` — не связи).
 */
export interface NetworkPropertyDeleteResult {
  id: string;
  links_becoming_structural: number | null;
}

/** Одна привязка свойства к типу-владельцу в usage-отчёте. */
export interface PropertyUsageBinding {
  owner_type: 'thought_type' | 'link_type';
  owner_id: string;
  owner_name: string;
  required: boolean;
  values_in_type_count: number;
}

/** Полный отчёт usage свойства справочника. */
export interface PropertyUsageReport {
  bindings: PropertyUsageBinding[];
  values_in_type_count: number;
  values_outside_type_count: number;
  /** Множества id типов-владельцев (диагностика dichotomy «in/out of type»). */
  thought_types: string[];
  link_types: string[];
}

/**
 * `GET /networks/{nid}/properties/{id}/usage` — свойство + его usage-отчёт
 * (домен считает отчёт, роут добавляет идентичность свойства).
 */
export interface NetworkPropertyUsage extends PropertyUsageReport {
  property_id: string;
  name: string;
  value_type: PropertyValueType;
}

/**
 * Семантика `GET /thoughts/duplicates` (ошибка 11f14a81).
 *
 * - `dedupe` (по умолчанию) — строгий поиск ДУБЛЕЙ: точные совпадения,
 *   wildcard-синоним как основа словоформы (короткое окончание), partial —
 *   слова ввода начинают название/литеральный синоним. Подстрочные совпадения
 *   и слова из середины чужого названия дублями не считаются.
 * - `search` — прежнее поведение живого поиска (диалог добавления, пикеры
 *   мыслей): подстрочные кандидаты с неявными `*`.
 */
export type DuplicateSearchMode = 'dedupe' | 'search';

/** Кандидат дубля из `GET /thoughts/duplicates` (08-ui-spec.md §4.4). */
export interface DuplicateHit {
  id: string;
  /** Id сети-владельца кандидата. Присутствует только в кросс-сетевом ответе
   *  (задача eb1a3f43); для одиночной сети сеть известна из контекста. */
  network_id?: string;
  title: string;
  /** Display forms of the candidate's synonyms. */
  synonyms: string[];
  /** Strongest match found. */
  matched_on: DuplicateMatchKind;
  /** Synonym text that matched, when `matched_on === 'synonym'`. */
  matched_synonym?: string;
  /** The candidate's own thought type (for icon/style resolution). */
  type_id: string | null;
  /** Own icon, when set; the caller falls back to the type's icon. */
  icon: string | null;
  icon_kind: IconKind;
  /** HEX-цвет символа иконки или `null` (задача 4105bd6a). */
  icon_color?: string | null;
  /** Own style overrides (nullable: inherit the type defaults). */
  fg_color: string | null;
  bg_color: string | null;
  font_bold: boolean | null;
  font_italic: boolean | null;
  font_underline: boolean | null;
  font_strike: boolean | null;
  /** Title of one parent (lexicographically first), for disambiguation. */
  parent_title: string | null;
}

/**
 * Кросс-сетевой ответ `etn.thoughts.find_duplicates` (задача eb1a3f43): массив
 * хитов с проставленным `network_id` плюс справочник сетей (`id` +
 * `display_name`). Для одиночной сети инструмент возвращает голый массив
 * `DuplicateHit[]` — поведение не изменилось (см. задачу 120385ba).
 */
export interface CrossNetworkDuplicateResponse {
  hits: DuplicateHit[];
  networks: NetworksCatalog;
  /** True, когда суммарная выдача обрезана потолком веера (задача 29bc5673). */
  truncated?: boolean;
  /** Причина обрезки веерной выдачи; `null` — не обрезано. */
  reason?: CrossNetworkTruncationReason | null;
}

/**
 * Кросс-сетевой ответ `POST /thoughts/query` с `network_ids` в теле
 * (задача eb1a3f43, требование c98d5d19): обычный `StructureQueryResponse`
 * плюс справочник сетей (`id` + `display_name`). Каждый `items[i]` несёт
 * `network_id`. Для одиночной сети инструмент возвращает голый
 * `StructureQueryResponse` без `networks` — поведение не изменилось.
 */
export type CrossNetworkStructureQueryResponse = StructureQueryResponse & {
  networks: NetworksCatalog;
  /**
   * Неразрешимые токены AST, агрегированные по сетям (требование b7fdab20):
   * `{ network_id, token, reason }`. Отсутствует/пусто — всё разрешилось.
   * Паритет с MCP-веером (`etn.thoughts.query` с `network_ids`).
   */
  unresolved?: CrossNetworkTokenIssue[];
};

/** `POST /networks/{nid}/thoughts/export` — поставленная задача экспорта. */
export interface ExportJobStartResult {
  job_id: string;
}

/**
 * `GET /networks/{nid}/activity` — страница журнала. `total` едет в
 * success-конверте (`meta`), клиент склеивает оба поля в один ответ.
 */
export interface ActivityListResult {
  rows: ActivityRow[];
  total: number;
}

/** `POST /activity/rollup` — итог свёртки журнала. */
export interface ActivityRollupResult {
  removed: number;
  kept: number;
}

/** `POST /activity/truncate` — итог жёсткой обрезки журнала. */
export interface ActivityTruncateResult {
  removed: number;
}

/** `POST /locks/clear` — сколько блокировок снято. */
export interface LocksClearResult {
  cleared: number;
}

/**
 * `POST /networks/{nid}/import/commit` — итог импорта вместе с эхом слоя
 * `meta.layer` (контракт D; задача 423a4288, Q17 техпроекта
 * 6d4161de-1751-4a9a-992d-4042c55c07e1). Клиент собирает форму из `data`
 * (`ImportSummary`) и `meta.layer` того же ответа: сервер отдаёт их раздельно
 * (`sendSuccess` + onSend-хук `meta.layer`), единого серверного объекта с этим
 * именем нет — форма в `CLIENT_COMPOSED_RESULTS` сторожа
 * `guard-rest-response-contracts`. `layer: null` — сервер эхо не прислал.
 */
export interface ImportCommitResult {
  summary: ImportSummary;
  layer: LayerEcho | null;
}
