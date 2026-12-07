/**
 * Ctrl-hover image magnifier (08-ui-spec.md §13, workplan L2, L16).
 *
 * Holding Ctrl while hovering any rendered picture (history bar, search
 * results, attachment/link lists, editor headers, markdown pictures — any
 * `<img>`, and SVG `<image>` elements, such as the thought icons the editor's
 * local graph draws inside its canvas) shows it at its natural size next to
 * the cursor, capped at 70% of the window width/height. Purely visual: the
 * popup ignores pointer events, so it never disturbs hover/click handling
 * underneath.
 *
 * Like the popup preview engine (`hover-preview.ts`), the magnifier opens only
 * after the SHARED `CTRL_PREVIEW_OPEN_DELAY_MS` pause (`preview-open-delay.ts`,
 * ошибка 34e61b47): Ctrl+hover is also used for Ctrl+click, and showing the
 * magnifier instantly would cover the picture being clicked. Releasing Ctrl,
 * pressing any mouse button, leaving the picture, scrolling or hitting Escape
 * before the pause elapses cancels the not-yet-shown magnifier.
 *
 * Thought icons backed by an attachment (L16) carry `data-zoom-thought` /
 * `data-zoom-attachment` (set by `applyThoughtIcon`, and by the mini-graph for
 * its SVG icons): the popup then shows the attachment's full picture instead
 * of the icon-sized preview, resolving the attachment's file lazily and
 * caching it for a minute.
 *
 * One delegated listener set on the document — no per-list wiring.
 */

import { etnimgUrl } from '../editor/markdown-field.js';
import { etn } from './etn.js';
import { el } from './dom.js';
import { createDelayedOpen } from './preview-open-delay.js';
import { placeAtCursor, watchOutsideTap } from './ui/popover.js';
import {
  binding,
  defineKeyContext,
  pushKeyContext,
  pushKeyOverlay,
  type KeyCommandHandler,
  type KeyOverlayHandle,
} from './keymap.js';
import { registerImageZoomActions } from './action-registry.js';
import { store } from '../state.js';
import { isZoomAnchor, zoomable, type ZoomAnchor } from './zoom-anchor.js';

// `zoomable` остаётся экспортом этого модуля для существующих потребителей
// (`tests/renderer-pure.test.ts`); сам предикат живёт в нейтральном
// `zoom-anchor.ts`, общем с движком Ctrl+hover-предпросмотра (ошибка d0338c48).
export { zoomable } from './zoom-anchor.js';

/** Cursor offset from the pointer to the popup corner (px). */
const POPUP_OFFSET = 14;

/** How long a resolved attachment file path is cached (ms). */
const ATTACH_PATH_TTL_MS = 60_000;

/** Attachment id → file path (null = missing), cached per thought (L16). */
const attachPathCache = new Map<string, { path: string | null; at: number }>();

/**
 * Resolves the file path of the attachment backing a thought icon. Falls back
 * to `null` (the popup keeps showing the icon preview) when the attachment is
 * gone, not an image or the request fails.
 */
async function resolveIconAttachment(
  thoughtId: string,
  attachmentId: string,
): Promise<string | null> {
  const networkId = store.state.networkId;
  if (networkId === null) return null;
  const key = `${networkId}:${thoughtId}:${attachmentId}`;
  const hit = attachPathCache.get(key);
  if (hit !== undefined && Date.now() - hit.at < ATTACH_PATH_TTL_MS) return hit.path;
  let path: string | null = null;
  try {
    const list = await etn.attachments.list(networkId, 'thought', thoughtId);
    path = list.find((a) => a.id === attachmentId)?.file_path ?? null;
  } catch {
    path = null;
  }
  attachPathCache.set(key, { path, at: Date.now() });
  return path;
}

/**
 * Source URL of an anchor. `SVGImageElement` has no `src`/`currentSrc` — the
 * URL lives in `href` (the mini-graph writes `xlink:href` alongside it).
 */
function anchorSrc(anchor: ZoomAnchor): string {
  if (anchor instanceof HTMLImageElement) return anchor.currentSrc || anchor.src;
  return (
    anchor.getAttribute('href') ??
    anchor.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
    ''
  );
}

/**
 * Displayed size of an anchor, px. An SVG `<image>` has no `width`/`height`
 * content attributes to read that from — its rendered box is what counts
 * (the viewport's own scale included, so a zoomed-in graph measures correctly).
 */
function displayedSize(anchor: ZoomAnchor): { w: number; h: number } {
  if (anchor instanceof HTMLImageElement) return { w: anchor.width, h: anchor.height };
  const rect = anchor.getBoundingClientRect();
  return { w: rect.width, h: rect.height };
}

/** Measured natural sizes of SVG `<image>` sources, keyed by URL. */
const naturalSizeCache = new Map<string, { w: number; h: number }>();

/** Cap for {@link naturalSizeCache}: icons change rarely, but a session can
 *  still see many distinct ones (every data URL is a full-size key). */
const NATURAL_SIZE_CACHE_LIMIT = 100;

/**
 * Natural size of an SVG `<image>` source. Unlike an `<img>`, the element
 * knows nothing about its content's size, so the URL is measured by loading it
 * — the same URL the popup will show, which makes the second use free
 * (browser cache). An unloadable source measures `0×0`, i.e. not zoomable.
 */
function measureNaturalSize(url: string): Promise<{ w: number; h: number }> {
  const hit = naturalSizeCache.get(url);
  if (hit !== undefined) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const probe = new Image();
    const done = (w: number, h: number): void => {
      if (naturalSizeCache.size >= NATURAL_SIZE_CACHE_LIMIT) {
        const oldest = naturalSizeCache.keys().next().value;
        if (oldest !== undefined) naturalSizeCache.delete(oldest);
      }
      naturalSizeCache.set(url, { w, h });
      resolve({ w, h });
    };
    probe.addEventListener('load', () => done(probe.naturalWidth, probe.naturalHeight), {
      once: true,
    });
    probe.addEventListener('error', () => done(0, 0), { once: true });
    probe.src = url;
  });
}

let initialized = false;

/** Контекст клавиатуры лупы в диспетчере (записи реестра `imageZoom.*`). */
const IMAGE_ZOOM_CONTEXT_ID = 'image-zoom';

/** Installs the document-level magnifier (idempotent; called once from boot). */
export function initImageZoom(): void {
  if (initialized) return;
  initialized = true;

  const popup = el('img', 'image-zoom-popup hidden');
  popup.alt = '';
  document.body.append(popup);

  let current: ZoomAnchor | null = null;
  /**
   * Слой `Escape` открытой лупы (ошибка 9ff6b606): диспетчер отдаёт `Escape`
   * верхнему всплывающему слою, поэтому диалог под лупой уступает нажатие —
   * лупа закрывается, диалог остаётся открытым. Безусловного перехвата у лупы
   * нет: привязка `imageZoom.close` контекста диспетчера отменяет ещё не
   * показанную лупу и отдаёт Escape слою через `handleEscape` (закроет, только
   * если лупа — верхний слой).
   */
  let escapeOverlay: KeyOverlayHandle | null = null;
  let mouseX = 0;
  let mouseY = 0;
  /**
   * Bumped whenever the anchor changes or the popup hides. An SVG anchor's
   * size is measured asynchronously — a measurement that lands after the
   * cursor moved on must not open a popup for a stale icon.
   */
  let generation = 0;

  const hide = (): void => {
    generation++;
    current = null;
    popup.classList.add('hidden');
    escapeOverlay?.release();
    escapeOverlay = null;
  };

  /** Places the popup beside the cursor, keeping it inside the window — the
   *  shared cursor placement of the popover component `lib/ui/popover.ts`
   *  (`../image-zoom.ts` is a consumer of its geometry, like the Ctrl+hover
   *  preview engine is a consumer of its panels). */
  const place = (): void => {
    const rect = popup.getBoundingClientRect();
    const placed = placeAtCursor(
      { x: mouseX, y: mouseY },
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
      POPUP_OFFSET,
      0,
    );
    popup.style.left = `${placed.left}px`;
    popup.style.top = `${placed.top}px`;
  };

  /** Shows `src` for `anchor`; `zoom` (attachment-backed icon, L16) swaps the
   *  icon-sized preview for the attachment's full picture once it resolves. */
  const present = (
    anchor: ZoomAnchor,
    src: string,
    zoom: { thought: string; attachment: string } | null,
  ): void => {
    popup.src = src;
    popup.classList.remove('hidden');
    place();
    escapeOverlay ??= pushKeyOverlay({ id: 'image-zoom', onEscape: () => hide() });
    if (zoom === null) return;
    void resolveIconAttachment(zoom.thought, zoom.attachment).then((filePath) => {
      if (current !== anchor || filePath === null || filePath === '') return;
      popup.src = etnimgUrl(filePath);
      // The full picture can differ in size from the preview — re-place it.
      popup.addEventListener(
        'load',
        () => {
          if (current === anchor) place();
        },
        { once: true },
      );
    });
  };

  const show = (anchor: ZoomAnchor): void => {
    const src = anchorSrc(anchor);
    if (src === '') return;
    const zoomThought = anchor.dataset['zoomThought'] ?? '';
    const zoomAttachment = anchor.dataset['zoomAttachment'] ?? '';
    const hasZoomSource = zoomThought !== '' && zoomAttachment !== '';
    current = anchor;
    const mine = ++generation;
    if (hasZoomSource) {
      present(anchor, src, { thought: zoomThought, attachment: zoomAttachment });
      return;
    }
    if (anchor instanceof HTMLImageElement) {
      const natural = { w: anchor.naturalWidth, h: anchor.naturalHeight };
      if (!zoomable(natural, displayedSize(anchor))) hide();
      else present(anchor, src, null);
      return;
    }
    // SVG `<image>`: the element knows nothing about its content's size, so
    // decide after measuring the URL (never opening a popup for an icon that
    // is displayed at — or above — its natural size).
    void measureNaturalSize(src).then((natural) => {
      if (mine !== generation || current !== anchor) return;
      if (!zoomable(natural, displayedSize(anchor))) hide();
      else present(anchor, src, null);
    });
  };

  /** Общий планировщик отложенного показа (единая задержка Ctrl+предпросмотров,
   *  ошибка 34e61b47) — см. `lib/preview-open-delay.ts`. */
  const zoomScheduler = createDelayedOpen<ZoomAnchor>(show);

  // Ctrl+hover enters a picture — magnify after the shared Ctrl+preview pause
  // (ошибка 34e61b47): an instant magnifier covered the picture during
  // Ctrl+click. Leaving the picture / any press cancels a not-yet-shown one.
  const scheduleShow = (anchor: ZoomAnchor): void => {
    if (current !== anchor) hide(); // не держим прошлую лупу, пока ждём новую
    zoomScheduler.schedule(anchor);
  };

  document.addEventListener('mouseover', (event) => {
    const target = event.target;
    if (event.ctrlKey && isZoomAnchor(target)) {
      scheduleShow(target);
      return;
    }
    zoomScheduler.cancel();
    if (current !== null && target !== current) hide();
  });

  // Клавиатура лупы — привязки контекста диспетчера (записи реестра
  // `imageZoom.*`, задача 103d39f5), а не собственные document-слушатели.
  //  * `imageZoom.show` — Ctrl нажат, когда курсор уже лежит на картинке
  //    (mousemove тогда не сработает). Обработчик возвращает `false`: тот же
  //    жест нужен предпросмотру, чтобы тот уступил точку лупе (ошибка d0338c48).
  //  * `imageZoom.hide` — Ctrl отпущен: гасим и показанную лупу, и ожидание.
  //  * `imageZoom.close` — Escape (capture): отменяет ещё НЕ показанную лупу и
  //    отдаёт нажатие слою реестра (`handleEscape` закроет, только если лупа —
  //    верхний слой). Capture-фаза нужна, чтобы Escape не терялся, когда keymap
  //    редактора под курсором его погасил (ошибка 9ff6b606).
  const onShow: KeyCommandHandler = () => {
    if (current !== null) return false;
    const at = document.elementFromPoint(mouseX, mouseY);
    if (isZoomAnchor(at)) scheduleShow(at);
    return false;
  };
  const onHide: KeyCommandHandler = () => {
    zoomScheduler.cancel();
    hide();
    return false;
  };
  const onClose: KeyCommandHandler = (event) => {
    zoomScheduler.cancel();
    if (escapeOverlay === null) return false;
    return escapeOverlay.handleEscape(event);
  };
  registerImageZoomActions();
  defineKeyContext({
    id: IMAGE_ZOOM_CONTEXT_ID,
    bindings: [
      binding('imageZoom.show', onShow),
      binding('imageZoom.hide', onHide),
      binding('imageZoom.close', onClose),
    ],
  });
  pushKeyContext(IMAGE_ZOOM_CONTEXT_ID);

  // Нажатие любой кнопки мыши отменяет ещё не показанную лупу: щелчок не
  // должен «натыкаться» на неё (ошибка 34e61b47, требование лупe не
  // показываться по нажатию). Document-level слушатель нажатия держит только
  // компонент `lib/ui` (сторож guard-ui-popover) — берём его `watchOutsideTap`
  // с предикатом «ничего не удерживается», т.е. на каждое нажатие.
  watchOutsideTap(
    () => false,
    () => zoomScheduler.cancel(),
  );

  document.addEventListener('mousemove', (event) => {
    mouseX = event.clientX;
    mouseY = event.clientY;
    if (current === null) return;
    if (!event.ctrlKey) {
      hide();
      return;
    }
    place();
  });

  // Any scroll moves the anchored picture away from its icon — close it.
  document.addEventListener(
    'scroll',
    () => {
      zoomScheduler.cancel();
      hide();
    },
    true,
  );
  window.addEventListener('blur', () => {
    zoomScheduler.cancel();
    hide();
  });
}
