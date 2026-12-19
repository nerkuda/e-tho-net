/**
 * Renderer entry point (phase H).
 *
 * Mounts the screen root, wires global keyboard shortcuts and boots the
 * application controller (`app.ts`). All network access goes through the
 * preload `window.etn` bridge — the renderer never touches the wire itself.
 */

import { boot, initKeyboard } from './app.js';
import { initDrafts } from './drafts.js';
import { initDateChipMenu } from './editor/date-chip-menu.js';
// Тестовый шов GUI-стенда (задача c81342e0): действие реестра без сочетания.
// Регистрация ниже обёрнута в `MODE === 'test'`; в production-сборке ветка
// статически ложна, объявление не используется и вырезается сборщиком.
import { defineActions } from './lib/action-registry.js';
import { PROBE_CHORDLESS_ACTION } from './lib/chordless-probe-action.js';
import { startDeepLinks } from './editor/deep-link-handler.js';
import { initExternalLinkNavigation } from './editor/external-link.js';
import { initWikiLinkNavigation } from './editor/wiki-link.js';
import { div, el } from './lib/dom.js';
import { initEtnimgLinkNavigation } from './lib/etnimg-link.js';
import { initHoverPreview } from './lib/hover-preview.js';
import { initImageZoom } from './lib/image-zoom.js';
// Демо-стенд row-reorder (0.14.1, задача 223f7d50): активен только по хэшу
// `#row-reorder-demo`, в обычной работе приложения инертен.
import { installRowReorderDemo } from './lib/row-reorder-demo.js';
// Дизайн-система: регистрация вендорских Web Components (Web Awesome Core,
// MIT) и маппинг токенов ETN → --wa-* (задача 95dd50b9).
import './lib/ui/index.js';
import { initScreens } from './screens/screens.js';
import { t } from './lib/i18n.js';

const appRoot = document.querySelector('#app');
if (!(appRoot instanceof HTMLElement)) {
  throw new Error('Renderer root element #app not found in index.html');
}

initScreens(appRoot);
// Действие без сочетания для GUI-стенда (задача c81342e0): регистрируется ДО
// `initKeyboard`, чтобы контекст успел создать привязку с пустым набором, а
// палитра увидела запись. В production-сборке ветка статически ложна.
if (import.meta.env.MODE === 'test') defineActions([PROBE_CHORDLESS_ACTION]);
initKeyboard();
installRowReorderDemo();
initDrafts();
initImageZoom();
initHoverPreview();
initWikiLinkNavigation();
// Контекстное меню date-чипов (0.16.1, элемент c85ca40d): «Открыть день»,
// «Изменить дату», перенос строки задачи единым сдвигом.
initDateChipMenu();
// etnimg:// attachment links in comment view mode (карточка ETN 33379769).
initEtnimgLinkNavigation();
// External http(s)/mailto links in view mode (ошибка 37458cbc): open in the
// system browser instead of navigating the ETN window.
initExternalLinkNavigation();

// Подписка на deep-link и ack главному процессу — внутри startDeepLinks:
// ack уходит только после boot() (ошибка d8b81425).
void startDeepLinks(boot).catch((err: unknown) => {
  // Catastrophic boot failure (local DB unavailable) — render a static message.
  const fallback = div('screen screen-onboarding');
  const card = div('card onboarding-card');
  card.append(el('h1', 'onboarding-title', 'ETN'));
  card.append(
    el(
      'p',
      'onboarding-error',
      err instanceof Error ? err.message : t('main.notSucceededZapustitPrilozhenie'),
    ),
  );
  fallback.append(card);
  appRoot.replaceChildren(fallback);
});
