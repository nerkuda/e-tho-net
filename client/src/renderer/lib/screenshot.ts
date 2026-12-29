/**
 * Снимок окна приложения (скриншот) — глобальная команда `app.screenshot`
 * (задача 9ad1ea8d, решения заказчика 28.12.2026 — хроно `2ce7ce2c`,
 * `c968a91b`; спека «Спека (волна 26)»; требования a67559cb, 81e1bff8;
 * ADR 648922f3-c73c-47ce-b526-983e77b33772).
 *
 * **Что делает.** Снимает всё окно Electron (`capturePage`), докладывает
 * логотип ETN в левый нижний угол (`composeScreenshotWithLogo`), кладёт снимок
 * в буфер обмена (`writeClipboardImage`) и предлагает сохранение PNG
 * (`saveBinaryFile` с именем `etn-screenshot-YYYYMMDD-HHmmss.png`). Целиком на
 * клиенте, без обращений к серверу. Логотип ставится всегда (запрет ADR):
 * если композиция не удалась, копирования и сохранения нет — только
 * уведомление об ошибке снимка.
 *
 * **Где доступна.** Глобальное действие реестра (класс `navigation`): меню
 * «Мыслесеть» рабочего стола, палитра команд `Ctrl+F1` и сочетание `Ctrl+F3`
 * на любом экране, включая экран выбора сети. Модальность — общее правило
 * диспетчера (`keymap.ts`, `globalBlockPredicate`): при открытом модальном
 * диалоге команда молчит; своих проверок модуль не добавляет. Немодальные
 * слои (меню, поповеры, палитра, подсказки) снимаются «как есть» — решение
 * заказчика.
 *
 * **Single-flight и запись ролика.** Пока идёт снимок (`inFlight`), повторный
 * вызов — no-op без уведомлений и диалога. Пока таймлапс пишет ролик или
 * сохраняет его (`timelapseExportActive`, решение заказчика), команда
 * недоступна; после завершения — снова доступна.
 *
 * **Уведомления** — общий `lib/notice.ts`: ошибки видны тостом на любом
 * экране, успех (`success`) идёт в статусную строку рабочего стола (вне
 * workspace ждёт монтирования — осознанное поведение).
 */

import { errText } from './dom.js';
import { etn } from './etn.js';
import { t } from './i18n.js';
import { saveBinaryResultFailure, screenshotDialogLabels } from './main-failure.js';
import { notice } from './notice.js';
import { dataUrlToBase64, suggestExportFilename } from './timelapse/export.js';
import { composeScreenshotWithLogo } from './timelapse/export-canvas.js';
import { dayClock } from './today.js';
import { timelapseExportActive } from '../screens/timelapse/timelapse.js';

/** Хуки сценария скриншота — тестовые подмены боевых зависимостей. */
export interface ScreenshotExportHooks {
  /** Композиция логотипа ETN; по умолчанию `composeScreenshotWithLogo`. */
  compose?: (pageDataUrl: string) => Promise<string | null>;
  /** Уведомление пользователя; по умолчанию `notice`. */
  notify?: (message: string, kind: 'success' | 'error') => void;
  /** Экран ещё жив после `await`; по умолчанию — жив. */
  isAlive?: () => boolean;
}

/**
 * Сценарий скриншота окна (de752e56, требования a67559cb, 81e1bff8):
 * снимок страницы `capturePage` → логотип ETN в левом нижнем углу →
 * `writeClipboardImage` (буфер обмена) → `saveBinaryFile` (диалог сохранения
 * PNG). Целиком на клиенте, без обращений к серверу.
 *
 * Логотип ставится всегда (запрет ADR `648922f3`): если композиция не
 * удалась (`compose` вернул `null`), копирования и сохранения нет — только
 * уведомление об ошибке снимка.
 */
export async function runScreenshotExport(hooks: ScreenshotExportHooks = {}): Promise<void> {
  const notify = hooks.notify ?? notice;
  const notifyError = (message: string): void => notify(message, 'error');
  const notifySuccess = (message: string): void => notify(message, 'success');
  const isAlive = hooks.isAlive ?? (() => true);

  const capture = await etn.system.capturePage();
  if (!isAlive()) return;
  if (capture.status !== 'ok') {
    notifyError(t('screenshot.captureFailed'));
    return;
  }
  const composed =
    hooks.compose !== undefined
      ? await hooks.compose(capture.dataUrl)
      : await composeScreenshotWithLogo(capture.dataUrl);
  if (!isAlive()) return;
  if (composed === null) {
    notifyError(t('screenshot.captureFailed'));
    return;
  }
  const dataUrl = composed;
  const dataBase64 = dataUrlToBase64(dataUrl);
  if (dataBase64 === null) {
    notifyError(t('screenshot.captureFailed'));
    return;
  }
  const clipped = await etn.system.writeClipboardImage(dataUrl);
  if (!isAlive()) return;
  if (clipped.status === 'ok') notifySuccess(t('screenshot.copied'));
  else notifyError(t('screenshot.clipboardFailed'));
  const saved = await etn.system.saveBinaryFile({
    suggestedFilename: suggestExportFilename('screenshot', 'png', dayClock.nowMs()),
    dataBase64,
    extensions: ['png'],
    labels: screenshotDialogLabels(),
  });
  if (!isAlive()) return;
  if (saved.status === 'cancelled') return;
  const failure = saveBinaryResultFailure(saved);
  if (failure !== null) notifyError(t('screenshot.saveFailed', failure));
  else if (saved.status === 'saved') {
    notifySuccess(t('screenshot.saved', saved.saved_path));
  }
}

/** Идёт ли сейчас снимок окна (single-flight latch). */
let inFlight = false;

/**
 * Доступна ли команда скриншота: не идёт снимок и таймлапс не пишет/не
 * сохраняет ролик. Используется в `enabled` действия `app.screenshot`, в
 * `disabled` пункта меню и через `isActionAvailable` — в палитре.
 */
export function screenshotCommandAvailable(): boolean {
  return !inFlight && !timelapseExportActive();
}

/**
 * Запуск снимка окна. Синхронно, до первого `await`, занимает latch: пока
 * снимок идёт, повторный вызов возвращает `false` (no-op, без уведомлений и
 * диалога). Ошибка сценария — тост «Не удалось сохранить файл: …».
 */
export function takeWindowScreenshot(): boolean {
  if (inFlight || !screenshotCommandAvailable()) return false;
  inFlight = true;
  void (async () => {
    try {
      await runScreenshotExport();
    } catch (err) {
      notice(t('screenshot.saveFailed', errText(err)), 'error');
    } finally {
      inFlight = false;
    }
  })();
  return true;
}
