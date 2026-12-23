/**
 * Settings dialogs for thought/link visual style (08-ui-spec.md §6.9; type
 * editors reuse them, L6).
 *
 * - Thought: text/background colours + four font-style toggles.
 * - Link: line colour, dash style, width.
 *
 * Both exist in a "type" mode (opts.mode = 'type'): the title says so and the
 * «Сброс» button resets to the plain defaults instead of nulling the entity's
 * manual overrides (a type's font flags are NOT NULL; a link type has no
 * per-link override semantics).
 *
 * Both expose a «Сброс» button that nulls every manual override so the entity is
 * shown with its type's defaults again (02-data-model.md §3.1.1, §3.6). Each
 * control commits its change immediately through the caller-provided `onApply`.
 */

import { LINK_STYLES, type LinkStyle, type LockEntityType } from '@etn/shared';
import { t } from '../lib/i18n.js';

import { showDialog } from '../lib/dialog.js';
import { div, el } from '../lib/dom.js';
import { blockedByLockMessage, subscribeForeignLockState } from '../lib/lock-guard.js';
import { blockEditingSurface, unblockEditingSurface } from '../lib/lock-surface.js';
import { colorField } from '../lib/ui/color-field.js';
import { fieldInput } from '../lib/ui/field.js';
import { TOGGLE_GROUP_CLASS, toggleButton } from '../lib/ui/toggle.js';

/** Resolved thought style (own value, else the type's default). */
export interface ResolvedThoughtStyle {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

/**
 * Style patch shared by the thought header (`ThoughtUpdateInput`) and the
 * thought-type editor (`ThoughtTypeUpdateInput`) — the common field subset.
 */
export interface ThoughtStylePatch {
  icon?: string | null;
  /** Цвет символа иконки (0.12.1, задача 4105bd6a). */
  icon_color?: string | null;
  fg_color?: string | null;
  bg_color?: string | null;
  font_bold?: boolean | null;
  font_italic?: boolean | null;
  font_underline?: boolean | null;
  font_strike?: boolean | null;
}

/** Line-style patch shared by the link header and the link-property style dialog. */
export interface LinkStylePatch {
  color?: string | null;
  style?: LinkStyle | null;
  width?: number | null;
}

/** Wraps a control with a small caption. */
function colorCaption(caption: string, input: HTMLElement): HTMLElement {
  const wrap = div('style-color-field');
  wrap.append(el('span', 'style-color-caption', caption), input);
  return wrap;
}

/** Дескриптор открытого диалога оформления: позволяет перевести его в чтение. */
export interface StyleDialogLock {
  /** Тип объекта, чей захват определяет режим формы (`thought`, `thought_type`, …). */
  entityType: LockEntityType;
  entityId: string;
}

/** Opens the thought settings dialog (colours + font style + reset). */
export function showThoughtStyleDialog(opts: {
  resolved: ResolvedThoughtStyle;
  onApply: (patch: ThoughtStylePatch) => Promise<boolean>;
  /** `'type'` — editing a thought type: title + plain-default reset (L6). */
  mode?: 'thought' | 'type';
  /**
   * Fires once when the dialog closes by any path (Save / Reset / Cancel /
   * × / Esc). Used by the lock-guard helper (task 4f141756) to release the
   * auto-acquired object lock.
   */
  onClose?: () => void;
  /**
   * Объект, чей чужой захват делает форму только для чтения. Диалог сам
   * следит за кэшем захватов: снятие блокировки возвращает редактирование без
   * переоткрытия (ошибка 2301d73d).
   */
  lock?: StyleDialogLock;
}): void {
  const { resolved, onApply, mode = 'thought', onClose, lock } = opts;
  const body = div('form-stack');

  const fgInput = colorField({
    value: resolved.fg ?? '#20242d',
    onChange: (hex) => void onApply({ fg_color: hex }),
  });

  const bgInput = colorField({
    value: resolved.bg ?? '#ffffff',
    onChange: (hex) => void onApply({ bg_color: hex }),
  });

  const colorsRow = div('style-colors');
  colorsRow.append(colorCaption(t('styleDialog.text'), fgInput.picker), colorCaption(t('styleDialog.fon'), bgInput.picker));
  body.append(colorsRow);

  const toggles = div(TOGGLE_GROUP_CLASS);
  const fontToggle = (
    glyph: string,
    title: string,
    on: boolean,
    apply: (value: boolean) => Promise<boolean>,
  ): void => {
    // Тумблер-глиф lib/ui: состояние aria-pressed, клавиатура Space/Enter.
    // Нажатие оптимистично; при неудаче сохранения состояние откатывается,
    // чтобы кнопка не показывала несохранённое.
    const toggle = toggleButton({
      label: glyph,
      title,
      pressed: on,
      variant: 'glyph',
      onChange: (next) => {
        void apply(next).then((ok) => {
          if (!ok) toggle.setPressed(!next);
        });
      },
    });
    toggles.append(toggle.root);
  };
  fontToggle(t('styleDialog.zh'), t('styleDialog.zhirnyy'), resolved.bold, (v) => onApply({ font_bold: v }));
  fontToggle(t('styleDialog.n'), t('styleDialog.kursiv'), resolved.italic, (v) => onApply({ font_italic: v }));
  fontToggle(t('styleDialog.p'), t('styleDialog.podcherknutyy'), resolved.underline, (v) => onApply({ font_underline: v }));
  fontToggle(t('styleDialog.z'), t('styleDialog.strikethrough'), resolved.strike, (v) => onApply({ font_strike: v }));
  body.append(toggles);

  let resetBtn: HTMLButtonElement | null = null;
  /** Отписка от кэша захватов; назначается после сборки диалога (нужен resetBtn). */
  let unbindLock: () => void = () => undefined;
  showDialog({
    title: mode === 'type' ? t('styleDialog.settingsTypeThought') : t('editor.settingsThought'),
    size: 'm',
    body,
    buttons: [
      {
        label: t('actions.reset'),
        danger: true,
        keepOpen: true,
        ref: (btn) => {
          resetBtn = btn;
        },
        onClick: (close) => {
          // Both modes reset to «inherit» since L21: a thought inherits its
          // type chain, a type inherits its parent (the root falls back to
          // the application defaults).
          void onApply({
            icon: null,
            icon_color: null,
            fg_color: null,
            bg_color: null,
            font_bold: null,
            font_italic: null,
            font_underline: null,
            font_strike: null,
          }).then((ok) => {
            if (ok) close();
          });
        },
      },
      { label: t('actions.close'), primary: true },
    ],
    onClose: () => {
      unbindLock();
      onClose?.();
    },
  });
  if (lock !== undefined) {
    const { entityType, entityId } = lock;
    // Диалог следует за кэшем захватов: чужой захват — чтение, его снятие —
    // обратно в редактирование, без закрытия/переоткрытия (ошибка 2301d73d).
    unbindLock = subscribeForeignLockState(entityType, entityId, (holder) => {
      if (holder === null) {
        unblockEditingSurface(body);
      } else {
        blockEditingSurface({
          root: body,
          message: blockedByLockMessage(entityType, holder),
          commitButtons: [resetBtn],
        });
      }
    });
  }
}

/** Opens the link settings dialog (line colour/style/width + reset). */
export function showLinkStyleDialog(opts: {
  resolved: { color: string | null; style: LinkStyle; width: number };
  onApply: (patch: LinkStylePatch) => Promise<void>;
  /** `'type'` — editing a link type: title + plain-default reset (L6). */
  mode?: 'link' | 'type';
  /** Fires on any close (see `showThoughtStyleDialog` for details). */
  onClose?: () => void;
  /** Объект, чей чужой захват делает форму только для чтения (см. выше). */
  lock?: StyleDialogLock;
}): void {
  const { resolved, onApply, mode = 'link', onClose, lock } = opts;
  const body = div('form-stack');

  const colorInput = colorField({
    value: resolved.color ?? '#5a6478',
    onChange: (hex) => void onApply({ color: hex }),
  });
  body.append(colorCaption(t('styleDialog.cvetLinii'), colorInput.picker));

  const styleSelect = el('select', 'select-input');
  for (const s of LINK_STYLES) {
    const option = el('option', undefined, s === 'solid' ? t('styleDialog.sploshnaya') : s === 'dashed' ? t('styleDialog.shtrihi') : t('styleDialog.tochki'));
    option.value = s;
    styleSelect.append(option);
  }
  styleSelect.value = resolved.style;
  styleSelect.addEventListener('change', () => {
    void onApply({ style: styleSelect.value as LinkStyle });
  });
  body.append(colorCaption(t('styleDialog.stil'), styleSelect));

  const widthInput = fieldInput();
  widthInput.type = 'number';
  widthInput.min = '1';
  widthInput.max = '12';
  widthInput.value = String(resolved.width);
  widthInput.addEventListener('change', () => {
    const n = Number(widthInput.value);
    if (Number.isInteger(n) && n >= 1 && n <= 12) {
      void onApply({ width: n });
    } else {
      widthInput.value = String(resolved.width);
    }
  });
  body.append(colorCaption(t('styleDialog.tolschina'), widthInput));

  let resetBtn: HTMLButtonElement | null = null;
  /** Отписка от кэша захватов; назначается после сборки диалога (нужен resetBtn). */
  let unbindLock: () => void = () => undefined;
  showDialog({
    title: mode === 'type' ? t('styleDialog.settingsTypeLink') : t('styleDialog.settingsLink'),
    size: 'm',
    body,
    buttons: [
      {
        label: t('actions.reset'),
        danger: true,
        keepOpen: true,
        ref: (btn) => {
          resetBtn = btn;
        },
        onClick: (close) => {
          // Since L21 both modes reset to «inherit»: a link inherits its type
          // chain, a type inherits its parent (the root falls back to the
          // application defaults solid/1).
          void onApply({ color: null, style: null, width: null }).then(() => close());
        },
      },
      { label: t('actions.close'), primary: true },
    ],
    onClose: () => {
      unbindLock();
      onClose?.();
    },
  });
  if (lock !== undefined) {
    const { entityType, entityId } = lock;
    // Снятие чужого захвата возвращает редактирование без переоткрытия
    // (ошибка 2301d73d) — тем же механизмом, что у диалога мысли.
    unbindLock = subscribeForeignLockState(entityType, entityId, (holder) => {
      if (holder === null) {
        unblockEditingSurface(body);
      } else {
        blockEditingSurface({
          root: body,
          message: blockedByLockMessage(entityType, holder),
          commitButtons: [resetBtn],
        });
      }
    });
  }
}
