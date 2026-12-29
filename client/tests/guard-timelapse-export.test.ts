/**
 * Сторож экспорта таймлапса (задача de752e56, требования a67559cb, 81e1bff8,
 * 7579ae3e, 0f425dca, 65e4d452, 310a577c, 1f905f29; ADR
 * 648922f3-c73c-47ce-b526-983e77b33772).
 *
 * Правила (каждое — извлечённый чистый детектор, реальные источники читаются
 * напрямую):
 *  1. Чистая логика экспорта `lib/timelapse/export.ts` не обращается к DOM,
 *     canvas/записи, Electron или сети — только расчёты.
 *  2. Модули экспортного конвейера (`export.ts`, `export-canvas.ts`,
 *     `export-recorder.ts`) не обращаются к серверу и сети: экспорт целиком
 *     локальный (требование 1f905f29).
 *  3. Константы требований: 30 кадров/с, качества 720p/1080p/4k (720/1080/
 *     2160), порядок форматов записи — сначала WebM (VP9 → VP8 → generic),
 *     затем MP4 (H.264) запасным (ревизия 28.12.2026, ошибка e6f58d8f),
 *     пропорции логотипа ETN.
 *  4. Три новых IPC-канала (`system.capturePage`, `system.writeClipboardImage`,
 *     `system.saveBinaryFile`) есть во всех трёх слоях: контракт `EtnApi`,
 *     preload (`invoke`) и обработчики main; контракт описывает типы
 *     результатов и запрос диалога с подписями `DialogLabels`.
 *  5. Новые модули main (`clipboard-write.ts`, `export-io.ts`) и обработчики
 *     `handlers.ts` держат запись изображения в буфер (`clipboard.writeImage`),
 *     снимок `capturePage`, `showSaveDialog` + `writeFileSync` и кодовые
 *     отказы без пользовательского текста.
 *  6. Композитор (`export-canvas.ts`), рекордер (`export-recorder.ts`) и
 *     движок (`engine.ts`) дают кадр ролика: логотип ETN, `captureStream(30)`,
 *     `MediaRecorder`, снимок `exportSnapshot` с облачками и полотном.
 *  7. Экран таймлапса ведёт запись ролика (`startTimelapseRecording`),
 *     сбрасывает переключатель записи (`recordArmed`) и держит «Старт» на
 *     «сегодня» (310a577c). Ревизия 6 (B2): верхняя кнопка «Запись» с
 *     текстом убрана — переключатель записи с иконкой видеокамеры живёт у
 *     полосы времени (его разметку и стили держит сторож
 *     `guard-timelapse-time-strip`). Волна 26 (задача 9ad1ea8d): кнопка
 *     «Скриншот» и панельная команда `timelapse.screenshot` убраны, снимок
 *     окна перенесён в `lib/screenshot.ts` — отдельная линия
 *     `SCREENSHOT_EXPORT_CHECKS` (глобальная команда `app.screenshot`); экран
 *     отдаёт наружу `timelapseExportActive` (`isExportActive`). Предзагрузка
 *     логотипа ETN на монтировании (`ensureLogoLoaded`) держит логотип в
 *     первом кадре ролика (блокер верификатора — предзагрузка возвращена).
 *  8. Ключи экспорта (кнопки, диалоги, уведомления, `mainFailure.invalidData`)
 *     есть во всех трёх словарях (`ru.ts`, `en.ts`, `zh.ts`).
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции (`pureModuleViolations`,
 * `offlineViolations`, `requirementCheckViolations`, `localeKeyViolations`,
 * `ipcChannelViolations`, `assertionCountViolations`, `caseLineViolations`,
 * `positiveCheckViolations`). Таблица `SELF_CHECK_CASES` содержит кейсы
 * «должно краснить» и «должно быть чисто» на каждую ветку каждой функции —
 * по одному ассерту на кейс; кейсы и линия имён `SELF_CHECK_BASELINE`
 * сверяются двусторонне (`caseLineViolations`), три стороны сверки разведены
 * по отдельным кейсам. `assert` обёрнут Proxy-счётчиком
 * `selfCheckAssertions`, и на каждый кейс требуется ровно одна проверка
 * (`assertionCountViolations`, фикстурные кейсы «нулевое число — красный» и
 * «две проверки — красный»). У каждой линии включения по данным
 * (`EXPORT_REQUIREMENT_CONSTANTS`, `EXPORT_OFFLINE_MODULES`, `IPC_CHANNELS`,
 * `CONTRACT_CHECKS`, `CLIPBOARD_WRITE_CHECKS`, `EXPORT_IO_CHECKS`,
 * `HANDLERS_EXPORT_CHECKS`, `CANVAS_CHECKS`, `RECORDER_CHECKS`,
 * `ENGINE_EXPORT_CHECKS`, `SCREEN_EXPORT_CHECKS`, `SCREENSHOT_EXPORT_CHECKS`,
 * `CSS_CHECKS`, `EXPORT_LOCALE_FILES`, `EXPORT_LOCALE_KEYS`, `SELF_CHECK_BASELINE`)
 * есть кейс «линия пуста — красный»; `assertNonEmptyLines` проверяет
 * непустоту всех линий отдельно. Позитивы-мета `GUARD_POSITIVE_CHECKS`
 * (таблица `GUARD_POSITIVE_BASELINE`) удерживают счётчик, цикл самопроверки,
 * каждый логический `it` и якорную сверку в первом и последнем `it`; снятие
 * любого из них краснит прогон. Реальные проверки читают файлы напрямую
 * (`directRead`) и сверяют с общим чтением (`source`) на равенство. Якорный
 * блок `self-source-anchors` (`selfSourceAnchorSuite`) держит полный текст
 * каждого `it(...)` и скелет файла вне `it`; пара взаимных якорных `it` — из
 * помощника `selfSourceAnchorSuite`.
 *
 * Границы самопроверки (записаны точно):
 *  1. Одновременное удаление строки линии и строки данных/кейса одной пары
 *     неотличимо от «так и было» — граница только для пары «кейс + строка
 *     линии» (для остальных линий по данным строка и проверка пустоты
 *     удерживаются ещё и якорем скелета/позитивами).
 *  2. Снятие якорного блока целиком или обоих якорных `it` при целых
 *     константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- client`, `guard-anchors-fresh.test.ts`),
 *     а не самим сторожем.
 *  3. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  4. `fs.statSync`-сверка в `selfSourceAnchorSuite` сравнивает длину, а не
 *     содержимое: подмена чтения собственного файла копией-фикстурой той же
 *     длины ею не ловится.
 *  5. Сторож статический: реальную запись видео, содержимое буфера обмена и
 *     качество кадра он не проверяет — это делают юниты
 *     `lib-timelapse-export.test.ts`, `clipboard-write.test.ts`,
 *     `export-io.test.ts`, `timelapse-export-ipc.test.ts` и стенд.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { selfSourceAnchorSuite } from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить ровно одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ROOT = path.join(CLIENT_ROOT, 'src');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = fileURLToPath(import.meta.url);

/** Общее чтение исходника клиента (относительный путь от `src`). */
function source(rel: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, ...rel.split('/')), 'utf8');
}

/**
 * Независимое прямое чтение реального файла — сверяется с {@link source}.
 * Собрано намеренно другим способом (свой путь, без общей константы и
 * хелпера), чтобы подмена {@link source} не меняла обе стороны сверки.
 */
function directRead(rel: string): string {
  return fs.readFileSync(`${CLIENT_ROOT}/src/${rel}`, 'utf8');
}

interface RequirementCheck {
  /** Имя проверяемой конструкции (для сообщения нарушения). */
  name: string;
  /** Обязательный шаблон в исходнике. */
  pattern: RegExp;
  /** Причина нарушения, если шаблон не найден. */
  reason: string;
}

interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

interface IpcChannelCheck {
  method: string;
  contract: RegExp;
  preload: RegExp;
  handler: RegExp;
}

// ---------------------------------------------------------------------------
// Линии включения по данным
// ---------------------------------------------------------------------------

/** Константы требований экспорта в `lib/timelapse/export.ts`. */
const EXPORT_REQUIREMENT_CONSTANTS: readonly RequirementCheck[] = [
  {
    name: 'RECORDING_FPS',
    pattern: /export const RECORDING_FPS = 30;/,
    reason: 'ролик записывается с частотой 30 кадров/с (0f425dca)',
  },
  {
    name: 'RECORDING_FRAME_INTERVAL_MS',
    pattern: /export const RECORDING_FRAME_INTERVAL_MS = 1000 \/ RECORDING_FPS;/,
    reason: 'шаг кадра записи вычисляется из 30 fps',
  },
  {
    name: 'RECORDING_MAX_CATCHUP_FRAMES',
    pattern: /export const RECORDING_MAX_CATCHUP_FRAMES = 3;/,
    reason: 'отставание записи догоняется не больше чем тремя кадрами за тик',
  },
  {
    name: 'VIDEO_QUALITY_HEIGHTS',
    pattern:
      /export const VIDEO_QUALITY_HEIGHTS[^=]*=\s*\{\s*'720p': 720,\s*'1080p': 1080,\s*'4k': 2160,\s*\};/s,
    reason: 'качество ролика из настроек: 720p / Full HD / 4K (65e4d452)',
  },
  {
    name: 'RECORDING_FORMAT_CANDIDATES: WebM VP9 первым',
    pattern:
      /export const RECORDING_FORMAT_CANDIDATES[^=]*=\s*\[\s*\{\s*mimeType: 'video\/webm;codecs=vp9',\s*extension: 'webm',?\s*\},\s*\{\s*mimeType: 'video\/webm;codecs=vp8'/s,
    reason:
      'первый кандидат формата — WebM VP9, сразу за ним VP8 (ревизия 28.12.2026, ошибка e6f58d8f, ADR экспорта)',
  },
  {
    name: 'RECORDING_FORMAT_CANDIDATES: WebM VP9/VP8/generic подряд',
    pattern:
      /mimeType: 'video\/webm;codecs=vp9',\s*extension: 'webm',?\s*\},\s*\{\s*mimeType: 'video\/webm;codecs=vp8',\s*extension: 'webm',?\s*\},\s*\{\s*mimeType: 'video\/webm',\s*extension: 'webm'/,
    reason:
      'форматы WebM идут подряд, без чужих кандидатов, в порядке VP9 → VP8 → generic (ревизия 28.12.2026, e6f58d8f)',
  },
  {
    name: 'RECORDING_FORMAT_CANDIDATES: MP4 (H.264) запасным после WebM',
    pattern:
      /mimeType: 'video\/webm;codecs=vp8',\s*extension: 'webm',?\s*\},\s*\{\s*mimeType: 'video\/webm',\s*extension: 'webm',?\s*\},\s*\{\s*mimeType: 'video\/mp4;codecs=avc1\.42E01E',\s*extension: 'mp4'/,
    reason: 'MP4 (H.264) — запасной путь сборки без WebM, сразу после generic WebM (ревизия 28.12.2026, e6f58d8f)',
  },
  {
    name: 'LOGO_ASPECT_RATIO',
    pattern: /export const LOGO_ASPECT_RATIO = 1015 \/ 536;/,
    reason: 'пропорция логотипа ETN — viewBox 1015×536 приложения (1f905f29)',
  },
  {
    name: 'LOGO_HEIGHT_RATIO',
    pattern: /export const LOGO_HEIGHT_RATIO = 0\.07;/,
    reason: 'высота логотипа ETN — 7 % высоты кадра',
  },
  {
    name: 'LOGO_MARGIN_RATIO',
    pattern: /export const LOGO_MARGIN_RATIO = 0\.025;/,
    reason: 'отступ логотипа ETN — 2,5 % меньшей стороны кадра',
  },
];

/** Модули конвейера экспорта, обязанные быть офлайн (1f905f29). */
const EXPORT_OFFLINE_MODULES: readonly string[] = [
  'renderer/lib/timelapse/export.ts',
  'renderer/lib/timelapse/export-canvas.ts',
  'renderer/lib/timelapse/export-recorder.ts',
];

/** Новые IPC-каналы экспорта: контракт ↔ preload ↔ обработчики main. */
const IPC_CHANNELS: readonly IpcChannelCheck[] = [
  {
    method: 'system.capturePage',
    contract: /capturePage\(\):\s*Promise<CapturePageResult>;/,
    preload: /capturePage:\s*\(\)\s*=>\s*invoke\('system\.capturePage'\)/,
    handler: /'system\.capturePage',/,
  },
  {
    method: 'system.writeClipboardImage',
    contract: /writeClipboardImage\(pngDataUrl:\s*string\):\s*Promise<ClipboardImageWriteResult>;/,
    preload:
      /writeClipboardImage:\s*\(pngDataUrl:\s*string\)\s*=>\s*invoke\('system\.writeClipboardImage',\s*pngDataUrl\)/,
    handler: /'system\.writeClipboardImage',/,
  },
  {
    method: 'system.saveBinaryFile',
    contract: /saveBinaryFile\(request:\s*SaveBinaryFileRequest\):\s*Promise<SaveBinaryFileResult>;/,
    preload:
      /saveBinaryFile:\s*\(request:\s*SaveBinaryFileRequest\)\s*=>\s*invoke\('system\.saveBinaryFile',\s*request\)/,
    handler: /'system\.saveBinaryFile',/,
  },
];

/** Типы контракта экспорта (кодовые результаты и подписи диалога). */
const CONTRACT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'CapturePageResult',
    pattern: /export type CapturePageResult\s*=/,
    reason: 'снимок страницы возвращает PNG data-URL и размеры или код capture_failed',
  },
  {
    name: 'ClipboardImageWriteResult',
    pattern: /export type ClipboardImageWriteResult\s*=/,
    reason: 'запись изображения в буфер возвращает размеры или код причины',
  },
  {
    name: 'SaveBinaryFileRequest',
    pattern: /export interface SaveBinaryFileRequest\s*\{/,
    reason: 'запрос сохранения бинарного файла — новый контракт поверх showSaveDialog',
  },
  {
    name: 'SaveBinaryFileRequest.labels',
    pattern: /labels:\s*DialogLabels;/,
    reason: 'подписи диалога ОС приходят из рендерера (граница процессов)',
  },
  {
    name: 'SaveBinaryFileResult',
    pattern: /export type SaveBinaryFileResult\s*=/,
    reason: 'результат сохранения бинарного файла — saved/cancelled/error кодом',
  },
];

/** Модуль записи изображения в буфер (main). */
const CLIPBOARD_WRITE_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'PNG_DATA_URL_PREFIX',
    pattern: /export const PNG_DATA_URL_PREFIX = 'data:image\/png;base64,';/,
    reason: 'канал принимает только PNG data-URL',
  },
  {
    name: 'decodePngDataUrl',
    pattern: /export function decodePngDataUrl\(/,
    reason: 'строгая проверка PNG data-URL вынесена в чистую функцию',
  },
  {
    name: 'writeClipboardImage',
    pattern: /export function writeClipboardImage\(/,
    reason: 'запись изображения в буфер — инъектируемая чистая функция',
  },
  {
    name: 'clipboard.writeImage',
    pattern: /writer\.writeImage\(image\);/,
    reason: 'изображение пишется нативным clipboard.writeImage',
  },
  {
    name: 'PNG_SIGNATURE',
    pattern: /const PNG_SIGNATURE: readonly number\[\] = \[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a\];/,
    reason: 'сигнатура PNG проверяется до записи в буфер',
  },
];

/** Модуль снимка страницы и диалога сохранения (main). */
const EXPORT_IO_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'capturePageToDataUrl',
    pattern: /export async function capturePageToDataUrl\(/,
    reason: 'снимок страницы capturePage → PNG data-URL — чистая функция',
  },
  {
    name: 'source.capturePage',
    pattern: /await source\.capturePage\(\)/,
    reason: 'снимок берётся webContents.capturePage()',
  },
  {
    name: 'toPNG',
    pattern: /image\.toPNG\(\)/,
    reason: 'снимок отдаётся PNG в разрешении экрана',
  },
  {
    name: 'decodeBase64Payload',
    pattern: /export function decodeBase64Payload\(/,
    reason: 'байты файла декодируются из base64 строго',
  },
  {
    name: 'binarySaveDialogOptions',
    pattern: /export function binarySaveDialogOptions\(/,
    reason: 'опции showSaveDialog собираются из запроса и подписей рендерера',
  },
  {
    name: 'normalizeExtension',
    pattern: /export function normalizeExtension\(/,
    reason: 'расширения фильтра диалога нормализуются',
  },
];

/** Обработчики main: три новых канала и их ветки. */
const HANDLERS_EXPORT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'импорт clipboard-write',
    pattern: /import \{ decodePngDataUrl, writeClipboardImage \} from '\.\/clipboard-write\.js';/,
    reason: 'обработчик записи в буфер использует чистый модуль clipboard-write',
  },
  {
    name: 'импорт export-io',
    pattern:
      /import \{\s*binarySaveDialogOptions,\s*capturePageToDataUrl,\s*decodeBase64Payload,\s*\} from '\.\/export-io\.js';/s,
    reason: 'обработчики снимка и сохранения используют чистый модуль export-io',
  },
  {
    name: 'capturePageToDataUrl(win.webContents)',
    pattern: /capturePageToDataUrl\(win\.webContents\)/,
    reason: 'system.capturePage снимает webContents главного окна',
  },
  {
    name: 'showSaveDialog',
    pattern: /dialog\.showSaveDialog\(/,
    reason: 'диалог сохранения переиспользует showSaveDialog',
  },
  {
    name: 'writeFileSync',
    pattern: /writeFileSync\(save\.filePath, bytes\);/,
    reason: 'байты пишутся по выбранному пути',
  },
  {
    name: 'код saved',
    pattern: /status: 'saved',\s*saved_path: save\.filePath/,
    reason: 'успех возвращает saved_path',
  },
  {
    name: 'код cancelled',
    pattern: /status: 'cancelled'/,
    reason: 'отмена диалога возвращает cancelled',
  },
  {
    name: 'коды invalid_data/write_failed',
    pattern: /code: 'invalid_data'[\s\S]*?code: 'write_failed'/,
    reason: 'отказы сохранения бинарного файла — кодами (граница процессов)',
  },
  {
    name: 'коды invalid_image/clipboard_unavailable',
    pattern: /code: 'invalid_image'[\s\S]*?code: 'clipboard_unavailable'/,
    reason: 'отказы записи в буфер — кодами (граница процессов)',
  },
  {
    name: 'capture_failed',
    pattern: /code: 'capture_failed'/,
    reason: 'отказ снимка страницы — код capture_failed',
  },
];

/** Композитор кадра ролика и скриншота. */
const CANVAS_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'LOGO_SRC',
    pattern: /export const LOGO_SRC = '\.\/logo\.svg';/,
    reason: 'логотип ETN берётся из логотипа приложения (1f905f29)',
  },
  {
    name: 'drawRecordingFrame',
    pattern: /export function drawRecordingFrame\(/,
    reason: 'кадр ролика собирается 2D-композитором',
  },
  {
    name: 'composeScreenshotWithLogo',
    pattern: /export async function composeScreenshotWithLogo\(/,
    reason: 'скриншот докладывает логотип ETN в левом нижнем углу',
  },
  {
    name: 'ensureLogoLoaded',
    pattern: /export function ensureLogoLoaded\(/,
    reason: 'логотип грузится в растровый кэш заранее',
  },
  {
    name: 'isCanvasSafeImageSrc',
    pattern: /export function isCanvasSafeImageSrc\(/,
    reason: 'на canvas рисуются только data:/blob:-картинки',
  },
  {
    name: 'logoOverlayRect',
    pattern: /logoOverlayRect\(/,
    reason: 'место логотипа считается чистой функцией',
  },
  {
    name: 'drawImage(logo',
    pattern: /ctx\.drawImage\(logo,/,
    reason: 'логотип рисуется на кадре',
  },
  {
    name: 'wrapTitleLines',
    pattern: /wrapTitleLines\(/,
    reason: 'название облачка переносится по строкам как в DOM',
  },
  {
    name: 'parseBoxShadow',
    pattern: /parseBoxShadow\(/,
    reason: 'тень DOM-облачка переносится на canvas',
  },
  {
    name: 'полуоси эллипса из cloudEllipseRadii',
    pattern: /cloudEllipseRadii\(cloud\.width, cloud\.height\)/,
    reason: 'форма эллипса считается чистой функцией export.ts (без дублирования)',
  },
  {
    name: 'эллипс облачка мысли',
    pattern: /ctx\.ellipse\(cx, cy, rx, ry, 0, 0, Math\.PI \* 2\)/,
    reason: 'мысль на кадре ролика — эллипс, как DOM-эллипс (ревизия 24bd993c)',
  },
  {
    name: 'имя над эллипсом',
    pattern: /cloudTitleOrigin\(cloud, t\)/,
    reason: 'имя мысли позиционируется от геометрии эллипса (над ним)',
  },
];

/** Записывающий слой: canvas.captureStream(30) + MediaRecorder. */
const RECORDER_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'MediaRecorder',
    pattern: /new MediaRecorder\(stream,/,
    reason: 'ролик пишется MediaRecorder в выбранном сборкой формате',
  },
  {
    name: 'captureStream(RECORDING_FPS)',
    pattern: /canvas\.captureStream\(RECORDING_FPS\)/,
    reason: 'поток кадров идёт с частотой 30 fps (0f425dca)',
  },
  {
    name: 'chooseRecordingFormat',
    pattern: /chooseRecordingFormat\(\(mime\) => MediaRecorder\.isTypeSupported\(mime\)\)/,
    reason:
      'формат выбирается по фактической поддержке сборки (WebM/VP9 → MP4/H.264, ревизия 28.12.2026)',
  },
  {
    name: 'engine.exportSnapshot()',
    pattern: /options\.engine\.exportSnapshot\(\)/,
    reason: 'кадр ролика берётся снимком движка',
  },
  {
    name: 'drawRecordingFrame',
    pattern: /drawRecordingFrame\(ctx,/,
    reason: 'кадр рисуется композитором',
  },
  {
    name: 'recordFrameTick',
    pattern: /recordFrameTick\(/,
    reason: 'тайминг 30 fps идёт через аккумулятор',
  },
  {
    name: 'VIDEO_BITRATES',
    pattern: /videoBitsPerSecond: VIDEO_BITRATES\[options\.quality\]/,
    reason: 'битрейт берётся по качеству из настроек (65e4d452)',
  },
  {
    name: 'ensureLogoLoaded из общего растрового кэша',
    pattern: /import \{ drawRecordingFrame, ensureLogoLoaded \} from '\.\/export-canvas\.js';/,
    reason:
      'рекордер стартует загрузку логотипа в общий кэш композитора; готовность к первому кадру обеспечивает предзагрузка на монтировании вида (SCREEN_EXPORT_CHECKS)',
  },
];

/** Движок: снимок холста и DOM-облачков для ролика. */
const ENGINE_EXPORT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'exportSnapshot в интерфейсе',
    pattern: /exportSnapshot\(\): ExportFrameSnapshot \| null;/,
    reason: 'движок отдаёт снимок кадра для композитора',
  },
  {
    name: 'exportSnapshot реализация',
    pattern: /exportSnapshot\(\) \{/,
    reason: 'снимок кадра реализован в движке',
  },
  {
    name: 'graph2ScreenCoords',
    pattern: /graph\.graph2ScreenCoords\(x, y\)/,
    reason: 'центры облачков пересчитываются в экранные координаты (force-graph)',
  },
  {
    name: 'buildExportClouds',
    pattern: /function buildExportClouds\(/,
    reason: 'облачка для canvas-композитора собираются из состояния узлов движка (ревизия 24.12.2026)',
  },
  {
    name: 'graphCanvas',
    pattern: /graphCanvas: canvasEl instanceof HTMLCanvasElement \? canvasEl : null/,
    reason: 'полотно Canvas 2D движка попадает в снимок кадра',
  },
  {
    name: 'readCanvasDotColor',
    pattern: /function readCanvasDotColor\(/,
    reason: 'цвет точечной сетки фона берётся из темы',
  },
];

/** Фасад иконок: сериализация значка в автономный SVG для растрового кэша. */
const ICON_RASTER_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'serializeIconForRaster',
    pattern: /export function serializeIconForRaster\(/,
    reason: 'сериализация значка для canvas-кэша живёт в фасаде lib/ui/icon.ts',
  },
  {
    name: 'xmlns из SVG_NS фасада',
    pattern: /clone\.setAttribute\('xmlns', SVG_NS\);/,
    reason: 'автономный SVG получает пространство имён фасада',
  },
];

/** Экран таймлапса: запись ролика и сброс переключателя (без кнопки скриншота — волна 26). */
const SCREEN_EXPORT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'верхняя кнопка «Запись» убрана',
    pattern: /^(?![\s\S]*timelapse-record-toggle)(?![\s\S]*timelapse\.record\.label)/,
    reason: 'ревизия 6 (B2): верхняя кнопка «Запись» с текстом убрана — переключатель у полосы',
  },
  {
    name: 'запись взводится переключателем у полосы',
    pattern: /recordArmed = pressed;/,
    reason: 'переключатель записи у полосы взводит запись до ближайшего «Старта» (ревизия 6)',
  },
  {
    name: 'волна 26: кнопка «Скриншот» и панельная команда убраны',
    pattern: /^(?![\s\S]*timelapse-screenshot-btn)(?![\s\S]*timelapse\.action\.screenshot)/,
    reason:
      'волна 26 (задача 9ad1ea8d): кнопки «Скриншот» в панели таймлапса и ключа timelapse.action.screenshot больше нет — снимок окна стал глобальной командой',
  },
  {
    name: 'etn.system.saveBinaryFile',
    pattern: /etn\.system\.saveBinaryFile\(\{/,
    reason: 'файл экспорта сохраняется через showSaveDialog-контракт',
  },
  {
    name: 'videoDialogLabels',
    pattern: /labels: videoDialogLabels\(\)/,
    reason: 'подписи диалога ролика — из рендерера',
  },
  {
    name: 'startTimelapseRecording',
    pattern: /startTimelapseRecording\(\{/,
    reason: 'запись ролика запускается рекордером',
  },
  {
    name: 'качество из настроек',
    pattern: /quality: saved\.quality/,
    reason: 'качество ролика берётся из настроек таймлапса (65e4d452)',
  },
  {
    name: 'запись со «Старта»',
    pattern: /if \(recordArmed\) startRecording\(\);/,
    reason: 'включённый переключатель записи запускает запись с ближайшего «Старта»',
  },
  {
    name: 'волна 26: предзагрузка логотипа на монтировании',
    pattern:
      /syncCurrentThought\(\);\s*\n(?:[ \t]*\/\/[^\n]*\n)*[ \t]*void ensureLogoLoaded\(\);\s*\n[ \t]*if \(engine\.available\) setTimelapsePlaybackDriver\(localDriver\);/,
    reason:
      'логотип ETN грузится заранее на монтировании вида — к первому кадру ролика растровый кэш готов (ADR 648922f3: ни одного кадра без логотипа; предзагрузка возвращена после потери в волне 26)',
  },
  {
    name: 'конец записи на остановке',
    pattern: /if \(recordingSession !== null\) void finishRecording\(true\);/,
    reason: 'запись завершается и предлагает сохранение при остановке/достижении «сегодня»',
  },
  {
    name: 'сброс переключателя',
    pattern: /recordArmed = false;/,
    reason: 'переключатель записи сбрасывается в любом исходе (7579ae3e)',
  },
  {
    name: 'имя файла ролика',
    pattern: /suggestExportFilename\('video', result\.extension, dayClock\.nowMs\(\)\)/,
    reason:
      'имя ролика — по фактическому расширению (mp4/webm); время — из общего источника «сегодня» (задача 8c67e1ef)',
  },
  {
    name: 'атрибуты стенда записи',
    pattern: /'data-timelapse-recording'/,
    reason: 'состояние записи доступно стенду',
  },
  {
    name: 'волна 26: атрибут стенда скриншота убран',
    pattern: /^(?![\s\S]*data-timelapse-screenshot-disabled)/,
    reason: 'доступность скриншота больше не относится к панели таймлапса — атрибут снят',
  },
  {
    name: 'волна 26: isExportActive в рукоятке экрана',
    pattern: /isExportActive: \(\) => recordingSession !== null \|\| exportBusy/,
    reason: 'скриншот недоступен при записи ролика или её финализации/сохранении (волна 26)',
  },
  {
    name: 'волна 26: timelapseExportActive экспортирована',
    pattern: /export function timelapseExportActive\(\): boolean \{\s*return activeScreen\?\.isExportActive\(\) \?\? false;\s*\}/,
    reason: 'состояние записи ролика читается глобальной командой скриншота (волна 26)',
  },
];

/** Модуль снимка окна `lib/screenshot.ts` (волна 26, задача 9ad1ea8d). */
const SCREENSHOT_EXPORT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'etn.system.capturePage',
    pattern: /etn\.system\.capturePage\(\)/,
    reason: 'скриншот — снимок страницы через новый канал',
  },
  {
    name: 'composeScreenshotWithLogo',
    pattern: /composeScreenshotWithLogo\(capture\.dataUrl\)/,
    reason: 'в скриншот докладывается логотип ETN',
  },
  {
    name: 'etn.system.writeClipboardImage',
    pattern: /etn\.system\.writeClipboardImage\(dataUrl\)/,
    reason: 'скриншот кладётся в буфер новым каналом записи изображения',
  },
  {
    name: 'отказ без логотипа ETN',
    pattern: /if \(composed === null\) \{\s*notifyError\(t\('screenshot\.captureFailed'\)\);\s*return;\s*\}/,
    reason: 'без логотипа ETN скриншот не копируется и не сохраняется (запрет ADR)',
  },
  {
    name: 'порядок буфер → диалог',
    pattern: /etn\.system\.writeClipboardImage\(dataUrl\)[\s\S]*etn\.system\.saveBinaryFile\(\{/,
    reason: 'буфер обмена заполняется до диалога сохранения (81e1bff8)',
  },
  {
    name: 'etn.system.saveBinaryFile',
    pattern: /etn\.system\.saveBinaryFile\(\{/,
    reason: 'файл экспорта сохраняется через showSaveDialog-контракт',
  },
  {
    name: 'screenshotDialogLabels',
    pattern: /labels: screenshotDialogLabels\(\)/,
    reason: 'подписи диалога скриншота — из рендерера',
  },
  {
    name: 'имя файла скриншота',
    pattern: /suggestExportFilename\('screenshot', 'png', dayClock\.nowMs\(\)\)/,
    reason:
      'имя PNG — etn-screenshot-* с меткой времени (время — из общего источника «сегодня», задача 8c67e1ef; волна 26)',
  },
  {
    name: 'ключи уведомлений скриншота',
    pattern:
      /t\('screenshot\.captureFailed'\)[\s\S]*t\('screenshot\.copied'\)[\s\S]*t\('screenshot\.clipboardFailed'\)[\s\S]*t\('screenshot\.saveFailed'[\s\S]*t\('screenshot\.saved'/,
    reason: 'нейтральные тексты ошибок и успеха без «таймлапса» — из словаря (волна 26)',
  },
  {
    name: 'single-flight latch',
    pattern: /let inFlight = false;[\s\S]*!inFlight && !timelapseExportActive\(\)/,
    reason:
      'пока снимок идёт — повторный вызов no-op; при записи ролика таймлапса команда недоступна (волна 26)',
  },
  {
    name: 'экспорт takeWindowScreenshot',
    pattern: /export function takeWindowScreenshot\(\): boolean \{/,
    reason: 'синхронный запуск занимает latch до первого await (волна 26)',
  },
  {
    name: 'timelapseExportActive из timelapse.ts',
    pattern: /import \{ timelapseExportActive \} from '\.\.\/screens\/timelapse\/timelapse\.js';/,
    reason: 'недоступность при записи ролика — по состоянию экрана таймлапса (волна 26)',
  },
];

/** Стили записи: верхний тумблер удалён, переключатель записи — у полосы. */
const CSS_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'правило .timelapse-record-toggle удалено',
    pattern: /^(?![\s\S]*\.timelapse-record-toggle\b)/,
    reason: 'ревизия 6 (B2): верхняя кнопка «Запись» с текстом убрана из панели',
  },
  {
    name: 'правило .timestrip-record объявлено',
    pattern: /\.timestrip-record\s*\{/,
    reason: 'переключатель записи у полосы имеет правило в timelapse.css (ревизия 6)',
  },
];

/** Словари, в которых обязаны быть ключи экспорта. */
const EXPORT_LOCALE_FILES: readonly string[] = ['ru.ts', 'en.ts', 'zh.ts'];

/**
 * Ключи экспорта: ролик таймлапса (волна 5) и снимок окна (волна 26 —
 * нейтральные `screenshot.*`, меню и редактор сочетаний).
 */
const EXPORT_LOCALE_KEYS: readonly string[] = [
  'mainFailure.invalidData',
  'dialog.saveScreenshot.title',
  'dialog.saveScreenshot.filter',
  'dialog.saveVideo.title',
  'dialog.saveVideo.filter',
  'timelapse.record.label',
  'timelapse.record.toggle',
  'timelapse.export.saveFailed',
  'timelapse.export.saved',
  'timelapse.export.recordStartFailed',
  'timelapse.export.recordFailed',
  'screenshot.captureFailed',
  'screenshot.copied',
  'screenshot.clipboardFailed',
  'screenshot.saveFailed',
  'screenshot.saved',
  'action.app.screenshot',
  'netMenu.screenshot',
];

// ---------------------------------------------------------------------------
// Чистые детекторы
// ---------------------------------------------------------------------------

/** Код без комментариев: запреты проверяются по коду, а не по пояснениям. */
function stripCodeComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/**
 * Нарушения чистоты `lib/timelapse/export.ts`: модуль только считает и не
 * обращается к DOM, canvas/записи, Electron или сети. Ветки: пустой источник,
 * DOM, canvas/запись, Electron/сеть.
 */
function pureModuleViolations(sourceText: string): string[] {
  if (sourceText.trim() === '') {
    return ['модуль export.ts пуст — чистая логика не проверяется'];
  }
  const code = stripCodeComments(sourceText);
  const problems: string[] = [];
  if (/\b(document|window)\b/.test(code)) problems.push('export.ts обращается к DOM');
  if (/\b(MediaRecorder|captureStream|HTMLCanvasElement)\b/.test(code)) {
    problems.push('export.ts обращается к canvas/записи');
  }
  if (/\b(electron|ipcRenderer|fetch|XMLHttpRequest)\b/.test(code)) {
    problems.push('export.ts обращается к Electron или сети');
  }
  return problems;
}

/**
 * Нарушения офлайн-экспорта: модули конвейера не обращаются к серверу и сети
 * (1f905f29). Ветки: пустая линия модулей, модуль не прочитан, обращение к
 * сети/серверу.
 */
function offlineViolations(modules: ReadonlyMap<string, string>): string[] {
  if (modules.size === 0) {
    return ['линия EXPORT_OFFLINE_MODULES пуста — модули экспорта не проверяются'];
  }
  const problems: string[] = [];
  for (const [name, text] of modules) {
    if (text.trim() === '') {
      problems.push(`модуль ${name} не прочитан`);
      continue;
    }
    const code = stripCodeComments(text);
    if (/\betn\s*\./.test(code) || /\bfetch\s*\(/.test(code) || /XMLHttpRequest/.test(code)) {
      problems.push(`${name}: обращение к серверу/сети запрещено (1f905f29)`);
    }
  }
  return problems;
}

/**
 * Нарушения обязательных шаблонов исходника по линии `checks`: пустая линия,
 * отсутствие каждого шаблона. Сообщение — имя и причина из линии.
 */
function requirementCheckViolations(
  sourceText: string,
  checks: readonly RequirementCheck[],
  lineName: string,
): string[] {
  if (checks.length === 0) {
    return [`линия ${lineName} пуста — проверки не сокращаются до нуля`];
  }
  return checks
    .filter((check) => !check.pattern.test(sourceText))
    .map((check) => `${check.name}: ${check.reason}`);
}

/**
 * Нарушения ключей экспорта в словарях: пустые линии файлов/ключей,
 * нечитаемый словарь, отсутствие ключа. Ветки разведены по порядку.
 */
function localeKeyViolations(
  catalogs: ReadonlyMap<string, string>,
  files: readonly string[],
  keys: readonly string[],
): string[] {
  if (files.length === 0) {
    return ['линия EXPORT_LOCALE_FILES пуста — словари не проверяются'];
  }
  if (keys.length === 0) {
    return ['линия EXPORT_LOCALE_KEYS пуста — ключи не проверяются'];
  }
  const problems: string[] = [];
  for (const file of files) {
    const text = catalogs.get(file) ?? '';
    if (text === '') {
      problems.push(`словарь ${file} не прочитан`);
      continue;
    }
    for (const key of keys) {
      if (!text.includes(`'${key}':`)) problems.push(`locales/${file}: нет ключа '${key}'`);
    }
  }
  return problems;
}

/**
 * Паритет новых IPC-каналов: каждый канал есть в контракте, preload и
 * обработчиках main. Ветки: пустая линия каналов, нет в контракте, нет в
 * preload, нет в обработчиках.
 */
function ipcChannelViolations(
  channels: readonly IpcChannelCheck[],
  contractText: string,
  preloadText: string,
  handlersText: string,
): string[] {
  if (channels.length === 0) {
    return ['линия IPC_CHANNELS пуста — каналы экспорта не проверяются'];
  }
  const problems: string[] = [];
  for (const channel of channels) {
    if (!channel.contract.test(contractText)) {
      problems.push(`contract.ts: нет ${channel.method}`);
    }
    if (!channel.preload.test(preloadText)) {
      problems.push(`preload/index.ts: нет ${channel.method}`);
    }
    if (!channel.handler.test(handlersText)) {
      problems.push(`handlers.ts: нет ${channel.method}`);
    }
  }
  return problems;
}

/** Нарушения счётчика: кейс самопроверки обязан выполнить ровно одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  const count = after - before;
  if (count === 1) return [];
  if (count === 0) return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
  return [`кейс самопроверки «${caseName}» выполнил ${count} проверок вместо одной`];
}

/**
 * Двусторонняя сверка линии имён с таблицей: пустая линия, строка линии без
 * кейса, кейс вне линии. Стороны разведены фикстурными кейсами.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], sourceText: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(sourceText))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(EXPORT_REQUIREMENT_CONSTANTS.length > 0, 'линия EXPORT_REQUIREMENT_CONSTANTS пуста');
  assert.ok(EXPORT_OFFLINE_MODULES.length > 0, 'линия EXPORT_OFFLINE_MODULES пуста');
  assert.ok(IPC_CHANNELS.length > 0, 'линия IPC_CHANNELS пуста');
  assert.ok(CONTRACT_CHECKS.length > 0, 'линия CONTRACT_CHECKS пуста');
  assert.ok(CLIPBOARD_WRITE_CHECKS.length > 0, 'линия CLIPBOARD_WRITE_CHECKS пуста');
  assert.ok(EXPORT_IO_CHECKS.length > 0, 'линия EXPORT_IO_CHECKS пуста');
  assert.ok(HANDLERS_EXPORT_CHECKS.length > 0, 'линия HANDLERS_EXPORT_CHECKS пуста');
  assert.ok(CANVAS_CHECKS.length > 0, 'линия CANVAS_CHECKS пуста');
  assert.ok(RECORDER_CHECKS.length > 0, 'линия RECORDER_CHECKS пуста');
  assert.ok(ENGINE_EXPORT_CHECKS.length > 0, 'линия ENGINE_EXPORT_CHECKS пуста');
  assert.ok(ICON_RASTER_CHECKS.length > 0, 'линия ICON_RASTER_CHECKS пуста');
  assert.ok(SCREEN_EXPORT_CHECKS.length > 0, 'линия SCREEN_EXPORT_CHECKS пуста');
  assert.ok(SCREENSHOT_EXPORT_CHECKS.length > 0, 'линия SCREENSHOT_EXPORT_CHECKS пуста');
  assert.ok(CSS_CHECKS.length > 0, 'линия CSS_CHECKS пуста');
  assert.ok(EXPORT_LOCALE_FILES.length > 0, 'линия EXPORT_LOCALE_FILES пуста');
  assert.ok(EXPORT_LOCALE_KEYS.length > 0, 'линия EXPORT_LOCALE_KEYS пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

// ---------------------------------------------------------------------------
// Фикстуры и таблица самопроверки
// ---------------------------------------------------------------------------

const FIXTURE_CHANNEL: IpcChannelCheck = {
  method: 'system.demo',
  contract: /contractDemo/,
  preload: /preloadDemo/,
  handler: /handlerDemo/,
};

const FIXTURE_CHECKS: readonly RequirementCheck[] = [
  { name: 'ключ', pattern: /const KEY = 'ok';/, reason: 'ключ пропал' },
];

const FIXTURE_LOCALE_CLEAN = "'screenshot.copied': 'x',";

/**
 * Таблица самопроверки: кейсы «должно краснить» и «должно быть чисто» на
 * каждую ветку каждого детектора, счётчик и линию имён. Один ассерт на кейс;
 * имя кейса — в линии `SELF_CHECK_BASELINE`.
 */
const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'pureModuleViolations: пустой источник — красный',
    run: () =>
      assert.deepEqual(pureModuleViolations('   '), [
        'модуль export.ts пуст — чистая логика не проверяется',
      ]),
  },
  {
    name: 'pureModuleViolations: DOM — красный',
    run: () =>
      assert.deepEqual(pureModuleViolations('export const t = document.title;'), [
        'export.ts обращается к DOM',
      ]),
  },
  {
    name: 'pureModuleViolations: canvas/запись — красный',
    run: () =>
      assert.deepEqual(pureModuleViolations('const r = new MediaRecorder(stream);'), [
        'export.ts обращается к canvas/записи',
      ]),
  },
  {
    name: 'pureModuleViolations: Electron/сеть — красный',
    run: () =>
      assert.deepEqual(pureModuleViolations('fetch("/api");'), [
        'export.ts обращается к Electron или сети',
      ]),
  },
  {
    name: 'pureModuleViolations: чистая логика — чисто',
    run: () =>
      assert.deepEqual(pureModuleViolations('export const RECORDING_FPS = 30;'), []),
  },
  {
    name: 'offlineViolations: пустая линия модулей — красный',
    run: () =>
      assert.deepEqual(offlineViolations(new Map()), [
        'линия EXPORT_OFFLINE_MODULES пуста — модули экспорта не проверяются',
      ]),
  },
  {
    name: 'offlineViolations: модуль не прочитан — красный',
    run: () =>
      assert.deepEqual(offlineViolations(new Map([['a.ts', '   ']])), [
        'модуль a.ts не прочитан',
      ]),
  },
  {
    name: 'offlineViolations: обращение к etn — красный',
    run: () =>
      assert.deepEqual(offlineViolations(new Map([['a.ts', 'etn.rest.get();']])), [
        'a.ts: обращение к серверу/сети запрещено (1f905f29)',
      ]),
  },
  {
    name: 'offlineViolations: fetch — красный',
    run: () =>
      assert.deepEqual(offlineViolations(new Map([['a.ts', 'fetch("/x");']])), [
        'a.ts: обращение к серверу/сети запрещено (1f905f29)',
      ]),
  },
  {
    name: 'offlineViolations: офлайн-модуль — чисто',
    run: () =>
      assert.deepEqual(offlineViolations(new Map([['a.ts', 'export const x = 1;']])), []),
  },
  {
    name: 'requirementCheckViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(requirementCheckViolations('', [], 'CHECKS'), [
        'линия CHECKS пуста — проверки не сокращаются до нуля',
      ]),
  },
  {
    name: 'requirementCheckViolations: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(requirementCheckViolations('// пусто', FIXTURE_CHECKS, 'CHECKS'), [
        'ключ: ключ пропал',
      ]),
  },
  {
    name: 'requirementCheckViolations: шаблон найден — чисто',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations("const KEY = 'ok';", FIXTURE_CHECKS, 'CHECKS'),
        [],
      ),
  },
  {
    name: 'localeKeyViolations: пустая линия файлов — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map(), [], ['k']), [
        'линия EXPORT_LOCALE_FILES пуста — словари не проверяются',
      ]),
  },
  {
    name: 'localeKeyViolations: пустая линия ключей — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map(), ['ru.ts'], []), [
        'линия EXPORT_LOCALE_KEYS пуста — ключи не проверяются',
      ]),
  },
  {
    name: 'localeKeyViolations: словарь не прочитан — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map([['ru.ts', '']]), ['ru.ts'], ['k']), [
        'словарь ru.ts не прочитан',
      ]),
  },
  {
    name: 'localeKeyViolations: ключа нет в словаре — красный',
    run: () =>
      assert.deepEqual(
        localeKeyViolations(new Map([['ru.ts', FIXTURE_LOCALE_CLEAN]]), ['ru.ts'], ['k']),
        ["locales/ru.ts: нет ключа 'k'"],
      ),
  },
  {
    name: 'localeKeyViolations: ключи на месте — чисто',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map([['ru.ts', "'k': 'x',"]]), ['ru.ts'], ['k']), []),
  },
  {
    name: 'ipcChannelViolations: пустая линия каналов — красный',
    run: () =>
      assert.deepEqual(ipcChannelViolations([], '', '', ''), [
        'линия IPC_CHANNELS пуста — каналы экспорта не проверяются',
      ]),
  },
  {
    name: 'ipcChannelViolations: нет в контракте — красный',
    run: () =>
      assert.deepEqual(ipcChannelViolations([FIXTURE_CHANNEL], '', 'preloadDemo', 'handlerDemo'), [
        'contract.ts: нет system.demo',
      ]),
  },
  {
    name: 'ipcChannelViolations: нет в preload — красный',
    run: () =>
      assert.deepEqual(
        ipcChannelViolations([FIXTURE_CHANNEL], 'contractDemo', '', 'handlerDemo'),
        ['preload/index.ts: нет system.demo'],
      ),
  },
  {
    name: 'ipcChannelViolations: нет в обработчиках — красный',
    run: () =>
      assert.deepEqual(
        ipcChannelViolations([FIXTURE_CHANNEL], 'contractDemo', 'preloadDemo', ''),
        ['handlers.ts: нет system.demo'],
      ),
  },
  {
    name: 'ipcChannelViolations: канал во всех слоях — чисто',
    run: () =>
      assert.deepEqual(
        ipcChannelViolations(
          [FIXTURE_CHANNEL],
          'contractDemo',
          'preloadDemo',
          'handlerDemo',
        ),
        [],
      ),
  },
  {
    name: 'assertionCountViolations: одна проверка — чисто',
    run: () => assert.deepEqual(assertionCountViolations('кейс', 5, 6), []),
  },
  {
    name: 'assertionCountViolations: нулевое число — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('кейс', 5, 5), [
        'кейс самопроверки «кейс» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'assertionCountViolations: две проверки — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('кейс', 5, 7), [
        'кейс самопроверки «кейс» выполнил 2 проверок вместо одной',
      ]),
  },
  {
    name: 'caseLineViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(caseLineViolations('BASELINE', [], [{ name: 'a' }]), [
        'линия BASELINE пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'caseLineViolations: строка линии без кейса — красный',
    run: () =>
      assert.deepEqual(caseLineViolations('BASELINE', ['a', 'b'], [{ name: 'a' }]), [
        'b: кейс линии BASELINE снят',
      ]),
  },
  {
    name: 'caseLineViolations: кейс вне линии — красный',
    run: () =>
      assert.deepEqual(caseLineViolations('BASELINE', ['a'], [{ name: 'a' }, { name: 'b' }]), [
        'b: кейса нет в линии BASELINE',
      ]),
  },
  {
    name: 'caseLineViolations: линия согласована — чисто',
    run: () => assert.deepEqual(caseLineViolations('BASELINE', ['a'], [{ name: 'a' }]), []),
  },
  {
    name: 'positiveCheckViolations: шаблон найден — чисто',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations([{ name: 'позитив', pattern: /it\('x'/, reason: 'нет' }], "it('x'"),
        [],
      ),
  },
  {
    name: 'positiveCheckViolations: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations([{ name: 'позитив', pattern: /it\('x'/, reason: 'нет' }], ''),
        ['позитив: нет'],
      ),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии (граница пары записана в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'pureModuleViolations: пустой источник — красный',
  'pureModuleViolations: DOM — красный',
  'pureModuleViolations: canvas/запись — красный',
  'pureModuleViolations: Electron/сеть — красный',
  'pureModuleViolations: чистая логика — чисто',
  'offlineViolations: пустая линия модулей — красный',
  'offlineViolations: модуль не прочитан — красный',
  'offlineViolations: обращение к etn — красный',
  'offlineViolations: fetch — красный',
  'offlineViolations: офлайн-модуль — чисто',
  'requirementCheckViolations: пустая линия — красный',
  'requirementCheckViolations: шаблон не найден — красный',
  'requirementCheckViolations: шаблон найден — чисто',
  'localeKeyViolations: пустая линия файлов — красный',
  'localeKeyViolations: пустая линия ключей — красный',
  'localeKeyViolations: словарь не прочитан — красный',
  'localeKeyViolations: ключа нет в словаре — красный',
  'localeKeyViolations: ключи на месте — чисто',
  'ipcChannelViolations: пустая линия каналов — красный',
  'ipcChannelViolations: нет в контракте — красный',
  'ipcChannelViolations: нет в preload — красный',
  'ipcChannelViolations: нет в обработчиках — красный',
  'ipcChannelViolations: канал во всех слоях — чисто',
  'assertionCountViolations: одна проверка — чисто',
  'assertionCountViolations: нулевое число — красный',
  'assertionCountViolations: две проверки — красный',
  'caseLineViolations: пустая линия — красный',
  'caseLineViolations: строка линии без кейса — красный',
  'caseLineViolations: кейс вне линии — красный',
  'caseLineViolations: линия согласована — чисто',
  'positiveCheckViolations: шаблон найден — чисто',
  'positiveCheckViolations: шаблон не найден — красный',
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверок в цикле самопроверки,
 * любого логического `it` или якорной сверки краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'проверка счётчика: before до run в цикле',
    pattern:
      /for \(const probe of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*probe\.run\(\);/,
    reason: 'снимок счётчика до run() в цикле самопроверки снят',
  },
  {
    name: 'проверка счётчика: вызов и проверка в цикле',
    pattern:
      /const assertionViolations = assertionCountViolations\(\s*probe\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{[\s\S]*?EXPORT_REQUIREMENT_CONSTANTS\.length > 0[\s\S]*?EXPORT_OFFLINE_MODULES\.length > 0[\s\S]*?IPC_CHANNELS\.length > 0[\s\S]*?CONTRACT_CHECKS\.length > 0[\s\S]*?CLIPBOARD_WRITE_CHECKS\.length > 0[\s\S]*?EXPORT_IO_CHECKS\.length > 0[\s\S]*?HANDLERS_EXPORT_CHECKS\.length > 0[\s\S]*?CANVAS_CHECKS\.length > 0[\s\S]*?RECORDER_CHECKS\.length > 0[\s\S]*?ENGINE_EXPORT_CHECKS\.length > 0[\s\S]*?ICON_RASTER_CHECKS\.length > 0[\s\S]*?SCREEN_EXPORT_CHECKS\.length > 0[\s\S]*?SCREENSHOT_EXPORT_CHECKS\.length > 0[\s\S]*?CSS_CHECKS\.length > 0[\s\S]*?EXPORT_LOCALE_FILES\.length > 0[\s\S]*?EXPORT_LOCALE_KEYS\.length > 0[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)[\s\S]*?assertNonEmptyLines\(\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'якорь: чистота и константы экспорта',
    pattern:
      /it\(\s*'экспорт чист: без DOM, Electron и сервера; константы и форматы на месте',\s*\(\)\s*=>\s*\{[\s\S]*?pureModuleViolations\([\s\S]*?requirementCheckViolations\([\s\S]*?offlineViolations\(/,
    reason: 'it проверки чистоты и констант экспорта снят или его вызовы изменены',
  },
  {
    name: 'якорь: IPC экспорта и модули main',
    pattern:
      /it\(\s*'IPC экспорта: каналы в contract, preload и handlers, новые модули main',\s*\(\)\s*=>\s*\{[\s\S]*?ipcChannelViolations\([\s\S]*?CLIPBOARD_WRITE_CHECKS[\s\S]*?EXPORT_IO_CHECKS[\s\S]*?HANDLERS_EXPORT_CHECKS/,
    reason: 'it проверки IPC-каналов и модулей main снят или его вызовы изменены',
  },
  {
    name: 'якорь: экран, композитор, рекордер и стили',
    pattern:
      /it\(\s*'экран таймлапса: тумблер записи, снимок окна через etn\.system',\s*\(\)\s*=>\s*\{[\s\S]*?SCREEN_EXPORT_CHECKS[\s\S]*?SCREENSHOT_EXPORT_CHECKS[\s\S]*?CSS_CHECKS[\s\S]*?CANVAS_CHECKS[\s\S]*?RECORDER_CHECKS[\s\S]*?ENGINE_EXPORT_CHECKS[\s\S]*?ICON_RASTER_CHECKS/,
    reason: 'it проверки экрана, композитора, рекордера и стилей снят или его вызовы изменены',
  },
  {
    name: 'якорь: ключи словарей экспорта',
    pattern:
      /it\(\s*'словари: ключи экспорта во всех трёх локалях',\s*\(\)\s*=>\s*\{[\s\S]*?localeKeyViolations\(/,
    reason: 'it проверки ключей словарей экспорта снят или его вызовы изменены',
  },
  {
    name: 'якорь: самопроверка логики сторожа исполняется',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{[\s\S]*?for \(const probe of SELF_CHECK_CASES\)[\s\S]*?assertionCountViolations\([\s\S]*?assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'it самопроверки логики сторожа снят или его цикл/ассерты изменены',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{[\s\S]*?caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\)/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'якорь: чистота и константы экспорта',
  'якорь: IPC экспорта и модули main',
  'якорь: экран, композитор, рекордер и стили',
  'якорь: ключи словарей экспорта',
  'якорь: самопроверка логики сторожа исполняется',
  'якорь: линия имён кейсов самопроверки удерживается',
];

describe('guard: экспорт таймлапса — скриншот и ролик (de752e56, волна 5)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    assertNonEmptyLines();
  });

  it('экспорт чист: без DOM, Electron и сервера; константы и форматы на месте', () => {
    const pure = directRead('renderer/lib/timelapse/export.ts');
    assert.equal(
      source('renderer/lib/timelapse/export.ts'),
      pure,
      'общее чтение export.ts разошлось с прямым',
    );
    assert.deepEqual(pureModuleViolations(pure), []);
    assert.deepEqual(
      requirementCheckViolations(pure, EXPORT_REQUIREMENT_CONSTANTS, 'EXPORT_REQUIREMENT_CONSTANTS'),
      [],
    );
    const modules = new Map(
      EXPORT_OFFLINE_MODULES.map((rel) => [rel, directRead(rel)] as const),
    );
    assert.deepEqual(offlineViolations(modules), []);
  });

  it('IPC экспорта: каналы в contract, preload и handlers, новые модули main', () => {
    const contract = directRead('main/ipc/contract.ts');
    const preload = directRead('preload/index.ts');
    const handlers = directRead('main/ipc/handlers.ts');
    assert.equal(source('main/ipc/contract.ts'), contract, 'общее чтение contract.ts разошлось');
    assert.equal(source('preload/index.ts'), preload, 'общее чтение preload разошлось');
    assert.equal(source('main/ipc/handlers.ts'), handlers, 'общее чтение handlers разошлось');
    assert.deepEqual(
      ipcChannelViolations(IPC_CHANNELS, contract, preload, handlers),
      [],
      'каналы экспорта разошлись между contract/preload/handlers',
    );
    assert.deepEqual(
      requirementCheckViolations(contract, CONTRACT_CHECKS, 'CONTRACT_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(
        directRead('main/ipc/clipboard-write.ts'),
        CLIPBOARD_WRITE_CHECKS,
        'CLIPBOARD_WRITE_CHECKS',
      ),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(directRead('main/ipc/export-io.ts'), EXPORT_IO_CHECKS, 'EXPORT_IO_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(handlers, HANDLERS_EXPORT_CHECKS, 'HANDLERS_EXPORT_CHECKS'),
      [],
    );
  });

  it('экран таймлапса: тумблер записи, снимок окна через etn.system', () => {
    const screen = directRead('renderer/screens/timelapse/timelapse.ts');
    const screenshot = directRead('renderer/lib/screenshot.ts');
    const css = directRead('renderer/styles/screens/timelapse.css');
    assert.equal(
      source('renderer/screens/timelapse/timelapse.ts'),
      screen,
      'общее чтение timelapse.ts разошлось с прямым',
    );
    assert.equal(
      source('renderer/lib/screenshot.ts'),
      screenshot,
      'общее чтение screenshot.ts разошлось с прямым',
    );
    assert.equal(
      source('renderer/styles/screens/timelapse.css'),
      css,
      'общее чтение timelapse.css разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(screen, SCREEN_EXPORT_CHECKS, 'SCREEN_EXPORT_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(screenshot, SCREENSHOT_EXPORT_CHECKS, 'SCREENSHOT_EXPORT_CHECKS'),
      [],
    );
    assert.deepEqual(requirementCheckViolations(css, CSS_CHECKS, 'CSS_CHECKS'), []);
    assert.deepEqual(
      requirementCheckViolations(
        directRead('renderer/lib/timelapse/export-canvas.ts'),
        CANVAS_CHECKS,
        'CANVAS_CHECKS',
      ),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(
        directRead('renderer/lib/timelapse/export-recorder.ts'),
        RECORDER_CHECKS,
        'RECORDER_CHECKS',
      ),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(
        directRead('renderer/lib/timelapse/engine.ts'),
        ENGINE_EXPORT_CHECKS,
        'ENGINE_EXPORT_CHECKS',
      ),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(
        directRead('renderer/lib/ui/icon.ts'),
        ICON_RASTER_CHECKS,
        'ICON_RASTER_CHECKS',
      ),
      [],
    );
  });

  it('словари: ключи экспорта во всех трёх локалях', () => {
    const catalogs = new Map<string, string>();
    for (const file of EXPORT_LOCALE_FILES) {
      catalogs.set(file, directRead(`renderer/lib/locales/${file}`));
    }
    assert.deepEqual(
      localeKeyViolations(catalogs, EXPORT_LOCALE_FILES, EXPORT_LOCALE_KEYS),
      [],
    );
  });

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(
        probe.name,
        before,
        selfCheckAssertions,
      );
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      SELF_CHECK_BASELINE.length,
      SELF_CHECK_CASES.length,
      'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',
    );
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'позитив сторожа не исполняется в его файле',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '0514136cf95b1f13';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'экспорт чист: без DOM, Electron и сервера; константы и форматы на месте', hash: '90cd960c644d0ba6' },
  { name: 'IPC экспорта: каналы в contract, preload и handlers, новые модули main', hash: '823ae7a2d1632a1f' },
  { name: 'экран таймлапса: тумблер записи, снимок окна через etn.system', hash: '214eb11e92b0e181' },
  { name: 'словари: ключи экспорта во всех трёх локалях', hash: 'b6373e2457a7db79' },
  { name: 'самопроверка логики сторожа', hash: '291cbbfa1b97f813' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-timelapse-export.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
