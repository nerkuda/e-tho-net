/**
 * Persistent fixed heights of the editor lists and the chronicle screen areas
 * (bug ee745368; always-fixed policy since bug 6b757336; bug 4cc6248c extended
 * the policy to every group with a `persistKey` rowSplitter).
 *
 * A manual splitter drag is remembered as the area's **fixed** height
 * (08-ui-spec.md §6.3, §17.1): on every content refresh the visible height
 * stays exactly this value regardless of the row count — fewer rows leave
 * empty space, more rows scroll. This is deliberate: an area whose height
 * tracked the row count used to collapse and jump back on every reload
 * (property edits, chronicle/attachments refresh) or on
 * switching between thoughts with a different amount of content — the
 * visible "jitter" reported in bug 6b757336. The values are global per
 * screen (not per entity/record), live in the store-free module map and are
 * persisted to L4 ui_state split by owning screen — editor keys under
 * `editor_list_heights`, `chronicle.*` keys under `chronicle_list_heights` —
 * with the same mechanism as `editor_collapsed_groups` (debounced
 * `etn.ui.setState`, per client × user × network, loaded by `openNetwork`).
 *
 * Two application channels (both still keyed by CSS var name `--clamp-*` /
 * function name `applyGroupClamp` for historical reasons — the values they
 * carry are exact heights now, not caps):
 *  - table/list wrappers (`.prop-wrap`, `.chrono-table`, `.attachments-list`)
 *    read the fixed height from a `--clamp-*` CSS custom property set on the
 *    editor scroll box — the property survives the editor re-renders (the
 *    scroll box is only cleared, never replaced), and the CSS fallback keeps
 *    the spec default (five rows) until the user drags;
 *  - groups with a `persistKey` rowSplitter (the «Свойства типа» group, the
 *    chronicle screen areas) read the fixed height inline via
 *    `applyGroupClamp` — the inline `height` is re-applied on every tab
 *    rebuild and is paired with `flex-grow: 0` so the area keeps its saved
 *    size instead of flex-filling the remaining space (bug 4cc6248c: was a
 *    `max-height` cap, so dragging was content-bound and the user could
 *    never grow the group past its current rows).
 *
 * The «Упоминания» tab uses the same L4 map with the **group keys**
 * (`links.backlinks`, `links.text-mentions`, `links.publications`) as
 * proportional weights (bug e47ed4f3, revision 0.17.3): `saveGroupWeights`
 * stores them without touching CSS variables or fixed heights — the tab
 * computes the heights itself via `editor/links-layout.ts`.
 */

import { UI_STATE_KEY } from '@etn/shared';

import { etn } from '../lib/etn.js';
import { store } from '../state.js';

/** Debounce for persisting the heights after a drag, ms. */
const PERSIST_DEBOUNCE_MS = 300;

/**
 * Keys whose target element reads the height from a CSS custom property. The
 * variable is set on the editor scroll box (see {@link setClampRoot}); the
 * stylesheet provides the default (five visible rows) via `var(..., fallback)`.
 * Since bug 4cc6248c the splitter drag range is content-unbounded for these
 * keys too: the variable is consumed as an exact `height`, so a value larger
 * than the current content just leaves empty space (more rows scroll inside)
 * — the visible size still never depends on the row count.
 */
export const CSS_VAR_KEYS: Record<string, string> = {
  props: '--clamp-props',
  chrono: '--clamp-chrono',
  attachments: '--clamp-attachments',
};

/** In-memory map of saved caps, px (persistKey → max height). */
let clamps: Record<string, number> = {};

/**
 * persistKeys of the chronicle screen (`chronicle.*`): their caps are stored
 * under the L4 `chronicle_list_heights` key; every other key belongs to the
 * editor (`editor_list_heights`). Clamps are only ever added, so a scope that
 * is empty has never stored anything and is skipped on save.
 */
const CHRONICLE_KEY_PREFIX = 'chronicle.';

/** Element that carries the `--clamp-*` variables (the editor scroll box). */
let clampRoot: HTMLElement | null = null;

/** Debounced-persist timer handle. */
let persistTimer: number | null = null;

/** Replaces the in-memory map (network open loads the L4 ui_state). */
export function initListClamps(parsed: Record<string, number>): void {
  clamps = parsed;
  applyClampVars();
}

/** The saved max height for a list, or null when the user never dragged it. */
export function getListClamp(key: string): number | null {
  return clamps[key] ?? null;
}

/**
 * Remembers a manually dragged height as the list's maximum: updates the map,
 * refreshes the CSS variable at once (so the very next re-render — e.g. after
 * switching to another thought — picks the new cap) and persists debounced.
 */
export function saveListClamp(key: string, px: number): void {
  clamps = { ...clamps, [key]: Math.round(px) };
  if (clampRoot !== null && CSS_VAR_KEYS[key] !== undefined) {
    clampRoot.style.setProperty(CSS_VAR_KEYS[key], `${Math.round(px)}px`);
  }
  schedulePersist();
}

/**
 * Сохраняет веса пропорциональной раскладки вкладки «Упоминания» (ошибка
 * e47ed4f3) под ключами групп: обновляет карту в памяти сразу (следующая
 * пересборка вкладки читает свежие веса), CSS-переменные и фиксированные
 * высоты не трогает — это отдельный канал раскладки (`links-layout.ts`).
 * Значения — положительные числа в px-шкале (допустимы дробные, хранятся с
 * точностью 0.01 px; на перезапуске `parseListHeights` округляет до целых).
 */
export function saveGroupWeights(weights: Record<string, number>): void {
  const patch: Record<string, number> = {};
  for (const [key, value] of Object.entries(weights)) {
    if (!Number.isFinite(value) || value <= 0) continue;
    patch[key] = Math.round(value * 100) / 100;
  }
  if (Object.keys(patch).length === 0) return;
  clamps = { ...clamps, ...patch };
  schedulePersist();
}

/**
 * Планирует отложенную запись карты высот в L4. Сеть и набор высот
 * захватываются в момент планирования (ошибка b48d4737, класс ceb98de2):
 * уход Ctrl+Tab в другую вкладку сети иначе записывает высоты в чужую сеть,
 * а в своей теряет.
 */
function schedulePersist(): void {
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const snapshot = { ...clamps };
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    persistClamps(networkId, snapshot);
  }, PERSIST_DEBOUNCE_MS);
}

/** Writes the captured caps to L4, split per owning screen (see above). */
function persistClamps(networkId: string, snapshot: Record<string, number>): void {
  const editor: Record<string, number> = {};
  const chronicle: Record<string, number> = {};
  for (const [key, px] of Object.entries(snapshot)) {
    if (key.startsWith(CHRONICLE_KEY_PREFIX)) chronicle[key] = px;
    else editor[key] = px;
  }
  if (Object.keys(editor).length > 0) {
    void etn.ui
      .setState(networkId, UI_STATE_KEY.EDITOR_LIST_HEIGHTS, JSON.stringify(editor))
      .catch(() => undefined);
  }
  if (Object.keys(chronicle).length > 0) {
    void etn.ui
      .setState(networkId, UI_STATE_KEY.CHRONICLE_LIST_HEIGHTS, JSON.stringify(chronicle))
      .catch(() => undefined);
  }
}

/**
 * Registers the element that carries the `--clamp-*` variables and applies the
 * saved caps to it. Runs at every editor mount (each network open re-mounts
 * the editor); stale variables of the previous network are cleared first.
 */
export function setClampRoot(root: HTMLElement | null): void {
  clampRoot = root;
  applyClampVars();
}

/** (Re)applies the saved caps as `--clamp-*` variables on the root. */
function applyClampVars(): void {
  if (clampRoot === null) return;
  for (const varName of Object.values(CSS_VAR_KEYS)) {
    clampRoot.style.removeProperty(varName);
  }
  for (const [key, varName] of Object.entries(CSS_VAR_KEYS)) {
    const px = clamps[key];
    if (px !== undefined) clampRoot.style.setProperty(varName, `${px}px`);
  }
}

/**
 * Applies a saved height to an area that lives for the whole mount
 * («Связи» tab groups, the «Свойства типа» group, the chronicle screen
 * areas — rebuilt with the tab / on every network open): inline `height`
 * plus `flex-grow: 0` and `flex-basis: auto`, so the area keeps the exact
 * size the user dragged (more rows scroll inside, fewer leave empty space)
 * instead of flex-filling the remaining space. No-op when the user has
 * never dragged this splitter — the area keeps the CSS-default flex layout.
 *
 * Always-fixed policy (bug 6b757336, bug 4cc6248c): the inline `height` is
 * re-applied on every tab rebuild, so the saved size survives entity
 * changes and restarts. The `max-height` cap is neutralised with `none` (bug
 * 78562781) — both the older inline «cap» channel and, more importantly, a
 * persistent **CSS** cap on the target (`.chron-table-wrap` defaults to
 * `max-height: 240px` on the chronicle screen, `.admin-table-wrap` to 380px):
 * an exact `height` larger than that cap used to be silently clipped, so a
 * drag upward snapped back the moment the preview `max-height` was cleared
 * (the «Хроника» table was stuck at 240 px). The area keeps its CSS default
 * until the user drags — `applyGroupClamp` is a no-op without a saved value,
 * so the fallback cap still shapes the first paint.
 */
export function applyGroupClamp(group: HTMLElement, key: string): void {
  const px = clamps[key];
  if (px === undefined) return;
  group.style.height = `${px}px`;
  group.style.flexGrow = '0';
  group.style.flexBasis = 'auto';
  // `none`, not `''`: an empty declaration only drops the inline cap and lets
  // a stylesheet `max-height` clip the saved height again (bug 78562781).
  group.style.maxHeight = 'none';
  // Кламп на теле группы (приёмка 0.8.1): сама группа-родитель тоже не
  // должна flex-fill вкладку, иначе под зафиксированным телом останется
  // пустота. `closest` безопасен для прочих вызовов (экран хроники) — там
  // родительской `.group` нет, и стиль не трогается.
  const owner = group.closest<HTMLElement>('.group');
  if (owner !== null && owner !== group) {
    owner.style.flexGrow = '0';
    owner.style.flexBasis = 'auto';
  }
}

/**
 * Раскладка пары групп вкладки со сплиттером (приёмка 0.8.1): сплиттер и
 * фиксированная высота действуют, ТОЛЬКО когда обе группы развёрнуты;
 * свёрнутая группа не держит место (кламп снимается, группа схлопывается до
 * заголовка), а единственная развёрнутая группа растягивается на всю вкладку
 * — независимо от сохранённой высоты. Значение при этом не теряется: как
 * только обе группы снова развёрнуты, кламп применяется заново.
 *
 * `active = false` снимает кламп с тела и возвращает группе CSS-растяжение;
 * для свёрнутой группы (тела нет) — no-op, кроме возврата инлайнов.
 */
export function applyTabGroupClamp(group: HTMLElement, key: string, active: boolean): void {
  const body = group.querySelector<HTMLElement>(':scope > .group-body');
  if (!active || body === null) {
    if (body !== null) {
      body.style.height = '';
      body.style.maxHeight = '';
      body.style.flexGrow = '';
      body.style.flexBasis = '';
    }
    group.style.flexGrow = '';
    group.style.flexBasis = '';
    return;
  }
  applyGroupClamp(body, key);
  const clamped = clamps[key] !== undefined;
  group.style.flexGrow = clamped ? '0' : '';
  group.style.flexBasis = clamped ? 'auto' : '';
}
