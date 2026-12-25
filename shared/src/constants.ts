/**
 * ETN shared constants and limits.
 *
 * Only primitive values and frozen key maps — no runtime logic. Values mirror
 * the defaults listed in docs/11-settings-and-state.md (§2.1 L1 defaults and
 * §2.4 cloud sizing) and the limits in docs/02-data-model.md,
 * docs/04-realtime.md, docs/06-auth.md.
 */

import { EtnError } from './errors.js';

// ---------------------------------------------------------------------------
// Cloud sizing (11-settings-and-state.md §2.4)
// ---------------------------------------------------------------------------

/** Minimum cloud width in pixels. */
export const CLOUD_WIDTH_MIN = 120;
/** Maximum cloud width in pixels. */
export const CLOUD_WIDTH_MAX = 400;
/** Default cloud width for a fresh client installation. */
export const CLOUD_WIDTH_DEFAULT = 200;

/** Minimum gap between clouds in pixels. */
export const CLOUD_GAP_MIN = 4;
/** Maximum gap between clouds in pixels. */
export const CLOUD_GAP_MAX = 40;
/** Default gap between clouds for a fresh client installation. */
export const CLOUD_GAP_DEFAULT = 12;

/** Minimum selection panel width in pixels (08-ui-spec.md §5). */
export const SELECTION_W_MIN = 140;
/** Maximum selection panel width in pixels (08-ui-spec.md §5). */
export const SELECTION_W_MAX = 480;
/** Default selection panel width for a fresh client installation. */
export const SELECTION_W_DEFAULT = 210;

/** Minimum usage-panel width in pixels (спека «Панель использования» f7623077). */
export const USAGE_W_MIN = 180;
/** Maximum usage-panel width in pixels. */
export const USAGE_W_MAX = 520;
/** Default usage-panel width for a fresh client installation. */
export const USAGE_W_DEFAULT = 260;

/** Minimum editor width (left/right dock) in pixels. */
export const EDITOR_W_MIN = 240;
/** Maximum editor width (left/right dock) in pixels. */
export const EDITOR_W_MAX = 720;
/** Default editor width for a fresh client installation. */
export const EDITOR_W_DEFAULT = 340;

/** Minimum editor height (top/bottom dock) in pixels. */
export const EDITOR_H_MIN = 120;
/** Maximum editor height (top/bottom dock) in pixels. */
export const EDITOR_H_MAX = 700;
/** Default editor height for a fresh client installation. */
export const EDITOR_H_DEFAULT = 300;

/** Minimum event-area width in the status bar (08-ui-spec §11). The area now
 *  starts with the connection indicator (dot + caption, 106 px) and also
 *  holds the thought counts and the last event text, so the lower bound is
 *  measured against that content: 320 px keeps the caption and the counts
 *  visible with a readable tail of the event text (was 150 px when the
 *  indicator lived outside). The value is stored in the L4 `window_layout.e`
 *  slot and is clamped at drag time against the upper bound (a fraction of
 *  the client window width) so the area never steals more than a third of
 *  the screen. */
export const EVENT_AREA_W_MIN = 320;
/** Upper bound for the event-area width as a fraction of the client window
 *  width (08-ui-spec §11: 30 %). Used by the drag-resize clamp so the value
 *  survives window resizes proportionally without re-reading the layout. */
export const EVENT_AREA_W_MAX_RATIO = 0.3;
/** Floor of the default event-area width (08-ui-spec §11: `max(360px, 18%)`).
 *  360 px is the measured comfortable width: indicator + counts + a full
 *  short event text without ellipsis. */
export const EVENT_AREA_W_DEFAULT_PX = 360;
/** Share of the client window width used as the lower bound of the default
 *  event-area width (08-ui-spec §11: 18 %). */
export const EVENT_AREA_W_DEFAULT_RATIO = 0.18;

/** Font-size multiplier applied to the focused cloud title. */
export const FOCUS_FONT_SCALE = 1.3;
/** Maximum number of lines rendered inside the focused cloud. */
export const FOCUS_TITLE_MAX_LINES = 4;

/** Default share of the top strip width given to the parents zone (08-ui-spec §2.1). */
export const CANVAS_TOP_SPLIT_DEFAULT = 0.5;
/** Default share of the canvas height given to the children zone (08-ui-spec §2.1). */
export const CANVAS_CHILDREN_SHARE_DEFAULT = 0.34;
/** Clip range for the zone layout shares stored in the L4 `canvas_layout` key. */
export const CANVAS_SHARE_MIN = 0.1;
export const CANVAS_SHARE_MAX = 0.9;

/** Minimum canvas zoom multiplier (clouds, focus cloud and link labels). */
export const CANVAS_ZOOM_MIN = 0.5;
/** Maximum canvas zoom multiplier. */
export const CANVAS_ZOOM_MAX = 2.0;
/** Canvas zoom keyboard step; zoom values are kept on a grid multiple of it. */
export const CANVAS_ZOOM_STEP = 0.05;
/** Default canvas zoom multiplier. */
export const CANVAS_ZOOM_DEFAULT = 1.0;

// ---------------------------------------------------------------------------
// Thought limits
// ---------------------------------------------------------------------------

/** Hard maximum length of `thought.title` in characters (02-data-model.md §3.1). */
export const THOUGHT_TITLE_MAX = 400;
/** Number of characters used for a truncated title preview. */
export const THOUGHT_TITLE_PREVIEW = 120;

/**
 * Maximum length of `users.display_name` in characters (03-server-api.md
 * §3.1.1). Mirrors the trim-and-cap on `PATCH /me` and is also used as the
 * `maxlength` on the Settings dialog input.
 */
export const DISPLAY_NAME_MAX_LENGTH = 200;

/** Maximum number of entries kept in client `focus_history` per network (11-settings-and-state.md §2.3). */
export const FOCUS_HISTORY_LIMIT = 50;

// ---------------------------------------------------------------------------
// API-key format (06-auth.md §2)
// ---------------------------------------------------------------------------

/** Prefix shared by every API-key, e.g. `etn_a1b2c3d4…`. */
export const API_KEY_PREFIX = 'etn_';
/** Length of the random hex part of an API-key (128 bits of entropy). */
export const API_KEY_RANDOM_LENGTH = 32;
/** Number of leading characters after the prefix stored for display (`etn_a1b2c3d4…`). */
export const API_KEY_PREFIX_LENGTH = 8;

// ---------------------------------------------------------------------------
// Idempotency (01-architecture.md §6, 02-data-model.md §2.7)
// ---------------------------------------------------------------------------

/** TTL of rows in `client_request_cache`, in minutes. */
export const IDEMPOTENCY_TTL_MINUTES = 10;

// ---------------------------------------------------------------------------
// WebSocket keep-alive (04-realtime.md §2.1)
// ---------------------------------------------------------------------------

/** Interval at which the server sends a WebSocket ping, in milliseconds. */
export const WS_PING_INTERVAL_MS = 30_000;
/** Grace period without a pong before the server closes the connection, in milliseconds. */
export const WS_PONG_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// Settings-key namespaces
// ---------------------------------------------------------------------------

/**
 * L3 server-side per-user preferences stored in `user_preferences`
 * (11-settings-and-state.md §2.1 L3). These influence server-side data
 * selection, hence live on the server and sync via `audience=user` events.
 */
export const PREF_KEY = {
  SHOW_INACTIVE: 'show_inactive',
  /**
   * Показывать содержимое корзины (задача 77923b49, 0.8.2): `true` —
   * помеченные на удаление мысли/связи видны на карте, локальном графе и в
   * структурах (как было после фикса 355319d4); `false` — скрыты. По умолчанию
   * (`true`) поведение не меняется: пометка видна с признаком корзины.
   */
  SHOW_TRASH: 'show_trash',
  /**
   * Canvas link-type filter (task «Фильтр типов связей на карте мыслей»,
   * 0.8.1): `{ type_ids: string[], include_structural: boolean } | null`.
   * `null`/absent — the client derives the live default from `show_on_map`
   * (see requirement «Дефолт и хранение фильтра типов связей на карте»).
   */
  CANVAS_LINK_FILTER: 'canvas_link_filter',
  /**
   * Вариант оформления фона карты мыслей (задача ad682693, 0.17.3): JSON
   * `{ variant, top, middle, bottom, angle }` — `none | image | color`, цвета
   * трёх секторов `#rrggbb` и целый угол наклона −90…+90. Пара «пользователь × сеть»;
   * отсутствие настройки — legacy-совместимость (картинка, если она есть).
   * Формат и валидация — `shared/src/canvas-background.ts`.
   */
  CANVAS_BACKGROUND: 'canvas_background',
} as const satisfies Record<string, string>;
export type PrefKey = (typeof PREF_KEY)[keyof typeof PREF_KEY];

/**
 * Набор имён тем интерфейса (L10; требование 7cc0cdad, задача 0e4a52cd) —
 * единственный источник значений: серверная валидация `ui_theme`
 * (`routes/me.ts`) и реестр тем клиента (`lib/theme.ts`). Имя совпадает с
 * файлом `lib/ui/themes/<тема>.css`.
 */
export const UI_THEME_NAMES = [
  'current',
  'blue-topaz',
  'catppuccin',
  'nordic',
  'retronotes',
  'wasp',
] as const;
export type UiThemeName = (typeof UI_THEME_NAMES)[number];

/**
 * Допустимые режимы интерфейса (требование 219d030c): ключ `ui_mode`.
 * Единственный источник для серверной валидации и типа клиента.
 */
export const UI_MODES = ['light', 'dark'] as const;
export type UiModeName = (typeof UI_MODES)[number];

/**
 * L3s server-level user settings stored in `user_settings` of `_system.db`
 * (11-settings-and-state.md §2.1 L3s, ADR 3a829d25). They sit outside any
 * network and are shared by all networks and all devices of the user on this
 * server; access is `/api/v1/users/me/settings`.
 *
 * L3s keys: `comment_hotkeys` — JSON map «command → combination» of the user's
 * comment hotkeys (not written by 0.17.1+ clients; the server keeps the legacy
 * rule); `app_language` (ADR
 * daab6ac4) — язык приложения; `keymap_overrides` (0.17.1, ADR c4ea4ea8) —
 * flat map «actionId → chord» of registry actions.
 */
export const USER_SETTING_KEY = {
  COMMENT_HOTKEYS: 'comment_hotkeys',
  /**
   * Переназначения сочетаний клавиш действий реестра (0.17.1; сущность 32d98a28,
   * ADR c4ea4ea8): плоская карта `{ actionId: сочетание }` без обёрток и полей
   * версии формата. L3s — действует на всех устройствах и во всех сетях
   * пользователя этого сервера. Сервер проверяет только структуру карты;
   * существование `actionId` и грамматика сочетания — на клиенте (ADR 0011f77a,
   * требование 1bcec79e). `comment_hotkeys` — legacy-ключ команд комментария.
   */
  KEYMAP_OVERRIDES: 'keymap_overrides',
  /**
   * «Язык приложения» пользователя (ADR daab6ac4, задача f99f0542): `null` —
   * «использовать язык сетей»; строка — конкретный тег BCP-47. Живёт на
   * уровне «пользователь × сервер» (L3s) и потому действует на всех клиентах
   * пользователя; локальный `client_meta.lang` — только кэш (ADR §5).
   */
  APP_LANGUAGE: 'app_language',
  /**
   * Тема интерфейса пользователя (требование 219d030c, задача 0e4a52cd):
   * имя файла темы из {@link UI_THEME_NAMES}. Живёт на уровне «пользователь ×
   * сервер» (L3s) и действует на всех клиентах пользователя;
   * `client_meta.ui_theme` — только кэш для офлайн-старта.
   */
  UI_THEME: 'ui_theme',
  /**
   * Режим интерфейса пользователя (требование 219d030c): `dark | light`.
   * L3s, как `ui_theme`; локальный кэш — `client_meta.ui_mode`.
   */
  UI_MODE: 'ui_mode',
} as const satisfies Record<string, string>;
export type UserSettingKey = (typeof USER_SETTING_KEY)[keyof typeof USER_SETTING_KEY];

/**
 * Вид файла пользователя серверного уровня (таблица `user_files` в
 * `_system.db`, сущность 62fd29b5, ADR a5888535). Набор расширяемый; сейчас
 * единственное значение — фоновая картинка карты (операция 31ef478a).
 */
export const USER_FILE_KIND = {
  MAP_WALLPAPER: 'map_wallpaper',
} as const satisfies Record<string, string>;
export type UserFileKind = (typeof USER_FILE_KIND)[keyof typeof USER_FILE_KIND];

/**
 * Предел размера файла пользователя — 5 МиБ (операция 31ef478a; сервер отвечает
 * 422 при превышении). Файлы не входят в автоматический бэкап БД (ADR a5888535).
 */
export const USER_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** Белый список mime фоновой картинки: форматы, которые поддерживают все целевые клиенты. */
export const USER_FILE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type UserFileMimeType = (typeof USER_FILE_MIME_TYPES)[number];

/**
 * L4 client-side UI-state keys stored in the local `ui_state` table
 * (11-settings-and-state.md §2.1 L4). Per (client × user × network), never
 * synced between clients.
 */
export const UI_STATE_KEY = {
  CURRENT_FOCUS_THOUGHT_ID: 'current_focus_thought_id',
  CURRENT_NETWORK_ID: 'current_network_id',
  FOCUS_HISTORY: 'focus_history',
  CLOUD_WIDTH: 'cloud_width',
  CLOUD_GAP: 'cloud_gap',
  SEARCH_STATE: 'search_state',
  /** Нажатость переключателя-лейки «Настройки поиска» в выпадающей панели
   *  строки поиска карты (задача a3247f84, 0.8.2): видна/скрыта зона настроек.
   *  Хранится локально на клиенте (L4 `ui_state`), как `search_state`. */
  SEARCH_SETTINGS_OPEN: 'search_settings_open',
  /** Состояние панели отбора вида «Структуры мыслей» (задача 2ebe4206):
   *  `{ hidden, width, height }` — скрытость плавающей кнопкой и размер,
   *  заданный перетаскиванием границы. Хранится локально (L4 `ui_state`). */
  STRUCTURES_FILTER_PANEL: 'structures_filter_panel',
  /** То же для панели отбора вида «Хроника» (задача 2ebe4206). */
  CHRONICLE_FILTER_PANEL: 'chronicle_filter_panel',
  /** То же для панели отбора вида «События» (задача 2ebe4206). */
  ACTIVITY_FILTER_PANEL: 'activity_filter_panel',
  /** То же для панели отбора «Таймлапса» (задача 9a50e758, волна 7):
   *  скрытость по умолчанию задаёт верхняя панель (`persistHidden: false`),
   *  здесь живёт ширина панели. Хранится локально (L4 `ui_state`). */
  TIMELAPSE_FILTER_PANEL: 'timelapse_filter_panel',
  EDITOR_POSITION: 'editor_position',
  EDITOR_COLLAPSED_GROUPS: 'editor_collapsed_groups',
  EDITOR_LIST_HEIGHTS: 'editor_list_heights',
  /** Active editor tab id («Основное» / «Свойства» / «Связи» / etc.), задача
   *  8ab775d9 — переживает переоткрытие редактора и смену мысли. */
  EDITOR_ACTIVE_TAB: 'editor_active_tab',
  /** Позиции каретки редактора (ТП 5, задача 9f500b76): JSON-объект
   *  `<контейнер>: <tab>` → ключ текущего элемента. Один блоб на сеть; ключ
   *  контейнера уже несёт суффикс вкладки (L4+tab, требование 2699cf7a). */
  EDITOR_CARET_POSITIONS: 'editor_caret_positions',
  WINDOW_LAYOUT: 'window_layout',
  CANVAS_LAYOUT: 'canvas_layout',
  CANVAS_ZOOM: 'canvas_zoom',
  LAST_USED_LINK_TYPE_ID: 'last_used_link_type_id',
  ACTIVE_VIEW: 'active_view',
  STRUCTURES_STATE: 'structures_state',
  CHRONICLE_STATE: 'chronicle_state',
  /** Per-tab persisted filter of the «События» view (задача f27809d0). */
  ACTIVITY_STATE: 'activity_state',
  CHRONICLE_LIST_HEIGHTS: 'chronicle_list_heights',
  /** Свёрнутые группы дат ленты «Дневника» (0.10.1, приёмка №2): JSON-массив
   *  локальных дат `YYYY-MM-DD`, заголовки которых свёрнуты. Хранится локально
   *  (L4 `ui_state`), как состояние вида. */
  DIARY_COLLAPSED_DAYS: 'diary_collapsed_days',
  /** Свёрнутые группы ЗАПИСЕЙ ленты «Дневника» (0.10.2, задача 41ed99ab):
   *  JSON-массив ключей вхождений «локальный день + id записи» («2026-09-29\u0000<id>»),
   *  тело комментария которых свёрнуто. Единица свёрнутости — вхождение, а не
   *  запись: та же запись в другом дне может остаться развёрнутой. Хранится
   *  локально (L4 `ui_state`), как состояние вида. */
  DIARY_COLLAPSED_RECORDS: 'diary_collapsed_records',
  /** Состояние панели «Задачи и напоминания» над лентой «Дневника» (0.16.1,
   *  задача 64f7976a): JSON `{ showDone }` — показывать ли выполненные задачи
   *  (переключатель в подменю «⋮» группы «Задачи периода»). Хранится локально
   *  (L4 `ui_state`), как остальные механики вида. */
  DIARY_TASKS_PANEL: 'diary_tasks_panel',
  /** Настройки строки поиска дневниковых записей (0.10.1, задача 46057359):
   *  JSON `{ includeInactive, includeTrashed }` — показывать ли в результатах
   *  записи, привязанные к неактуальным мыслям и к содержимому корзины.
   *  Хранится локально (L4 `ui_state`), как состояние вида. */
  RECORD_SEARCH: 'record_search',
  MD_ZOOM: 'md_zoom',
  /** Per-tab JSON map of `{ focusId: 'children' | viewId }` for the focus
   *  filter strip (task 02ba2ae7, spec 9984aa98). One row per focus;
   *  switching to a thought not in the map falls back to its default view
   *  (or «Потомки»). */
  FOCUS_FILTER_STRIP: 'focus_filter_strip',
  /** Пропорция вертикального сплиттера двух таблиц свойств в редакторе типа
   *  мысли (ошибка 58807d03): доля верхней («унаследованные свойства»)
   *  таблицы от свободной высоты вкладки «Свойства». Хранится локально
   *  (L4 `ui_state`), как размеры панелей; наличие/количество записей на
   *  размер не влияют. */
  TYPE_EDITOR_PROPERTY_SPLIT: 'type_editor_property_split',
  /** Персональные настройки вида экрана «Публикации» (0.11.1, требование
   *  1b39206e): JSON `{ viewMode, sort, activeFilter, shelfFilter, filtersOpen }`.
   *  Хранятся локально (L4 `ui_state`) на уровне «пользователь × сеть», со
   *  слоями не ветвятся; полки и их порядок — общесетевые сущности, здесь не
   *  дублируются. */
  PUBLICATIONS_STATE: 'publications_state',
} as const satisfies Record<string, string>;
export type UiStateKey = (typeof UI_STATE_KEY)[keyof typeof UI_STATE_KEY];

/**
 * L5 client-installation keys stored in the local `client_meta` table
 * (11-settings-and-state.md §2.1 L5). Per installation, never synced.
 */
export const CLIENT_META_KEY = {
  CLIENT_ID: 'client_id',
  LAST_SEQ: 'last_seq',
  /**
   * Legacy-ключ РЕЖИМА интерфейса (`light`/`dark`), не имени темы: до
   * задачи 0e4a52cd клиент хранил здесь бинарный выбор. Значение мигрирует в
   * серверный `ui_mode` (маркер {@link CLIENT_META_KEY.UI_THEME_MIGRATED});
   * остаётся только fallback — фон окна до появления `ui_window_bg`.
   */
  THEME: 'theme',
  /**
   * Кэш последнего известного эффективного языка интерфейса (ADR daab6ac4 §5,
   * задача faba9ff4): конкретный тег BCP-47 для офлайн-старта. Источником языка
   * при доступном сервере не является — серверное значение побеждает.
   */
  LANG: 'lang',
  /**
   * Флаг разовой миграции «язык из кэша → профиль пользователя» (ADR daab6ac4
   * §5, задача faba9ff4): `'true'` — миграция уже выполнена/проверена. После
   * него `client_meta.lang` — только кэш, а `null` в профиле означает осознанное
   * наследование и не перезаписывается.
   */
  LANG_MIGRATED: 'lang_migrated',
  /**
   * Кэш выбора темы интерфейса (`ui_theme`/`ui_mode`, требование 219d030c,
   * задача 0e4a52cd): значения последнего эффективного выбора для офлайн-старта.
   * При доступном сервере серверные значения побеждают и перезаписывают кэш.
   */
  UI_THEME: 'ui_theme',
  /** Кэш режима интерфейса (`dark | light`) — см. {@link CLIENT_META_KEY.UI_THEME}. */
  UI_MODE: 'ui_mode',
  /**
   * Идентификатор пользователя сервера, которому принадлежит кэш `ui_theme`/
   * `ui_mode` (требование 219d030c, ревизия итерации 2). При входе другого
   * пользователя кэш игнорируется до ответа сервера, затем перезаписывается.
   */
  UI_THEME_OWNER: 'ui_theme_owner',
  /**
   * Маркер разовой миграции «старый `client_meta.theme` → `ui_mode` на сервере»
   * (требование 219d030c): `'true'` — перенос выполнен/не требуется.
   */
  UI_THEME_MIGRATED: 'theme_migrated',
  /**
   * Отложенная синхронизация выбора темы/режима: `'true'` — локальный выбор
   * ещё не дошёл до сервера (офлайн, старый сервер, 422). Повторная попытка —
   * при следующем входе.
   */
  UI_THEME_PENDING: 'ui_theme_pending',
  /**
   * Цвет фона окна, вычисленный из `--bg` применённой темы (ревизия 2026-11-12
   * задачи 0e4a52cd): main ставит его окну `backgroundColor` до первого кадра,
   * чтобы тёмная тема не мигала светлым. Хранится установочно (L5).
   */
  UI_WINDOW_BG: 'ui_window_bg',
  ZOOM: 'zoom',
  ACTIVE_PROFILE_ID: 'active_profile_id',
  WINDOW_BOUNDS: 'window_bounds',
  /** File journal flag of the Electron client (task f051bf95): 'true'/'false'. */
  LOG_ENABLED: 'log_enabled',
  /**
   * Число незаписанных черновиков прошлых запусков, удалённых при старте
   * (ошибка fb9d6058, решение пользователя 2026-10-29). Main чистит их до
   * создания окна и оставляет счётчик здесь; renderer показывает ОДНО
   * стартовое сообщение и очищает ключ. Пусто/отсутствует — сообщать нечего.
   */
  DRAFTS_PURGED_COUNT: 'drafts_purged_count',
} as const satisfies Record<string, string>;
export type ClientMetaKey = (typeof CLIENT_META_KEY)[keyof typeof CLIENT_META_KEY];

/**
 * L1 system-wide settings stored in `_system.db.settings`
 * (11-settings-and-state.md §2.1 L1). Admin-only, affect the whole server.
 */
export const SETTING_KEY = {
  MCP_MAX_NODES_PER_SUBGRAPH: 'mcp.max_nodes_per_subgraph',
  MCP_MAX_WRITES_PER_MINUTE: 'mcp.max_writes_per_minute',
  REALTIME_EVENT_LOG_TTL_HOURS: 'realtime.event_log_ttl_hours',
  REALTIME_EVENT_LOG_MAX_ROWS: 'realtime.event_log_max_rows',
  AUTH_BAD_ATTEMPTS_PER_MINUTE: 'auth.bad_attempts_per_minute',
  /**
   * Язык сервера по умолчанию (ADR daab6ac4 §1–2, задача f99f0542):
   * конкретный тег BCP-47, значение по умолчанию — `en`. Меняет администратор;
   * задаёт нижнюю ступень наследования языка интерфейса. На язык серверных
   * текстов (REST/WS/CLI/MCP) не влияет — они всегда английские.
   */
  SERVER_LANGUAGE: 'server.language',
} as const satisfies Record<string, string>;
export type SettingKey = (typeof SETTING_KEY)[keyof typeof SETTING_KEY];

/**
 * Язык сервера по умолчанию, когда настройка `server.language` не задана
 * (ADR daab6ac4 §1, решение 2026-10-24: английский).
 */
export const DEFAULT_SERVER_LANGUAGE = 'en';

// ---------------------------------------------------------------------------
// Subsystem defaults (mirror L1 defaults from 11-settings-and-state.md §2.1)
// ---------------------------------------------------------------------------

/** Defaults for MCP limits (05-mcp-server.md §6.2). */
export const MCP_DEFAULTS = {
  MAX_NODES_PER_SUBGRAPH: 500,
  MAX_WRITES_PER_MINUTE: 60,
} as const satisfies Record<string, number>;

/**
 * Hard ceiling on the number of thoughts a single `etn.thoughts.write` batch
 * may contain (task 053751b5, 0.7.2). The check runs BEFORE the transaction;
 * overshoot → `VALIDATION_ERROR` with `details.limit` and `details.actual`.
 * Cap is small on purpose: a batch is one write-budget slot, one activity_log
 * row, one real-time batch — call it once per coherent piece of knowledge.
 */
export const MCP_MAX_THOUGHTS_PER_WRITE = 50;

/**
 * Hard cap (in characters) on the serialised property-values block the server
 * includes in MCP selection responses (`etn.thoughts.get`, `subgraph`, network
 * structure sections…). Requirement 045d5e8c (task 940a499d): a card whose
 * resolved properties exceed the ceiling must be truncated by the server —
 * agents cannot be trusted to cap their own context, and a runaway property
 * blob can otherwise dominate an entire subgraph response.
 */
export const MCP_INCLUDE_PROPERTIES_MAX_CHARS = 32_768;

/** Порция `body_md` комментария в MCP-превью (tasks N2/N5,
 * docs/05-mcp-server.md §3/§4.1) — символы, возвращаемые вместе с
 * метаданными `chars_returned`/`chars_total`/`truncated`. */
export const COMMENT_PREVIEW_CHARS = 2000;

/** Сколько последних хронологических записей возвращает MCP-превью
 *  комментариев (task N5, `etn.thoughts.subgraph` с `include_comments`). */
export const CHRONO_PREVIEW_MAX_ENTRIES = 10;

/** Превью постоянного комментария узла `etn.thoughts.subgraph` — до 600 символов
 *  (хронология остаётся {@link COMMENT_PREVIEW_CHARS}). Ужимает превью сильнее
 *  точечных выборок (`etn.thoughts.get`/`search`/`resolve`, 2000), потому что
 *  узлов в ответе много; полный текст агент читает через `etn.comments.get`
 *  (блок «Актуализация 0.8.3» требования «Бюджет ответа subgraph: max_chars»,
 *  задача 2ea88bba). */
export const SUBGRAPH_PERMANENT_PREVIEW_CHARS = 600;

/**
 * Floor length (in characters) for comment bodies inside `etn.thoughts.subgraph`
 * responses when the server is squeezing the JSON under a `max_chars` budget
 * (task O13). The first shrink step trims every permanent / chronological
 * preview body down to this length before any node drops are considered, so
 * the agent still sees enough context to decide whether to drill in with
 * `etn.comments.get`.
 */
export const SUBGRAPH_BUDGET_PREVIEW_CHARS = 500;

/** Maximum number of distinct owners a chronological comment may be attached
 *  to (L20, 03-server-api.md §10). */
export const COMMENT_TARGETS_MAX = 100;

/** Defaults for the real-time event-log retention window (04-realtime.md §6). */
export const REALTIME_DEFAULTS = {
  EVENT_LOG_TTL_HOURS: 24,
  EVENT_LOG_MAX_ROWS: 10_000,
} as const satisfies Record<string, number>;

/** Defaults for authentication brute-force protection (06-auth.md §9). */
export const AUTH_DEFAULTS = {
  BAD_ATTEMPTS_PER_MINUTE: 10,
  /** Ban duration applied once the per-minute threshold is exceeded. */
  BAN_MINUTES: 5,
} as const satisfies Record<string, number>;

/**
 * Maximum decoded size of an uploaded attachment file, 10 MiB (02-data-model.md
 * «Лимиты вложений»). Shared by the two hashing paths: the domain hashes and
 * deduplicates only files up to this cap, and the `attachments.content_hash`
 * migration backfill (`etn_file_sha256`) reads the same cap — a file above it
 * is not read at all, so the two paths cannot drift (bug e536f35c).
 */
export const ATTACHMENT_FILE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Constants of the attachment file-exchange action tokens (task 0ba37e4d,
 * entity fccf782d, ADR f11571a2): a short-lived bearer pass that opens exactly
 * one REST file exchange with a one-line shell command. The value is
 * `etn_at_` + 32 random bytes (base64url); only its SHA-256 reaches the
 * database (requirement 0ed20f4e).
 */
export const ATTACHMENT_TOKEN_DEFAULTS = {
  /** Recognisable prefix of the token value (never matches an API key). */
  PREFIX: 'etn_at_',
  /** Value lifetime: 10 minutes for both actions. */
  TTL_MINUTES: 10,
  /** Uses granted to a download token. */
  DOWNLOAD_USES: 3,
  /** Uses granted to an upload token (one file per command). */
  UPLOAD_USES: 1,
  /** Active (unexpired, with uses left) tokens allowed per API key. */
  ACTIVE_LIMIT: 50,
  /** Retention after `expires_at`: 24 hours, then the background sweep. */
  RETENTION_HOURS: 24,
} as const;

/** Defaults for graph traversal safety (11-settings-and-state.md §5.3). */
export const TRAVERSAL_DEFAULTS = {
  MAX_DEPTH: 20,
  QUERY_TIMEOUT_MS: 5_000,
} as const satisfies Record<string, number>;

/**
 * Budget of the «в иерархии» subtree walk (требование aa7a2aea, ADR 588be3f3):
 * the walk stops with an explicit error (no silent truncation, ADR 58b501d8)
 * once it has collected this many nodes. Depth is bounded by
 * {@link TRAVERSAL_DEFAULTS.MAX_DEPTH}, time — by
 * {@link TRAVERSAL_DEFAULTS.QUERY_TIMEOUT_MS}.
 */
export const HIERARCHY_SUBTREE_MAX_NODES = 2_000;

/** Maximum number of ids accepted by `POST /thoughts/resolve` (03-server-api.md §6.9). */
export const THOUGHT_RESOLVE_MAX_IDS = 100;

/**
 * Бюджет блоков «Открытые дела» и «Напоминания» в `meta` карточек мысли
 * (0.16.1, задача f34066e1, операция 22f1ea95). Карточка — не список: агент
 * видит ближайшие записи и признак `truncated`, а полный перебор делает
 * `etn.ops { action: "tasks.list" }` / `reminders.list`. Числа держат бюджет
 * ответа карточки (сторож `guard-mcp-list-projection`), поэтому растут только
 * вместе с замером.
 */
export const THOUGHT_META_TASKS_LIMIT = 10;

/** См. {@link THOUGHT_META_TASKS_LIMIT}: сколько напоминаний несёт `meta.reminders`. */
export const THOUGHT_META_REMINDERS_LIMIT = 10;

// ---------------------------------------------------------------------------
// Слои изменений (фаза S, docs/13-layers.md)
// ---------------------------------------------------------------------------

/**
 * Fixed id of the base layer row (`layers.is_base = 1`, `depth = 0`) that every
 * network database owns exactly one of (docs/13-layers.md §2.1). The id is the
 * same constant across all networks — layer ids only need to be unique inside
 * one `data.db`, and a fixed value lets the S2 schema declare
 * `layer_id TEXT NOT NULL DEFAULT <BASE_LAYER_ID>` on every branchable table,
 * so pre-layer code keeps writing into the base unchanged (writes gain an
 * explicit layer only in S3). Seeded by migration 025; same pattern as the
 * fixed root type ids of migration 021.
 */
export const BASE_LAYER_ID = '00000000-0000-4000-8000-0000000000ba5e' as const;

// ---------------------------------------------------------------------------
// «Структуры мыслей» view (L15)
// ---------------------------------------------------------------------------

/** Page size of the structures result list and the «Показать ещё» step (08-ui-spec.md §15.4). */
export const STRUCTURES_PAGE_SIZE = 100;

/** Hard maximum of `limit` in `POST /thoughts/query` (03-server-api.md §6.10). */
export const STRUCTURES_QUERY_MAX_LIMIT = 100;

/** Max neighbors returned per hierarchy expansion node (03-server-api.md §6.11). */
export const STRUCTURES_NODE_NEIGHBORS_LIMIT = 100;

/** Max ids accepted in hierarchy `exclude_ids` (03-server-api.md §6.11). */
export const HIERARCHY_EXCLUDE_MAX_IDS = 1000;

/** Max depth of the `parent_ids` subtree scoping walk (03-server-api.md §6.10). */
export const STRUCTURES_PARENT_SCOPE_MAX_DEPTH = 20;

/** Max ids accepted by `POST /thoughts/edges` (03-server-api.md §6.12). */
export const STRUCTURES_EDGES_MAX_IDS = 2000;

/**
 * Hard maximum of `limit` when `POST /thoughts/query` is called with
 * `ids_only: true` (03-server-api.md §6.10) — bulk commands over the whole
 * filter result collect ids in fewer, larger pages than the paged tree.
 */
export const STRUCTURES_QUERY_IDS_MAX_LIMIT = 2000;

/** Maximum length of a saved filter name (03-server-api.md §18). */
export const SAVED_FILTER_NAME_MAX = 200;

// ---------------------------------------------------------------------------
// Pinned thoughts (L18)
// ---------------------------------------------------------------------------

/** Maximum number of pinned thoughts per user per network (03-server-api.md §19). */
export const PINNED_THOUGHTS_LIMIT = 20;

// ---------------------------------------------------------------------------
// «Хроника» view (L20)
// ---------------------------------------------------------------------------

/** Page size of the chronicle table (08-ui-spec.md §17). */
export const CHRONICLE_PAGE_SIZE = 50;

/** Hard maximum of `limit` in `POST /chronicle/query` (03-server-api.md §20). */
export const CHRONICLE_QUERY_MAX_LIMIT = 100;

/** Plain-text snippet length of a chronicle table row (03-server-api.md §20). */
export const CHRONICLE_SNIPPET_CHARS = 160;

/** Maximum number of thought ids accepted by the chronicle filter's «мысли» field. */
export const CHRONICLE_THOUGHT_IDS_MAX = 100;

// ---------------------------------------------------------------------------
// Network type roles (task ba024a45 / 0.7.2, ADR 46d17a91, ADR 717f04df)
// ---------------------------------------------------------------------------

/**
 * Contract names of the `type_roles` dictionary (network-level setting, задача
 * ba024a45 / 0.7.2, ADR 46d17a91). Each entry maps a role to the id of a
 * thought type in the network's `data.db`, designating it for a specific
 * structural purpose.
 *
 *  * `table_of_contents` — the type whose active thoughts form the network's
 *    table of contents (`etn.networks.structure` returns their rows). Replaces
 *    the legacy `node_section_type_id` column (see migration
 *    `013_networks_type_roles.sql`).
 *  * `instructions` — the type whose active thoughts are exposed as
 *    step-by-step instructions for AI agents via the read tool
 *    `etn.instructions`. ADR 717f04df: «instructions are data, not prompts».
 *
 * New roles must be appended here AND in the description of the
 * `etn.networks.write` tool. Unknown keys at write time are rejected with
 * `VALIDATION_ERROR`.
 */
export const KNOWN_TYPE_ROLES = ['table_of_contents', 'instructions'] as const;

/** Single role name from {@link KNOWN_TYPE_ROLES}. */
export type KnownTypeRole = (typeof KNOWN_TYPE_ROLES)[number];

/**
 * Per-network type-role dictionary: `{ [role]: type_id | null }`. The value
 * `null` clears the role (the network stops advertising the corresponding
 * capability). An absent key keeps the existing value at write time
 * (partial-update semantics). Unknown keys raise `VALIDATION_ERROR`.
 */
export type TypeRoles = Partial<Record<KnownTypeRole, string | null>>;

/**
 * Validate a `type_roles` payload coming from the wire (REST `PATCH
 * /networks/{id}` or MCP `etn.networks.write`). Unknown role keys are
 * rejected — the dictionary is closed against typos and forgotten
 * experiments. The values are sanity-checked for shape (`string | null`),
 * but the existence of the referenced thought type in the per-network
 * `data.db` is verified by the network service (`validateTypeRolesByDb`)
 * before persistence.
 *
 * @throws {EtnError} `VALIDATION_ERROR` when the payload is not an object
 *   or carries an unknown role key.
 */
export function validateTypeRoles(input: unknown): TypeRoles {
  if (input === null || input === undefined) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'type_roles must be an object { [role]: type_id | null }.',
      { field: 'type_roles' },
    );
  }
  const out: TypeRoles = {};
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!(KNOWN_TYPE_ROLES as readonly string[]).includes(key)) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `Unknown type_roles role "${key}" (allowed: ${KNOWN_TYPE_ROLES.join(', ')}).`,
        { field: `type_roles.${key}`, allowed: KNOWN_TYPE_ROLES },
      );
    }
    if (raw !== null && typeof raw !== 'string') {
      throw new EtnError('VALIDATION_ERROR', `type_roles["${key}"] must be a string or null.`, {
        field: `type_roles.${key}`,
      });
    }
    (out as Record<string, string | null>)[key] = raw as string | null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Export/import format .etnx (phase P, task P1)
// ---------------------------------------------------------------------------

/**
 * Current version of the .etnx export/import format. Written into
 * `manifest.json` (`format: 'etnx', version: '<ETNX_VERSION>'`) on export and
 * read back on import.
 *
 * Bumps:
 *   * `1.1` (0.6.5): added `properties` (the registry) at the top level. Each
 *     `type_properties` entry now references it by `property_id`; older 1.0
 *     manifests carry the nature inline and are rejected on import with a
 *     clear error (`etnx-format.ts` §`oldVersionRejection`).
 *   * `1.2` (0.11.1, задача 950e0a59): added the «Публикации» sections
 *     `publications` / `publication_order` / `publication_exclusions` /
 *     `shelves` / `shelf_items` and cover attachment rows
 *     (`owner_type='publication'`). The sections are OPTIONAL on read — a 1.1
 *     archive without them imports as an empty set (backward compatibility).
 *
 * When the schema changes, the next version MUST bump this constant and the
 * importer SHOULD branch on the value (e.g. upgrade `v.1.x` payloads before
 * applying).
 */
export const ETNX_VERSION = '1.2' as const;

/**
 * Hard upper bound (in bytes) on the in-memory .etnx zip produced by the
 * synchronous export path (phase P, task P2). Exceeding the limit surfaces
 * as `LIMIT_EXCEEDED` and a 422 — the export must be split (smaller root set
 * or no attachments) before it can succeed. 50 MiB matches the per-job memory
 * budget. On import the decoded archive is checked against this limit too
 * (the second line of defence, 422); the transport-level limit of the import
 * routes is {@link ETNX_JSON_BODY_MAX_BYTES}.
 */
export const ETNX_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Transport-level body limit of the two `.etnx` import routes
 * (`POST …/import/preview` and `…/import/commit`). The archive travels as
 * base64 inside the JSON envelope `{ "archive_b64": "…" }`: 50 MiB of binary
 * become `4/3 × 50` ≈ 66.7 MiB of base64 plus the envelope, so 68 MiB leaves
 * headroom. The global Fastify `bodyLimit` (1 MiB) is deliberately unchanged;
 * a body over this limit is rejected with 413 `VALIDATION_ERROR`, while the
 * decoded archive is still validated against {@link ETNX_MAX_BYTES} (422).
 */
export const ETNX_JSON_BODY_MAX_BYTES = 68 * 1024 * 1024;

/**
 * Maximum descendant depth accepted by `ExportEtnxOptions.subtree_depth`.
 * Выровнен с MCP-контрактом `export.subgraph.etnx_options.subtree_depth`
 * (задача 99c16033, 0.12.2): REST и клиент принимают те же 1..20.
 */
export const ETNX_SUBTREE_DEPTH_MAX = 20;
