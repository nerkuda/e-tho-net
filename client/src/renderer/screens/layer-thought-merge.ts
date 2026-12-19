/**
 * Разрешение изменений мыслей слоя из GUI (задача f5c363a3, «Слияние отдельных
 * мыслей в основу из GUI с разрешением конфликтов»).
 *
 * Единая точка входа для обеих команд «слить в основу»:
 *   * контекстное меню мысли на канве (`canvas/context-menu.ts`) — одна мысль;
 *   * меню «Действия» панели выделенных (`selection/selection.ts`) — группа
 *     выбранных мыслей, изменённых в слое.
 *
 * Варианты разрешения:
 *   1. «Отказаться от изменений» — строки мысли удаляются из слоя
 *      (`layers.discardThought`, деструктивно → подтверждение);
 *   2. «Полностью переписать мысль в основе» — версия слоя побеждает целиком
 *      (`layers.mergeThought` режим `overwrite`);
 *   3. «Объединить изменения» — постоянный комментарий объединяется с основой
 *      (`layers.mergeThought` режим `combine`); вариант доступен, только когда у
 *      каждой обрабатываемой мысли постоянный комментарий различается и есть в
 *      основе. Для «не-мыслей» (правки лишь в связях/свойствах/синонимах)
 *      остаются варианты 1–2.
 */

import { BASE_LAYER_ID, type LayerMergeReport } from '@etn/shared';

import { confirmDialog, errorDialog, showDialog } from '../lib/dialog.js';
import { div, span } from '../lib/dom.js';
import { t } from '../lib/i18n.js';
import { etn } from '../lib/etn.js';
import { notice, noticePartial } from '../lib/notice.js';
import { choiceGroup, radioRow } from '../lib/ui/choice-row.js';
import { isInBaseLayer } from '../lib/layer-base.js';
import { store } from '../state.js';
import { scheduleLayerOverridesRefresh } from './layers.js';

/** Вариант разрешения изменений мысли. */
export type LayerMergeVariant = 'discard' | 'overwrite' | 'combine';

/** Обрабатываемая мысль: id и подпись для диалога. */
export interface LayerMergeSubject {
  id: string;
  title: string;
}

/**
 * Доступные варианты по данным текстового диффа мысли (чистая функция —
 * юнит-тест). «Объединение» возможно только для мысли, постоянный комментарий
 * которой различается и присутствует в основе: у «не-мысли» (правки лишь в
 * связях/свойствах/синонимах) остаётся только «отказаться» / «переписать»,
 * как и у мысли без текста в основе.
 */
export function availableMergeVariants(input: {
  commentChanged: boolean;
  targetCommentPresent: boolean;
}): LayerMergeVariant[] {
  const variants: LayerMergeVariant[] = ['discard', 'overwrite'];
  if (input.commentChanged && input.targetCommentPresent) variants.push('combine');
  return variants;
}

/** Подпись цели слияния по слою сессии (имя слоя — всегда именительный падеж:
 *  шаблоны ставят его после слова «слой», ошибка dd081c7d). */
function targetTitle(): string {
  const current = store.state.currentLayer;
  if (current === null) return t('layers.menu.base');
  const parentId = store.state.layers.find((l) => l.id === current.id)?.parent_id ?? null;
  if (parentId === null || parentId === BASE_LAYER_ID) return t('layers.menu.base');
  return store.state.layers.find((l) => l.id === parentId)?.title ?? t('layers.menu.base');
}

/** Итог применения выбранного варианта ко всем мыслям. */
interface ApplySummary {
  merged: number;
  discarded: number;
  conflicts: number;
}

/** Применить выбранный вариант ко всем мыслям; вернуть сводку. */
async function applyVariant(
  networkId: string,
  layerId: string,
  subjects: LayerMergeSubject[],
  variant: LayerMergeVariant,
): Promise<ApplySummary> {
  let merged = 0;
  let discarded = 0;
  let conflicts = 0;
  for (const subject of subjects) {
    if (variant === 'discard') {
      await etn.layers.discardThought(networkId, layerId, subject.id);
      discarded += 1;
      continue;
    }
    const report: LayerMergeReport = await etn.layers.mergeThought(
      networkId,
      layerId,
      subject.id,
      variant,
    );
    merged += 1;
    if (report.thought_merge?.comment_merged === true) conflicts += report.thought_merge.comment_conflicts;
  }
  return { merged, discarded, conflicts };
}

/**
 * Открывает диалог разрешения изменений для набора мыслей (одна — из
 * контекстного меню, несколько — из панели выделения). В основе слоя ничего не
 * делает — команда доступна только в слое изменений.
 */
export function openMergeDialog(networkId: string, subjects: LayerMergeSubject[]): void {
  const current = store.state.currentLayer;
  if (isInBaseLayer() || current === null || subjects.length === 0) return;
  const layerId = current.id;
  const target = targetTitle();

  void (async () => {
    // «Объединить» доступно, только если у каждой мысли комментарий изменён и
    // присутствует в основе. Ошибку чтения диффа не глотаем молча: выводим
    // инлайн-сообщение в теле диалога и оставляем безопасный минимум
    // вариантов (1–2). Тост здесь не используется — для ошибок диалога он
    // запрещён (lib/notice.ts, требование 397c5a56).
    let combineAvailable = subjects.length > 0;
    let diffFailed = false;
    for (const subject of subjects) {
      try {
        const diff = await etn.layers.thoughtDiff(networkId, layerId, subject.id);
        const comment = diff.fields.find((f) => f.key === 'comment');
        const variants = availableMergeVariants({
          commentChanged: comment?.changed === true,
          targetCommentPresent: (comment?.target ?? '').trim().length > 0,
        });
        if (!variants.includes('combine')) combineAvailable = false;
      } catch {
        combineAvailable = false;
        diffFailed = true;
      }
    }

    const titleOne = subjects.length === 1 ? subjects[0]!.title : null;
    const titleText =
      titleOne !== null
        ? t('layerMerge.thought', titleOne)
        : t('layerMerge.vybrannyhThoughtsIzmenennyhLayer', subjects.length);

    const body = div('form-stack');
    const hint = div('layer-hint');
    hint.textContent = t('layerMerge.editsLayerRazreshayutsyaOtnosheniyu', [titleText, current.title, target]);
    body.append(hint);
    if (diffFailed) {
      // Инлайн-сообщение в теле диалога (штатный паттерн: тост для ошибок
      // диалога не используется — lib/notice.ts, требование 397c5a56).
      const warn = div('layer-hint layer-hint-error');
      warn.textContent =
        t('layerMerge.notSucceededReadOtlichiyaThoughtVariant');
      body.append(warn);
    }

    // Варианты — вертикально (модификатор группы `merge-variants`): подпись и
    // пояснение не помещаются в строку, поэтому каждый вариант — блок
    // «строка-переключатель + пояснение под ней».
    const group = choiceGroup('merge-variants');
    const name = 'layer-merge-variant';
    let selected: LayerMergeVariant = 'overwrite';
    const rows: Array<[LayerMergeVariant, string, string]> = [
      [
        'discard',
        t('layerMerge.otkazatsyaChanges'),
        t('layerMerge.allEditsLayerWillDeletedVernetsya', target),
      ],
      [
        'overwrite',
        t('layerMerge.polnostyuPerepisatThoughtBase'),
        t('layerMerge.versionLayerPerenositsyaCelikomChangesThis', target),
      ],
    ];
    if (combineAvailable) {
      rows.push([
        'combine',
        t('layerMerge.mergeChanges'),
        t('layerMerge.postoyannyyKommentariyObedinyaetsyaBaseMarkeryKonflikto'),
      ]);
    }
    for (const [value, label, hintText] of rows) {
      const handle = radioRow({ label, value, name, checked: value === selected });
      handle.input.addEventListener('change', () => {
        if (handle.input.checked) selected = value;
      });
      const variant = div('merge-variant');
      variant.append(handle.row, span(hintText, 'merge-variant-hint'));
      group.append(variant);
    }
    body.append(group);

    // Пока слияние идёт на сервере, кнопки футера disabled (ошибка ef89c5c8):
    // второй клик запускал ВТОРОЕ слияние того же набора.
    let applying = false;
    let applyBtn: HTMLButtonElement | null = null;
    let cancelBtn: HTMLButtonElement | null = null;
    const setBusy = (value: boolean): void => {
      applying = value;
      if (applyBtn !== null) applyBtn.disabled = value;
      if (cancelBtn !== null) cancelBtn.disabled = value;
    };
    showDialog({
      title:
        titleOne !== null
          ? t('layerMerge.mergeThought', target)
          : t('layerMerge.mergeVybrannyeThought', target),
      body,
      size: 'm',
      buttons: [
        {
          label: t('actions.cancel'),
          ref: (btn) => {
            cancelBtn = btn;
          },
          onClick: (close) => close(),
        },
        {
          label: t('layerMerge.label.vypolnit'),
          primary: true,
          keepOpen: true,
          ref: (btn) => {
            applyBtn = btn;
          },
          onClick: (close) => {
            if (applying) return;
            void (async () => {
              setBusy(true);
              try {
                const confirmed =
                  selected !== 'discard' ||
                  (await confirmDialog(
                    t('layerMerge.otkazatsyaChanges2'),
                    t('layerMerge.allEditsLayerWillDeletedBezvozvratno', titleText),
                    true,
                  ));
                if (!confirmed) return;
                const result = await applyVariant(networkId, layerId, subjects, selected);
                close();
                scheduleLayerOverridesRefresh();
                if (selected === 'discard') {
                  notice(t('layerMerge.changesDeletedLayer', titleText));
                } else if (combineAvailable && result.conflicts > 0) {
                  noticePartial(
                    t('layerMerge.mergedThoughtsKommentariyObedinenKonfliktnyhBlokov', [result.merged, result.conflicts]),
                    result.conflicts,
                  );
                } else {
                  notice(t('layerMerge.merged', [target, result.merged]));
                }
              } catch (err) {
                errorDialog(t('layerMerge.notSucceededRazreshitChanges'), err);
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ],
    });
  })();
}

/** Контекстное меню мысли: одна мысль. */
export function openThoughtMergeDialog(
  networkId: string,
  thoughtId: string,
  thoughtTitle: string,
): void {
  openMergeDialog(networkId, [{ id: thoughtId, title: thoughtTitle }]);
}
