/**
 * Editor: the permanent comment (H9, 08-ui-spec.md §6.3.1, §6.4;
 * 09-scenarios.md D1).
 *
 * A collapsible group of the «Комментарий» tab. View mode renders the
 * server-produced `body_html`; edit mode uses a textarea over `body_md`; save
 * creates or updates the permanent comment (`If-Match` on update). Applies to
 * thoughts and links; the canvas 📝 indicator cache is invalidated after every
 * change. The field always opens in view mode — a saved draft never forces
 * editing (stale drafts whose text matches the saved value are dropped);
 * editing starts on double-click only (08-ui-spec.md §6.4). Chronological
 * comments live in the «Дневник» tab (chrono-tab.ts).
 */

import type { AnyRealtimeEvent, Comment } from '@etn/shared';

import {
  beginDraftFieldWrite,
  clearDraft,
  clearDraftsFor,
  createDraftMirror,
  findDrafts,
  type DraftKind,
} from '../drafts.js';
import { commentShell } from '../lib/ui/comment.js';
import { isConnectionLostError } from '../lib/dom.js';
import { etn } from '../lib/etn.js';
import { createOrAdoptPermanentComment } from '../lib/permanent-comment.js';
import {
  asRealtimeCause,
  invalidateQueries,
  onQueryInvalidated,
  queryKeys,
  signalPermanentCommentSaved,
} from '../lib/live/index.js';
import {
  acquireOrShowBlocked,
  foreignLockBlocksEdit,
  lockHandleFromOutcome,
  releaseHeld,
  type LockHandle,
} from '../lib/lock-guard.js';
import { logUiEvent } from '../lib/ui-log.js';
import { requireNetworkId } from '../app.js';
import { onReconnected, store } from '../state.js';
import {
  refreshEditorOwnerMeta,
  registerMainSection,
  type EditorContext,
  type TabPaneLifecycle,
} from './editor.js';
import {
  createMarkdownField,
  cancelMarkdownFieldEdit,
  disposeMarkdownField,
  setMarkdownField,
} from './markdown-field.js';
import { registerChronoTab } from './chrono-tab.js';
import { t } from '../lib/i18n.js';
import { HOME_COMMENT_RECOMMENDED_MAX } from '../lib/network-field-limits.js';

/** Reference to the currently mounted permanent-comment field, if any. */
let mountedPermanent: {
  field: HTMLElement;
  ctx: EditorContext;
  isEdit: () => boolean;
  getPermanent: () => Comment | null;
  setPermanent: (c: Comment | null) => void;
} | null = null;

let realtimeWired = false;

/**
 * Чекбоксы просмотра постоянного комментария, чья запись сейчас В ПОЛЁТЕ
 * (0.16.1, пачка 3, пункт 2). Сервер публикует `comment.updated` ДО ответа
 * PATCH, поэтому эхо узнаётся по метке операции, а не по версии: иначе поле
 * успевало перерисоваться и прокрутка длинного комментария прыгала вверх.
 */
const pendingTaskSaves = new Set<string>();

/**
 * Updates the mounted permanent-comment field when a foreign `comment.*` event
 * arrives for its owner entity. Skips the update while the user is actively
 * editing (the in-flight text wins until the next save per 04-realtime.md §8,
 * last-write-wins on a field). Registered once on the first mount of the
 * section — bug 206e33a1 «Бессмысленное обновление редактора при получении
 * внешних событий»: comment events must NOT bubble up to a focus refresh
 * (realtime-ui.ts drops `scheduleRefresh` for them) and must NOT trigger a
 * full editor rebuild while the user is typing.
 */
function wireCommentRealtime(): void {
  if (realtimeWired) return;
  realtimeWired = true;
  onQueryInvalidated((prefix, _keys, cause) => {
    // Гейт по ключу индикаторов (роутер гасит `indicators:@owner` на
    // `comment.created/deleted`, `indicators` — на `comment.updated`), причина —
    // само realtime-событие. Свой `onRealtimeEvent` снесён (G5): чужой
    // комментарий приходит кэш-путём слоя, инвариант 206e33a1 (не сбрасывать
    // незавершённую правку) сохранён в теле ниже.
    if (prefix !== queryKeys.indicatorsAll() && !prefix.startsWith('indicators:@')) return;
    const evt = asRealtimeCause(cause) as unknown as AnyRealtimeEvent | null;
    if (evt === null) return;
    if (evt.type === 'comment.created') {
      const ref = mountedPermanent;
      if (ref === null) return;
      // The field handle may have been replaced by a newer editor mount
      // between the event arrival and the synchronous handler — check that
      // it's still in the DOM before touching it.
      if (!ref.field.isConnected) return;
      const c = evt.data.comment;
      if (c.kind !== 'permanent') return;
      if (c.owner_type !== ref.ctx.ownerType) return;
      if (c.owner_id !== ref.ctx.ownerId) return;
      if (ref.isEdit()) return;
      ref.setPermanent(c);
      return;
    }
    if (evt.type === 'comment.updated') {
      const ref = mountedPermanent;
      if (ref === null) return;
      if (!ref.field.isConnected) return;
      const networkId = store.state.networkId;
      if (networkId === null) return;
      // Фильтр релевантности ДО сетевого запроса (0.16.1, пачка 3, пункт 5):
      // событие несёт вид/владельца/изменённые поля (04-realtime.md §4.4).
      // Правка хроно-записи, чужого владельца или не-текстовых полей
      // постоянного комментария этого поля не касается — ни запроса, ни
      // перерисовки (раньше на каждый `comment.updated` в сети список
      // комментариев перечитывался вхолостую).
      if (evt.data.kind !== undefined && evt.data.kind !== 'permanent') return;
      if (evt.data.owner_type !== undefined && evt.data.owner_type !== ref.ctx.ownerType) return;
      if (evt.data.owner_id !== undefined && evt.data.owner_id !== ref.ctx.ownerId) return;
      // Эхо СВОЕЙ ещё не подтверждённой записи чекбокса: событие публикуется до
      // ответа PATCH, а снапшот обновит `onTaskSaved`.
      if (evt.data.id !== undefined && pendingTaskSaves.has(evt.data.id)) return;
      const changes = evt.data.changes;
      if (
        changes !== null &&
        typeof changes === 'object' &&
        Object.keys(changes).length > 0 &&
        !('body_md' in changes)
      ) {
        return;
      }
      // Resolve the updated comment owner — a quick fetch by id matches the
      // local permanent comment by id (L20 multi-target comments).
      void (async () => {
        try {
          const comments = await etn.comments.list(networkId, ref.ctx.ownerType, ref.ctx.ownerId);
          const updated = comments.find((c) => c.kind === 'permanent' && c.id === evt.data.id);
          if (updated === undefined) return;
          if (!ref.field.isConnected) return;
          if (ref.isEdit()) return;
          // Don't clobber a freshly typed value: only sync if the current
          // draft-free view text matches the previous known body.
          const current = ref.getPermanent();
          if (current !== null && updated.id === current.id && updated.version <= current.version) {
            return;
          }
          ref.setPermanent(updated);
        } catch {
          // The network was probably closed mid-flight — ignore.
        }
      })();
      return;
    }
    if (evt.type === 'comment.deleted') {
      const ref = mountedPermanent;
      if (ref === null) return;
      if (!ref.field.isConnected) return;
      const d = evt.data;
      if (d.owner_type !== ref.ctx.ownerType) return;
      if (d.owner_id !== ref.ctx.ownerId) return;
      if (ref.isEdit()) return;
      const current = ref.getPermanent();
      if (current === null || current.id !== d.id) return;
      ref.setPermanent(null);
      return;
    }
  });
}

/** Registers the permanent-comment section and the «Дневник» tab (L7). */
export function registerCommentSections(): void {
  registerMainSection((ctx, lifecycle) => ({
    id: 'permanent',
    title: t('comment.title.kommentariy'),
    buildBody: () => buildPermanentBody(ctx, lifecycle),
  }));
  registerChronoTab();
  wireCommentRealtime();
}

/** Builds the permanent-comment group body (HTML view ↔ markdown edit). */
function buildPermanentBody(ctx: EditorContext, lifecycle: TabPaneLifecycle): HTMLElement {
  const networkId = requireNetworkId();
  const startedAt = Date.now();
  const shell = commentShell({ variant: 'fill', scroll: true, state: { kind: 'loading' } });
  const box = shell.root;

  let permanent: Comment | null = null;
  let field: HTMLElement | null = null;
  let isEditing = false;
  // Object lock acquired on entering edit mode (task 4f141756 — auto-acquire
  // for the permanent-comment editor). The owner can carry the lock across
  // save → edit-again because release only fires when leaving edit mode.
  let editLock: LockHandle | null = null;
  const setEditing = (next: boolean): void => {
    if (next === isEditing) return;
    isEditing = next;
    if (next) {
      // Fire-and-forget: the helper surfaces its own notice on LOCKED.
      // Чужой захват проверяется дважды (ошибка 132c80bd): синхронно по кэшу
      // (вход в правку не начинается — см. `beforeEdit` ниже) и запросом при
      // холодном кэше; во втором случае уже открытую правку отменяем, чтобы
      // редактор не оставался «редактируемым» при фактическом 409 на записи.
      void acquireOrShowBlocked(ctx.ownerType, ctx.ownerId).then((outcome) => {
        editLock = lockHandleFromOutcome(ctx.ownerType, ctx.ownerId, outcome);
        if (outcome.kind === 'blocked' && isEditing && field !== null) {
          cancelMarkdownFieldEdit(field);
        }
      });
    } else {
      void releaseHeld(editLock);
      editLock = null;
    }
  };
  // Publish a handle for the realtime listener: the same identity is replaced
  // on every editor rebuild so the listener always addresses the live field.
  const ref = {
    field: null as HTMLElement | null,
    ctx,
    isEdit: () => isEditing,
    getPermanent: (): Comment | null => permanent,
    setPermanent: (c: Comment | null): void => {
      if (field === null) return;
      setMarkdownField(field, c?.body_md ?? '', c?.body_html ?? '');
      permanent = c;
    },
  };

  // Draft mirroring (H19): the in-progress markdown is saved locally and
  // cleared after a successful send; an existing draft re-opens the editor.
  // The mirror owns the debounce AND invalidation of late writes: a write that
  // lands after a confirmed save/cancel deletes its own row (ошибка 5726744b —
  // such a leftover used to return as an eternal `comment version mismatch`).
  let draftId: string | null = null;
  let draftKind: DraftKind = 'comment-new';

  const draftMirror = createDraftMirror({
    target: () => ({
      networkId,
      entityType: draftKind,
      entityId: draftKind === 'comment-new' ? ctx.ownerId : (permanent?.id ?? ctx.ownerId),
      field: 'body_md',
      baseVersion: permanent?.version ?? null,
    }),
    encode: (md) =>
      draftKind === 'comment-new'
        ? JSON.stringify({ ownerType: ctx.ownerType, ownerId: ctx.ownerId, bodyMd: md })
        : md,
    onWritten: (id) => {
      draftId = id;
    },
  });

  /**
   * Drops stale drafts whose text already matches the saved value — they are
   * left behind when the debounced draft save fires after the blur save (the
   * field is rebuilt by then, so the draft is never cleared). Real drafts are
   * left alone: they are re-sent by the retry loop on reconnect (H19).
   * Conflict drafts are checked too: one whose text equals the saved body is
   * dead (the server already has it) and is removed, while a real conflict
   * text stays untouched (ошибка 5726744b).
   * The editor never forces edit mode for a newly opened entity — the comment
   * always opens in view mode (08-ui-spec.md §6.4), editing starts on a
   * double-click only.
   */
  async function cleanupStaleDrafts(): Promise<void> {
    if (field === null) return;
    if (permanent === null) return;
    const updateRows = await findDrafts(networkId, 'comment', permanent.id, 'all');
    const createdRows = await findDrafts(networkId, 'comment-new', ctx.ownerId, 'all');
    for (const draft of updateRows) {
      if (draft.value === permanent.body_md) await clearDraft(draft.id);
    }
    for (const draft of createdRows) {
      if (draft.value !== null && safeParseBody(draft.value) === permanent.body_md) {
        await clearDraft(draft.id);
      }
    }
  }

  let inFlight = false;
  let retryUnsubscribe: (() => void) | null = null;
  let disposed = false;

  /** Drops the reconnect watch (successful load, pane disposed, network switch). */
  const stopRetryWatch = (): void => {
    if (retryUnsubscribe !== null) {
      retryUnsubscribe();
      retryUnsubscribe = null;
    }
  };

  // The pane is detached from the DOM while another tab is active — it is
  // still alive and MUST reload after reconnect. Real eviction/rebuild is
  // signalled by the editor through the lifecycle (verifier blocker).
  lifecycle.onDispose(() => {
    disposed = true;
    pendingTaskSaves.clear();
    stopRetryWatch();
    // Поле уезжает из документа вместе с панелью: отпускаем его глобальные
    // слушатели, иначе правка, оставшаяся открытой после сбоя записи,
    // коммитила бы на каждое нажатие вне уже снятого поля (ошибка ecdb2e7a).
    if (field !== null) disposeMarkdownField(field);
    // Text typed but not yet mirrored must survive pane eviction: flush the
    // pending debounce instead of dropping it (ошибка 5726744b).
    draftMirror.dispose();
  });

  /**
   * Waits for the network to report `connected` again and retries the load
   * (defect de34b35b, GUI review remark: an outage must not leave the tab
   * stuck on «Невозможно загрузить: нет соединения с сервером»). The watch
   * survives tab switches (the pane is cached, only detached) and is dropped
   * by the pane lifecycle or a network switch; every retry starts with
   * `{kind:'loading'}` so the user sees the attempt.
   */
  function watchForReconnect(): void {
    stopRetryWatch();
    retryUnsubscribe = onReconnected(networkId, () => void loadPermanent());
  }

  /**
   * Loads the permanent comment. Repeatable by design: a `connection-lost`
   * failure leaves the error visible and arms {@link watchForReconnect}; a
   * successful retry builds the field and renders the comment. Business
   * errors (validation, 404) are terminal — retrying them would not help.
   */
  async function loadPermanent(): Promise<void> {
    if (inFlight || disposed) return;
    inFlight = true;
    stopRetryWatch();
    shell.setState({ kind: 'loading' });
    let comments: Comment[];
    try {
      comments = await etn.comments.list(networkId, ctx.ownerType, ctx.ownerId);
    } catch (err) {
      inFlight = false;
      if (disposed) return;
      shell.setState({ kind: 'error', error: err });
      if (isConnectionLostError(err)) watchForReconnect();
      return;
    }
    inFlight = false;
    if (disposed) return;
    permanent = comments.find((c) => c.kind === 'permanent') ?? null;
    draftKind = permanent === null ? 'comment-new' : 'comment';

    /**
     * Запись тела постоянного комментария — общий путь коммита правки и
     * действий ПРОСМОТРА (0.17.2, задача `c410ab3c`): без комментария —
     * создание с усыновлением, иначе PATCH с актуальной версией; чистит
     * черновики и сигналит слой. Возвращает HTML нового тела; ошибку (в том
     * числе `VERSION_CONFLICT`) отдаёт вызывающему.
     */
    const savePermanent = async (md: string): Promise<string> => {
      // The save settles the edit — the pending debounce must not mirror it
      // into a stale draft afterwards, and an in-flight write must drop its
      // row when it returns (ошибка 5726744b).
      draftMirror.settle();
      // Пока PATCH этого поля летит, волна досыла не должна отправлять его
      // pending-строку: второй PATCH с той же base_version дал бы ложный
      // VERSION_CONFLICT (ошибка 351068ed, блокер п.1). Регистрация
      // охватывает и очистку черновиков ниже.
      const releaseWrite = beginDraftFieldWrite(
        permanent === null
          ? {
              networkId,
              entityType: 'comment-new',
              entityId: ctx.ownerId,
              field: 'body_md',
            }
          : {
              networkId,
              entityType: 'comment',
              entityId: permanent.id,
              field: 'body_md',
            },
      );
      try {
        let html: string;
        if (permanent === null) {
          if (md.trim() === '') {
            html = '';
          } else {
            // Создание с усыновлением (ошибка ecdb2e7a): комментарий мог быть
            // создан за клиента досылом черновика после обрыва связи (H19) —
            // повторный `create` давал DUPLICATE и вечный цикл ошибок.
            const created = await createOrAdoptPermanentComment(
              { networkId, ownerType: ctx.ownerType, ownerId: ctx.ownerId },
              md,
            );
            permanent = created;
            draftKind = 'comment';
            html = created.body_html;
            // Сразу после записи, ДО await clearDraft/clearDraftsFor (IPC —
            // следующая макрозадача): иначе явный вызов попадёт в следующую
            // макрозадачу и родит лишний второй GET владельца (e8a8ca12).
            // Открытая вкладка «Метаданные» показывает свежие время и автора
            // без переоткрытия (ошибка 7064b22b).
            void refreshEditorOwnerMeta(ctx.ownerType, ctx.ownerId);
          }
        } else {
          const updated = await etn.comments.update(
            networkId,
            permanent.id,
            { body_md: md },
            permanent.version,
          );
          permanent = updated;
          html = updated.body_html;
          // См. выше: до await очистки черновиков (e8a8ca12).
          void refreshEditorOwnerMeta(ctx.ownerType, ctx.ownerId);
        }
        await clearDraft(draftId);
        draftId = null;
        // Sweep by key: a debounce that resolved after the blur would
        // otherwise leave a row behind (its id never reached `draftId`).
        await clearDraftsFor(networkId, 'comment', permanent?.id ?? ctx.ownerId);
        await clearDraftsFor(networkId, 'comment-new', ctx.ownerId);
        invalidateQueries(queryKeys.indicators(ctx.ownerId));
        // Своя правка постоянного комментария: открытый документ публикации
        // обязан обновить блок мысли — сигнал слоя (ускоритель; с B1 приходит и своё событие).
        signalPermanentCommentSaved(ctx.ownerId, md);
        return html;
      } finally {
        releaseWrite();
      }
    };

    field = createMarkdownField({
      md: permanent?.body_md ?? '',
      html: permanent?.body_html ?? '',
      placeholder: t('comment.placeholder.enterKommentariy'),
      // Текст HOME-мысли (is_root = 1) — первый, который читает агент при
      // входе в сеть: у поля постоянного комментария HOME действует
      // рекомендуемый объём 4000 знаков (требование a3bcc5a1, задача 3e106642).
      // Пометка не блокирует набор и сохранение; признак HOME — `is_root`
      // карточки, а не название. Прочие мысли ориентира не получают.
      ...(ctx.thought?.is_root === true
        ? { lengthLimit: { recommended: HOME_COMMENT_RECOMMENDED_MAX } }
        : {}),
      // Только постоянному комментарию: переход «Перейти в комментарий» ставит
      // текущим элементом просмотр, и экранный диктор называет его (fd1ed139).
      viewAriaLabel: t('markdownField.textKommentariya'),
      // Просмотр постоянного комментария — остановка Tab активной вкладки
      // (требование c3aeba74, задача d4286655).
      viewTabStop: true,
      // Постоянный комментарий: строка задачи без дат видна во всех периодах
      // (тихая подсказка, ошибка f720cfff).
      taskHintContext: { owner: 'permanent' },
      // Чужой захват — правка не начинается: тост честно говорит «поля
      // заблокированы», и поле действительно не редактируется (ошибка
      // 132c80bd). Просмотр остаётся доступен — чтение не блокируется.
      beforeEdit: () => !foreignLockBlocksEdit(ctx.ownerType, ctx.ownerId),
      // Вход в правку двойным кликом ставит каретку/выделение в место клика
      // (требование bac754e4, задача 189da39e): просмотр размечен позициями.
      sourceMapView: true,
      attachmentsOwner: { ownerType: ctx.ownerType, ownerId: ctx.ownerId },
      // Контекст комментария для флоу «создать мысль по legacy-ссылке»
      // (карточка ETN 34ffbd75): владелец — родитель создаваемой мысли.
      commentContext: {
        ownerType: ctx.ownerType,
        ownerId: ctx.ownerId,
        getCommentId: () => permanent?.id ?? null,
        // Чекбокс задачи В ПРОСМОТРЕ сохранил источник (0.16.1, пачка 3,
        // пункт 2): снапшот комментария обновляется сразу из ответа, поэтому
        // realtime-эхо своей правки не выглядит внешним изменением и не
        // перерисовывает поле (иначе прокрутка прыгала к первой строке).
        onTaskSaved: (updated) => {
          permanent = updated;
          draftKind = 'comment';
        },
        // Метка «своя запись в полёте» для чекбокса просмотра: эхо гасится до
        // ответа PATCH, просмотр не перерисовывается (пункт 2 пачки 3).
        beginTaskSave: (commentId) => {
          pendingTaskSaves.add(commentId);
          return () => {
            pendingTaskSaves.delete(commentId);
          };
        },
        // Родитель новой мысли (ТЗ5): владелец-мысль; у комментария связи
        // список пуст — порт вставки выведет источник связи.
        getParentThoughtIds: () => (ctx.ownerType === 'thought' ? [ctx.ownerId] : []),
        // Запись тела из действий ПРОСМОТРА (0.17.2, задача `c410ab3c`): тот
        // же путь, что у коммита правки (версия/черновики/сигналы), но без
        // входа в правку. Поле перерисует просмотр по возвращённому HTML.
        saveBodyMd: async (md) => {
          const html = await savePermanent(md);
          return { body_md: md, body_html: html };
        },
      },
      // Шаблон комментария типа мысли (08-ui-spec.md §6.4): когда у
      // редактируемой мысли есть тип с непустым `comment_template_md`,
      // контекстное меню редактора предлагает «Вставить текст шаблона из
      // типа мысли». Для связи команда не показывается (комментарий
      // связи не наследует тип).
      onInsertTemplate: (): string | null => {
        if (ctx.ownerType !== 'thought' || ctx.thought === null) return null;
        const typeId = ctx.thought.type_id;
        if (typeId === null) return null;
        const t = store.state.thoughtTypes.find((x) => x.id === typeId);
        return t?.comment_template_md ?? null;
      },
      // Track edit state so the realtime hook (see `wireCommentRealtime`) can
      // tell when a `comment.*` event should NOT clobber the in-progress
      // text (bug 206e33a1). Initial state is view mode, so the first
      // transition fires `onEditChange(true)`; subsequent saves/cancels
      // toggle back to `false`. The shell mirrors the mode in `data-mode` so
      // «просмотр / правка» единообразны во всех местах (задача 9cb87c42).
      onEditChange: (editing) => {
        setEditing(editing);
        shell.setMode(editing ? 'edit' : 'view');
      },
      onInput: (md) => draftMirror.schedule(md),
      onSave: savePermanent,
      onCancel: () => {
        // Esc: the edit is dropped — neither the pending timer nor the saved
        // draft mirror of the cancelled text is wanted. `settle` also makes an
        // in-flight write delete its own row (ошибка 5726744b).
        draftMirror.settle();
        if (draftId !== null) {
          void clearDraft(draftId);
          draftId = null;
        }
      },
    });
    shell.setField(field);
    shell.setState({ kind: 'ready' });
    // Publish the field handle for the realtime hook (bug 206e33a1). Done
    // AFTER the field is in the DOM so the real one is what the hook sees;
    // any earlier call would have updated a field that is no longer mounted.
    mountedPermanent = { ...ref, field };
    // Milestone journal mark (task 92b89e6f): the comment really rendered —
    // the closing bracket of the «stuck "Загрузка…"» symptom path.
    logUiEvent('ui.editor.comment.loaded', {
      id: ctx.ownerId,
      kind: ctx.ownerType,
      ms: Date.now() - startedAt,
      hasComment: permanent !== null,
    });
    await cleanupStaleDrafts();
  }

  void loadPermanent();

  return box;
}

/** Extracts `bodyMd` from a `comment-new` draft JSON value. */
function safeParseBody(value: string): string {
  try {
    const parsed = JSON.parse(value) as { bodyMd?: unknown };
    return typeof parsed.bodyMd === 'string' ? parsed.bodyMd : '';
  } catch {
    return '';
  }
}
