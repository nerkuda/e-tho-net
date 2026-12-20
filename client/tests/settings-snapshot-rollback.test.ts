/**
 * Диалог «Все настройки»: снимок «принятого» состояния и откат (задача
 * a6ad0143).
 *
 * Мгновенные разделы («Оформление», «Логирование») применяются сразу, но
 * входят в признак «есть непринятые изменения»: «Применить»/«Применить и
 * закрыть» доступны при расхождении со снимком, «Применить» фиксирует снимок и
 * снова гасит кнопки, «Отмена» и «Не сохранять» возвращают тему, режим,
 * картинку активной сети и тумблеры журналирования к снимку и закрывают окно.
 *
 * Диалог монтируется целиком под DOM-шимом (образец —
 * `settings-show-trash.test.ts`); картинка меняется через РЕАЛЬНЫЕ
 * `uploadWallpaper`/`removeWallpaper` из `lib/wallpaper-state.js` — нативный
 * выбор файла не нужен, путь после него тот же. `window.etn` — записывающий
 * мок: он же помнит «серверное» состояние, поэтому откат виден и как вызовы,
 * и как содержимое превью при повторном открытии.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  EtnError,
  PREF_KEY,
  USER_SETTING_KEY,
  parseStoredCanvasBackground,
  type CanvasBackgroundSetting,
  type StoredCanvasBackground,
} from '@etn/shared';

import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

const windowListeners: Array<{ type: string; listener: (event: any) => void }> = [];

function installShim(): void {
  windowListeners.length = 0;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, listener: (event: any) => void) => {
      windowListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (event: any) => void) => {
      const index = windowListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (index >= 0) windowListeners.splice(index, 1);
    },
  };
}

/**
 * Дождаться разрешения промисов диалога (загрузки, применения, отката).
 * Откат теперь сначала ждёт хвост записей тумблеров («Отмена» во время
 * записи), поэтому цепочка микрозадач длиннее одного тика.
 */
async function flush(): Promise<void> {
  for (let i = 0; i < 24; i++) await Promise.resolve();
}

/** Esc — всем слушателям keydown окна (нижние диалоги игнорируют). */
function pressEscape(): void {
  const event = {
    key: 'Escape',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault: () => {
      event.defaultPrevented = true;
    },
  };
  pressThroughDispatcher(event);
}

type WallpaperState = import('../src/main/ipc/contract.js').WallpaperState;
type PickImageResult = import('../src/main/ipc/contract.js').PickImageResult;

/** «Серверное» состояние, которое помнит мок: откат виден по нему. */
interface FakeServer {
  /** Имя темы интерфейса (`ui_theme`). */
  uiTheme: string;
  /** Режим интерфейса (`ui_mode`): `light` / `dark`. */
  uiMode: string;
  /** Язык приложения в профиле пользователя (`app_language`). */
  appLanguage: string | null;
  /** Язык сети (эффективный при наследовании). */
  networkLanguage: string;
  /** Отказ `GET /users/me/language-settings`. */
  failLanguageRead?: Error;
  /** Отказ записи языка приложения (`PUT /users/me/settings/app_language`). */
  failAppLanguage?: Error;
  /** Управляемая запись языка приложения: держит ответ до `release`. */
  gateAppLanguage?: Gate;
  clientLogging: boolean;
  serverLogging: boolean;
  admin: boolean;
  wallpaper: WallpaperState;
  /** Отказ загрузки картинки на сервер. */
  failWallpaperUpload?: Error;
  /** Отказ удаления картинки на сервере. */
  failWallpaperRemove?: Error;
  /** Управляемая загрузка картинки: держит ответ до `release` теста. */
  gateWallpaperUpload?: Gate;
  /** Управляемые загрузки картинки по номеру вызова (порядок вызовов). */
  gateWallpaperUploadsByCall?: Array<Gate | undefined>;
  /** Управляемое удаление картинки: держит ответ до `release` теста. */
  gateWallpaperRemove?: Gate;
  /** Результат системного выбора картинки (по умолчанию — годная картинка). */
  pickResult?: PickImageResult;
  /** Фон карты мыслей (`canvas_background`) активной сети. */
  canvasBackground: StoredCanvasBackground;
  /** Управляемая запись тумблера сервера: держит ответ до `release` теста. */
  gateServer?: Gate;
  /** Запись тумблера сервера завершается ошибкой. */
  failServerWrite?: boolean;
  /** Управляемая запись фона карты: держит ответ до `release` теста. */
  gateCanvas?: Gate;
  /** Запись фона карты завершается ошибкой сервера. */
  failCanvasWrite?: Error;
  /** Удаление настройки фона при откате завершается ошибкой сервера. */
  failCanvasDelete?: Error;
  /** Управляемая запись темы/режима: держит ответ до `release` теста. */
  gateSetting?: Gate;
  /** Управляемые записи темы/режима по номеру вызова (порядок очереди). */
  gateSettingsByCall?: Array<Gate | undefined>;
  /** Запись темы/режима завершается ошибкой сервера. */
  failSetting?: Error;
  /** Записи перечисленных ключей настроек завершаются ошибкой сервера. */
  failSettingKeys?: string[];
}

/** Промис, который тест отпускает сам: воспроизводит запись «в полёте». */
interface Gate {
  promise: Promise<void>;
  release: () => void;
}

/** Управляемая запись: `release()` завершает её. */
function makeGate(): Gate {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

interface Calls {
  settingWrites: Array<{ key: string; value: unknown }>;
  preferenceWrites: Array<{ key: string; value: unknown }>;
  preferenceDeletes: Array<{ key: string }>;
  uploads: Array<{ data_base64: string; mime_type: string; meta: unknown }>;
  removes: number;
  setClientLogging: boolean[];
  setServerLogging: boolean[];
}

function okWallpaper(dataBase64: string, hash: string): WallpaperState {
  return {
    status: 'ok',
    network_id: 'n1',
    data_url: `data:image/png;base64,${dataBase64}`,
    mime_type: 'image/png',
    file_size: 128,
    content_hash: hash,
    meta: { width: 1920, height: 1080, avg_luminance: 0.4, dominant_hue: 210, dominant_sat: 0.3 },
    source: 'server',
  };
}

interface Harness {
  backdrop: ShimElement;
  server: FakeServer;
  calls: Calls;
  store: typeof import('../src/renderer/state.js').store;
}

/** Монтирует диалог настроек на нужном разделе с моком `window.etn`. */
async function openDialog(
  section: 'appearance' | 'logs' | 'client',
  initial: Partial<FakeServer> = {},
): Promise<Harness> {
  installShim();
  const server: FakeServer = {
    uiTheme: 'current',
    uiMode: 'dark',
    appLanguage: null,
    networkLanguage: 'ru',
    clientLogging: false,
    serverLogging: false,
    admin: false,
    wallpaper: { status: 'none' },
    canvasBackground: { status: 'absent' },
    ...initial,
  };
  const calls: Calls = {
    settingWrites: [],
    preferenceWrites: [],
    preferenceDeletes: [],
    uploads: [],
    removes: 0,
    setClientLogging: [],
    setServerLogging: [],
  };
  (globalThis as any).window.etn = {
    me: {
      getWallpaper: async () => server.wallpaper,
      uploadWallpaper: async (input: {
        data_base64: string;
        mime_type: string;
        meta: unknown;
        networkId: string;
      }) => {
        const callIndex = calls.uploads.length;
        calls.uploads.push({
          data_base64: input.data_base64,
          mime_type: input.mime_type,
          meta: input.meta,
        });
        if (server.gateWallpaperUpload !== undefined) await server.gateWallpaperUpload.promise;
        const callGate = server.gateWallpaperUploadsByCall?.[callIndex];
        if (callGate !== undefined) await callGate.promise;
        if (server.failWallpaperUpload !== undefined) throw server.failWallpaperUpload;
        server.wallpaper = okWallpaper(input.data_base64, `h-${input.data_base64}`);
        return server.wallpaper;
      },
      removeWallpaper: async () => {
        calls.removes += 1;
        if (server.gateWallpaperRemove !== undefined) await server.gateWallpaperRemove.promise;
        if (server.failWallpaperRemove !== undefined) throw server.failWallpaperRemove;
        server.wallpaper = { status: 'none' };
        return server.wallpaper;
      },
      setSetting: async (key: string, value: unknown) => {
        const callIndex = calls.settingWrites.length;
        calls.settingWrites.push({ key, value });
        if (key === USER_SETTING_KEY.APP_LANGUAGE) {
          if (server.gateAppLanguage !== undefined) await server.gateAppLanguage.promise;
          if (server.failAppLanguage !== undefined) throw server.failAppLanguage;
          server.appLanguage =
            typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
          return;
        }
        if (key === USER_SETTING_KEY.UI_THEME || key === USER_SETTING_KEY.UI_MODE) {
          if (server.gateSetting !== undefined) await server.gateSetting.promise;
          const gate = server.gateSettingsByCall?.[callIndex];
          if (gate !== undefined) await gate.promise;
          if (server.failSetting !== undefined) throw server.failSetting;
          if (server.failSettingKeys?.includes(key) === true) {
            throw new Error(`Сервер отверг запись ${key}.`);
          }
        }
        if (key === USER_SETTING_KEY.UI_THEME) server.uiTheme = String(value);
        if (key === USER_SETTING_KEY.UI_MODE) server.uiMode = String(value);
      },
      getLanguageSettings: async () => {
        if (server.failLanguageRead !== undefined) throw server.failLanguageRead;
        return {
          language: server.appLanguage,
          networks: [
            {
              network_id: 'n1',
              language: server.appLanguage ?? server.networkLanguage,
              source: server.appLanguage !== null ? 'user' : 'server',
              stored_language: null,
              can_edit: true,
            },
          ],
        };
      },
      update: async () => {
        throw new Error('PATCH профиля в этом тесте не ожидается');
      },
    },
    meta: { set: async () => undefined, get: async () => null },
    ui: { setState: async () => undefined, setWindowBackground: async () => undefined },
    networks: {
      setPreference: async (_networkId: string, key: string, value: unknown) => {
        calls.preferenceWrites.push({ key, value });
        if (key === PREF_KEY.CANVAS_BACKGROUND) {
          if (server.gateCanvas !== undefined) await server.gateCanvas.promise;
          if (server.failCanvasWrite !== undefined) throw server.failCanvasWrite;
          server.canvasBackground = parseStoredCanvasBackground(value);
        }
      },
      deletePreference: async (_networkId: string, key: string) => {
        calls.preferenceDeletes.push({ key });
        if (key === PREF_KEY.CANVAS_BACKGROUND) {
          if (server.failCanvasDelete !== undefined) throw server.failCanvasDelete;
          server.canvasBackground = { status: 'absent' };
        }
      },
      update: async () => {
        throw new Error('PATCH сети в этом тесте не ожидается');
      },
    },
    system: {
      getClientLogState: async () => ({ enabled: server.clientLogging }),
      setClientLogging: async (enabled: boolean) => {
        calls.setClientLogging.push(enabled);
        server.clientLogging = enabled;
        return { enabled };
      },
      getServerLogging: async () => {
        if (!server.admin) throw new Error('Требуются права администратора.');
        return { enabled: server.serverLogging, logDir: '/logs', retentionDays: 30, files: [] };
      },
      setServerLogging: async (enabled: boolean) => {
        calls.setServerLogging.push(enabled);
        if (server.gateServer !== undefined) await server.gateServer.promise;
        if (server.failServerWrite === true) throw new Error('Сервер отверг запись журнала.');
        server.serverLogging = enabled;
        return { enabled, logDir: '/logs', retentionDays: 30, files: [] };
      },
      setWindowBackground: async () => undefined,
      pickImage: async () =>
        server.pickResult ?? {
          status: 'ok',
          dataUrl: 'data:image/png;base64,AAAA',
          name: 'wallpaper.png',
          mime: 'image/png',
          size: 4,
        },
    },
  };

  const { store } = await import('../src/renderer/state.js');
  store.update({
    networkId: 'n1',
    me: { id: 'u1', username: 'me', display_name: 'Me', is_admin: server.admin },
    network: {
      id: 'n1',
      display_name: 'Сеть',
      description: null,
      when_to_use: null,
      conventions: null,
      examples: null,
      type_roles: {},
      owner_id: 'u1',
    },
    thoughtTypes: [],
    linkTypes: [],
    activeView: 'map',
    theme: server.uiMode,
    uiTheme: server.uiTheme,
    canvasBackground: server.canvasBackground,
  } as any);

  // Картинка — модульное состояние рендерера: между сценариями его сбрасываем,
  // иначе превью покажет картинку прошлого теста.
  const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
  wallpaperState.resetWallpaperState();

  // Серверный слой темы/режима — тоже модульное состояние: сброс владельца,
  // pending-частей и очереди записей, иначе состояния тестов складываются.
  const uiTheme = await import('../src/renderer/lib/ui-theme.js');
  uiTheme.uiThemeInternals.reset();

  // Язык приложения — модульное состояние рендерера и текущий язык словаря:
  // сброс к «сервер поддерживает, профиль наследует», интерфейс — ru.
  const appLanguage = await import('../src/renderer/lib/app-language.js');
  appLanguage.appLanguageInternals.reset();
  appLanguage.appLanguageInternals.setState({
    support: 'supported',
    language: server.appLanguage,
    effective: {
      language: server.appLanguage ?? server.networkLanguage,
      source: server.appLanguage !== null ? 'user' : 'server',
    },
  });
  const { applyLang } = await import('../src/renderer/lib/lang.js');
  applyLang('ru');

  const { showSettingsDialog } = await import('../src/renderer/screens/settings.js');
  showSettingsDialog(section);
  const backdrop = ((globalThis as any).document.body as ShimElement).findAll('dialog-backdrop')[0];
  assert.ok(backdrop !== undefined, 'диалог настроек смонтирован');
  await flush();
  return { backdrop, server, calls, store };
}

/** Кнопка футера диалога по точной подписи. */
function footerButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = backdrop.querySelectorAll('button').find((b) => (b.textContent ?? '') === label);
  assert.ok(btn !== undefined, `кнопка футера «${label}» найдена`);
  return btn!;
}

/** Текущий раздел диалога. */
function section(backdrop: ShimElement): ShimElement {
  const found = backdrop.findAll('settings-section')[0];
  assert.ok(found !== undefined, 'раздел диалога смонтирован');
  return found!;
}

/** Выбор темы интерфейса (раздел «Оформление»). */
function themeSelect(backdrop: ShimElement): ShimElement {
  const select = section(backdrop).querySelectorAll('select')[0];
  assert.ok(select !== undefined, 'поле темы на месте');
  return select!;
}

/** Радиокнопки режима «тёмный/светлый». */
function modeRadio(backdrop: ShimElement, value: 'light' | 'dark'): ShimElement {
  const radio = section(backdrop)
    .querySelectorAll('input')
    .find((n) => n.type === 'radio' && n.name === 'settings-ui-mode' && n.value === value);
  assert.ok(radio !== undefined, `режим «${value}» на месте`);
  return radio!;
}

/** Превью картинки в разделе «Оформление». */
function wallpaperPreview(backdrop: ShimElement): ShimElement {
  const img = section(backdrop).querySelector('.settings-wallpaper-preview');
  assert.ok(img !== null, 'превью картинки на месте');
  return img!;
}

/** Тумблеры журналирования (клиент, сервер) в разделе «Логирование». */
function logToggles(backdrop: ShimElement): ShimElement[] {
  return section(backdrop)
    .querySelectorAll('input')
    .filter((n) => n.type === 'checkbox');
}

/** Закрыть диалог «Отменой» (чистое состояние — молча). */
async function closeDialogs(backdrop: ShimElement): Promise<void> {
  if (backdrop.parent === null) return;
  footerButton(backdrop, 'Отмена').click();
  await flush();
}

describe('настройки: снимок и откат мгновенных изменений (a6ad0143)', () => {
  it('тема включает «Применить»; после применения кнопки снова недоступны', async () => {
    const { backdrop, calls, store } = await openDialog('appearance');
    assert.equal(footerButton(backdrop, 'Применить').disabled, true, 'сразу применять нечего');

    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();

    assert.equal(store.state.uiTheme, 'blue-topaz', 'тема применена сразу');
    assert.equal(footerButton(backdrop, 'Применить').disabled, false, '«Применить» доступна');
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      '«Применить и закрыть» доступна',
    );

    footerButton(backdrop, 'Применить').click();
    await flush();

    assert.deepEqual(calls.settingWrites, [
      { key: USER_SETTING_KEY.UI_THEME, value: 'blue-topaz' },
    ]);
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      true,
      'после «Применить» применять нечего',
    );
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, true);

    // Повторное «Применить» без правок ничего не пишет (черновик и снимок
    // совпали) и не закрывает диалог.
    footerButton(backdrop, 'Применить').click();
    await flush();
    assert.equal(calls.settingWrites.length, 1, 'повтор ничего не пишет');
    await closeDialogs(backdrop);
  });

  it('«Отмена» откатывает тему и режим к последнему снимку', async () => {
    const { backdrop, calls, store } = await openDialog('appearance');
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    footerButton(backdrop, 'Применить').click();
    await flush();
    assert.equal(store.state.uiTheme, 'blue-topaz');

    // После «Применить» снимок — blue-topaz + dark: меняем режим и отменяем.
    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(store.state.theme, 'light');
    assert.equal(footerButton(backdrop, 'Применить').disabled, false);

    footerButton(backdrop, 'Отмена').click();
    await flush();

    assert.equal(store.state.theme, 'dark', 'режим вернулся к снимку');
    assert.equal(store.state.uiTheme, 'blue-topaz', 'тема осталась принятой');
    assert.deepEqual(
      calls.settingWrites.slice(-1),
      [{ key: USER_SETTING_KEY.UI_MODE, value: 'dark' }],
      'откат записал режим снимка',
    );
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      '«Отмена» закрыла диалог',
    );
  });

  it('«Не сохранять» в подтверждении Esc возвращает тему и закрывает окно', async () => {
    const { backdrop, store } = await openDialog('appearance');
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();

    pressEscape();
    await flush();

    const dialogs = (globalThis as any).document.body.findAll('dialog-backdrop');
    assert.equal(dialogs.length, 2, 'открыто подтверждение закрытия');
    const confirm = dialogs[dialogs.length - 1] as ShimElement;
    const labels = confirm
      .querySelectorAll('button')
      .map((b) => (b.textContent ?? '').trim())
      .filter((label) => label !== '');
    assert.deepEqual(
      labels,
      ['Отменить закрытие', 'Не сохранять', 'Применить'],
      'подписи подтверждения — «применить/не сохранять»',
    );

    confirm
      .querySelectorAll('button')
      .find((b) => (b.textContent ?? '') === 'Не сохранять')!
      .click();
    await flush();

    assert.equal(store.state.uiTheme, 'current', 'тема откатилась к снимку открытия');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'оба диалога закрыты',
    );
  });

  it('«Отмена» возвращает прежнюю картинку сети её же байтами', async () => {
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
    });
    assert.equal(wallpaperPreview(backdrop).src, 'data:image/png;base64,AAA');

    // Реальная загрузка тем же путём, что после выбора файла.
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    await wallpaperState.uploadWallpaper({
      data_base64: 'BBB',
      mime_type: 'image/png',
      meta: { width: 1920, height: 1080, avg_luminance: 0.4 },
    });
    await flush();
    assert.equal(wallpaperPreview(backdrop).src, 'data:image/png;base64,BBB');
    assert.equal(footerButton(backdrop, 'Применить').disabled, false, 'картинка — изменение');

    footerButton(backdrop, 'Отмена').click();
    await flush();

    const lastUpload = calls.uploads[calls.uploads.length - 1];
    assert.equal(lastUpload?.data_base64, 'AAA', 'откат вернул прежние байты');
    assert.equal(calls.removes, 0, 'прежняя картинка не удаляется');
    assert.equal(server.wallpaper.status, 'ok');
    assert.equal(
      server.wallpaper.status === 'ok' ? server.wallpaper.content_hash : null,
      'h-AAA',
      'на сервере снова прежняя картинка',
    );

    // Повторное открытие показывает восстановленное состояние.
    const second = await openDialog('appearance', { wallpaper: server.wallpaper });
    assert.equal(wallpaperPreview(second.backdrop).src, 'data:image/png;base64,AAA');
    assert.equal(footerButton(second.backdrop, 'Применить').disabled, true, 'применять нечего');
    await closeDialogs(second.backdrop);
  });

  it('«Отмена» удаляет загруженную картинку, если прежней не было', async () => {
    const { backdrop, calls, server } = await openDialog('appearance');
    assert.equal(wallpaperPreview(backdrop).hidden, true, 'превью пустое');

    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    await wallpaperState.uploadWallpaper({
      data_base64: 'CCC',
      mime_type: 'image/png',
      meta: { width: 1920, height: 1080, avg_luminance: 0.4 },
    });
    await flush();
    assert.equal(wallpaperPreview(backdrop).hidden, false);

    footerButton(backdrop, 'Отмена').click();
    await flush();

    assert.equal(calls.removes, 1, 'загруженная картинка удалена');
    assert.equal(server.wallpaper.status, 'none', 'на сервере снова «нет картинки»');
  });

  it('«Применить» фиксирует картинку: «Отмена» больше её не удаляет', async () => {
    const { backdrop, calls } = await openDialog('appearance');
    const wallpaperState = await import('../src/renderer/lib/wallpaper-state.js');
    await wallpaperState.uploadWallpaper({
      data_base64: 'DDD',
      mime_type: 'image/png',
      meta: { width: 1920, height: 1080, avg_luminance: 0.4 },
    });
    await flush();
    footerButton(backdrop, 'Применить').click();
    await flush();
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      true,
      'картинка принята — применять нечего',
    );

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(calls.removes, 0, 'принятая картинка не удаляется');
    assert.equal(calls.uploads.length, 1, 'лишней загрузки при откате нет');
  });

  it('тумблер журналирования клиента делает «Применить» доступной, откат возвращает значение', async () => {
    const { backdrop, calls, server } = await openDialog('logs', { clientLogging: false });
    const [clientToggle] = logToggles(backdrop);
    assert.ok(clientToggle !== undefined, 'тумблер клиента на месте');

    clientToggle.checked = true;
    clientToggle.fire('change');
    await flush();
    assert.deepEqual(calls.setClientLogging, [true], 'применяется сразу');
    assert.equal(footerButton(backdrop, 'Применить').disabled, false, 'изменение учтено');

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.deepEqual(calls.setClientLogging, [true, false], 'откат выключил журналирование');
    assert.equal(server.clientLogging, false);

    // Повторное открытие читает восстановленное значение.
    const second = await openDialog('logs', { clientLogging: server.clientLogging });
    const [secondToggle] = logToggles(second.backdrop);
    assert.equal(secondToggle?.checked, false, 'журналирование клиента снова выключено');
    await closeDialogs(second.backdrop);
  });

  it('тумблер журналирования сервера учитывается только у администратора', async () => {
    const admin = await openDialog('logs', { admin: true, serverLogging: false });
    const adminToggles = logToggles(admin.backdrop);
    assert.equal(adminToggles.length, 2, 'у администратора видны оба тумблера');
    const serverToggle = adminToggles[1];
    assert.ok(serverToggle !== undefined);
    serverToggle.checked = true;
    serverToggle.fire('change');
    await flush();
    assert.deepEqual(admin.calls.setServerLogging, [true]);
    assert.equal(footerButton(admin.backdrop, 'Применить').disabled, false);

    footerButton(admin.backdrop, 'Отмена').click();
    await flush();
    assert.deepEqual(admin.calls.setServerLogging, [true, false], 'откат вернул прежнее значение');
    assert.equal(admin.server.serverLogging, false);

    const user = await openDialog('logs', { admin: false });
    assert.equal(logToggles(user.backdrop).length, 1, 'у пользователя только клиентский тумблер');
    await closeDialogs(user.backdrop);
  });
  it('«Отмена» во время записи тумблера ждёт запись и возвращает снимок', async () => {
    const gate = makeGate();
    const { backdrop, calls, server } = await openDialog('logs', {
      admin: true,
      serverLogging: false,
      gateServer: gate,
    });
    const serverToggle = logToggles(backdrop)[1];
    assert.ok(serverToggle !== undefined, 'тумблер сервера на месте');

    serverToggle.checked = true;
    serverToggle.fire('change');
    await flush();
    assert.deepEqual(calls.setServerLogging, [true], 'запись пошла');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'выбор учтён сразу, не дожидаясь ответа',
    );

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.deepEqual(
      calls.setServerLogging,
      [true],
      'откат ждёт начатую запись, второй запрос ещё не отправлен',
    );
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог открыт, пока запись в полёте',
    );

    gate.release();
    for (let i = 0; i < 4; i++) await flush();
    assert.deepEqual(
      calls.setServerLogging,
      [true, false],
      'после записи откат вернул значение снимка',
    );
    assert.equal(server.serverLogging, false, 'итоговое состояние = снимок');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после отката диалог закрыт',
    );
  });

  it('ошибка записи тумблера: «Отмена» закрывает диалог без лишних запросов', async () => {
    const { backdrop, calls, server } = await openDialog('logs', {
      admin: true,
      serverLogging: false,
      failServerWrite: true,
    });
    const serverToggle = logToggles(backdrop)[1];
    assert.ok(serverToggle !== undefined, 'тумблер сервера на месте');

    serverToggle.checked = true;
    serverToggle.fire('change');
    await flush();
    assert.deepEqual(calls.setServerLogging, [true], 'запись отвергнута сервером');

    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 4; i++) await flush();
    assert.deepEqual(
      calls.setServerLogging,
      [true],
      'фактическое значение уже совпадает со снимком — лишнего запроса нет',
    );
    assert.equal(server.serverLogging, false, 'на сервере по-прежнему снимок');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'ошибка записи не мешает закрыть диалог',
    );
  });

  it('«Применить и закрыть» ждёт запись темы и не закрывает диалог до ответа сервера', async () => {
    const gate = makeGate();
    const { backdrop, server } = await openDialog('appearance', { gateSetting: gate });
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог открыт, пока запись темы в полёте',
    );

    gate.release();
    for (let i = 0; i < 6; i++) await flush();
    assert.equal(server.uiTheme, 'blue-topaz', 'тема записана до закрытия');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешной записи диалог закрыт',
    );
  });

  it('ошибка записи темы: «Применить и закрыть» не закрывает диалог и показывает ошибку', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const failure = new Error('Сервер отверг выбор темы.');
    const gate = makeGate();
    const { backdrop, store } = await openDialog('appearance', {
      gateSetting: gate,
      failSetting: failure,
    });
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Применить и закрыть» ждёт завершения записи',
    );

    gate.release();
    for (let i = 0; i < 6; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'после ошибки диалог не закрыт',
    );
    assert.equal(
      footerError(backdrop),
      t('settings.uiThemeSyncDeferred'),
      'ошибка записи видна в закреплённом футере',
    );
    assert.equal(store.state.uiTheme, 'blue-topaz', 'локальный выбор сохранён');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'снимок не зафиксирован — применять всё ещё есть что',
    );
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);
  });

  it('ошибка записи режима: «Применить и закрыть» не закрывает диалог и показывает ошибку', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const failure = new Error('Сервер отверг выбор режима.');
    const gate = makeGate();
    const { backdrop, store } = await openDialog('appearance', {
      gateSetting: gate,
      failSetting: failure,
    });
    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    gate.release();
    for (let i = 0; i < 6; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'после ошибки диалог не закрыт',
    );
    assert.equal(
      footerError(backdrop),
      t('settings.uiThemeSyncDeferred'),
      'ошибка записи режима видна в закреплённом футере',
    );
    assert.equal(store.state.theme, 'light', 'локальный выбор режима сохранён');
    assert.equal(footerButton(backdrop, 'Применить').disabled, false, 'снимок не зафиксирован');
  });

  it('отказ записи темы + успех режима: признак темы не перетирается, снимок не продвигается', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { backdrop, server, store } = await openDialog('appearance', {
      failSettingKeys: [USER_SETTING_KEY.UI_THEME],
    });
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(store.state.uiTheme, 'blue-topaz', 'тема применена локально');
    assert.equal(server.uiTheme, 'current', 'тема на сервере не изменилась');

    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(store.state.theme, 'light');
    assert.equal(server.uiMode, 'light', 'режим записан успешно');
    assert.equal(server.uiTheme, 'current');

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отложенная тема не даёт закрыть диалог, даже если режим сохранился',
    );
    assert.equal(
      footerError(backdrop),
      t('settings.uiThemeSyncDeferred'),
      'причина — в закреплённом футере',
    );
    assert.equal(server.uiTheme, 'current', 'снимок не продвинут: серверная тема прежняя');
    assert.equal(store.state.uiTheme, 'blue-topaz', 'локальный выбор темы сохранён');
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      'применять всё ещё есть что',
    );
  });

  it('отказ записи режима + успех темы: признак режима не перетирается, снимок не продвигается', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { backdrop, server, store } = await openDialog('appearance', {
      failSettingKeys: [USER_SETTING_KEY.UI_MODE],
    });
    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(server.uiMode, 'dark', 'режим на сервере не изменился');
    assert.equal(store.state.theme, 'light', 'режим применён локально');

    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(server.uiTheme, 'blue-topaz', 'тема записана успешно');
    assert.equal(server.uiMode, 'dark');

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отложенный режим не даёт закрыть диалог, даже если тема сохранилась',
    );
    assert.equal(footerError(backdrop), t('settings.uiThemeSyncDeferred'));
    assert.equal(server.uiMode, 'dark', 'снимок не продвинут: режим на сервере прежний');
    assert.equal(store.state.theme, 'light', 'локальный выбор режима сохранён');
  });

  it('отказ отката темы: «Отмена» оставляет диалог открытым с ошибкой в футере', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { backdrop, server, store } = await openDialog('appearance');
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(server.uiTheme, 'blue-topaz', 'запись темы прошла');

    server.failSetting = new Error('Сервер недоступен для отката темы.');
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат темы не закрывает диалог',
    );
    assert.equal(footerError(backdrop), t('settings.uiThemeSyncDeferred'), 'ошибка видна в футере');
    assert.equal(store.state.uiTheme, 'current', 'локально тема вернулась к снимку');
    assert.equal(server.uiTheme, 'blue-topaz', 'на сервере осталась записанная тема');
  });

  it('отказ отката режима: «Отмена» оставляет диалог открытым с ошибкой в футере', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { backdrop, server, store } = await openDialog('appearance');
    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(server.uiMode, 'light', 'запись режима прошла');

    server.failSetting = new Error('Сервер недоступен для отката режима.');
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат режима не закрывает диалог',
    );
    assert.equal(footerError(backdrop), t('settings.uiThemeSyncDeferred'), 'ошибка видна в футере');
    assert.equal(store.state.theme, 'dark', 'локально режим вернулся к снимку');
    assert.equal(server.uiMode, 'light', 'на сервере остался записанный режим');
  });

  it('«Применить и закрыть» после неудачного отката не закрывает диалог; повторная «Отмена» доносит снимок', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { backdrop, calls, server, store } = await openDialog('appearance');
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(server.uiTheme, 'blue-topaz');

    // Сервер пропал: откат к снимку не доезжает.
    server.failSetting = new Error('Сервер недоступен.');
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(store.state.uiTheme, 'current', 'локально откат выполнен');
    assert.equal(server.uiTheme, 'blue-topaz', 'на сервере значение осталось');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог открыт после ошибки отката',
    );
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      'отложенная запись — непринятое состояние, кнопка доступна',
    );
    const writesBefore = calls.settingWrites.length;

    footerButton(backdrop, 'Применить и закрыть').click();
    for (let i = 0; i < 6; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Применить и закрыть» не закрывает диалог, пока сервер не получил снимок',
    );
    assert.equal(footerError(backdrop), t('settings.uiThemeSyncDeferred'));
    assert.equal(server.uiTheme, 'blue-topaz', 'на сервере всё ещё значение до отката');
    assert.equal(
      calls.settingWrites.length,
      writesBefore,
      'пока сервер недоступен, повторной записи нет',
    );

    // Сервер вернулся: повторная «Отмена» записывает снимок и закрывает диалог.
    server.failSetting = undefined;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 10; i++) await flush();

    assert.equal(server.uiTheme, 'current', 'снимок доехал до сервера');
    assert.equal(store.state.uiTheme, 'current');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('откат к снимку при недоступном сервере: сервер уже равен снимку — запись не нужна, диалог закрывается', async () => {
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      failSettingKeys: [USER_SETTING_KEY.UI_THEME],
    });
    const uiTheme = await import('../src/renderer/lib/ui-theme.js');
    uiTheme.uiThemeInternals.setState({
      support: 'supported',
      serverTheme: 'current',
      serverMode: 'dark',
    });

    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(store.state.uiTheme, 'blue-topaz', 'выбор применён локально');
    assert.equal(server.uiTheme, 'current', 'сервер не менялся');
    assert.equal(calls.settingWrites.length, 1, 'неудачная попытка записи была');

    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'откат к значению, которое уже на сервере, закрывает диалог',
    );
    assert.equal(store.state.uiTheme, 'current', 'тема вернулась к снимку');
    assert.equal(calls.settingWrites.length, 1, 'лишней записи к серверу нет');
    assert.equal(server.uiTheme, 'current');
  });

  it('откат режима к снимку при недоступном сервере: сервер уже равен снимку — запись не нужна, диалог закрывается', async () => {
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      failSettingKeys: [USER_SETTING_KEY.UI_MODE],
    });
    const uiTheme = await import('../src/renderer/lib/ui-theme.js');
    uiTheme.uiThemeInternals.setState({
      support: 'supported',
      serverTheme: 'current',
      serverMode: 'dark',
    });

    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(store.state.theme, 'light', 'выбор применён локально');
    assert.equal(server.uiMode, 'dark', 'сервер не менялся');
    assert.equal(calls.settingWrites.length, 1, 'неудачная попытка записи была');

    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'откат к режиму, который уже на сервере, закрывает диалог',
    );
    assert.equal(store.state.theme, 'dark', 'режим вернулся к снимку');
    assert.equal(calls.settingWrites.length, 1, 'лишней записи к серверу нет');
    assert.equal(server.uiMode, 'dark');
  });

  it('две смены режима подряд: записи сериализованы, на сервере остаётся последняя', async () => {
    const first = makeGate();
    const second = makeGate();
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      gateSettingsByCall: [first, second],
    });
    const light = modeRadio(backdrop, 'light');
    light.checked = true;
    light.fire('change');
    await flush();
    assert.equal(calls.settingWrites.length, 1, 'первая запись в полёте');
    assert.equal(store.state.theme, 'light', 'локально применено сразу');

    const dark = modeRadio(backdrop, 'dark');
    dark.checked = true;
    dark.fire('change');
    await flush();
    assert.equal(
      calls.settingWrites.length,
      1,
      'вторая запись ждёт завершения первой (очередь), а не уходит параллельно',
    );
    assert.equal(store.state.theme, 'dark', 'локально применено сразу');

    // Вторая освобождается раньше: без очереди она обогнала бы первую и
    // сервер остался бы с light.
    second.release();
    first.release();
    for (let i = 0; i < 12; i++) await flush();

    assert.deepEqual(
      calls.settingWrites,
      [
        { key: USER_SETTING_KEY.UI_MODE, value: 'light' },
        { key: USER_SETTING_KEY.UI_MODE, value: 'dark' },
      ],
      'порядок записей — порядок выбора',
    );
    assert.equal(server.uiMode, 'dark', 'на сервере последнее выбранное значение');
    assert.equal(store.state.theme, 'dark');
  });

  it('две смены темы подряд: записи сериализованы, на сервере остаётся последняя', async () => {
    const first = makeGate();
    const second = makeGate();
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      gateSettingsByCall: [first, second],
    });
    const select = themeSelect(backdrop);
    select.value = 'blue-topaz';
    select.fire('change');
    await flush();
    assert.equal(calls.settingWrites.length, 1, 'первая запись в полёте');
    assert.equal(store.state.uiTheme, 'blue-topaz', 'локально применено сразу');

    select.value = 'catppuccin';
    select.fire('change');
    await flush();
    assert.equal(
      calls.settingWrites.length,
      1,
      'вторая запись ждёт завершения первой (очередь), а не уходит параллельно',
    );
    assert.equal(store.state.uiTheme, 'catppuccin', 'локально применено сразу');

    // Вторая освобождается раньше: без очереди она обогнала бы первую и
    // сервер остался бы с blue-topaz.
    second.release();
    first.release();
    for (let i = 0; i < 12; i++) await flush();

    assert.deepEqual(
      calls.settingWrites,
      [
        { key: USER_SETTING_KEY.UI_THEME, value: 'blue-topaz' },
        { key: USER_SETTING_KEY.UI_THEME, value: 'catppuccin' },
      ],
      'порядок записей — порядок выбора',
    );
    assert.equal(server.uiTheme, 'catppuccin', 'на сервере последнее выбранное значение');
    assert.equal(store.state.uiTheme, 'catppuccin');
  });
});

// ---------------------------------------------------------------------------
// Фон карты мыслей: вариант оформления, цвета, угол (задача ad682693, 0.17.3)
// ---------------------------------------------------------------------------

/** Сегменты переключателя вариантов фона карты. */
function segmentButtons(backdrop: ShimElement): ShimElement[] {
  const group = section(backdrop).querySelector('.ui-segmented');
  assert.ok(group !== null, 'сегментный переключатель вариантов на месте');
  return group!.querySelectorAll('button');
}

/** Сегмент по подписи. */
function segmentButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = segmentButtons(backdrop).find((b) => (b.textContent ?? '').trim() === label);
  assert.ok(btn !== undefined, `сегмент «${label}» на месте`);
  return btn!;
}

/** Поля палитры (три цветовые палитры). */
function colorPickers(backdrop: ShimElement): ShimElement[] {
  return section(backdrop)
    .querySelectorAll('input')
    .filter((n) => n.type === 'color');
}

/** HEX-поля цветов (фасад colorField). */
function colorHexInputs(backdrop: ShimElement): ShimElement[] {
  return section(backdrop).querySelectorAll('.ui-color-hex');
}

/** Ползунок угла наклона секторов. */
function angleSlider(backdrop: ShimElement): ShimElement {
  const slider = section(backdrop)
    .querySelectorAll('input')
    .find((n) => n.type === 'range');
  assert.ok(slider !== undefined, 'ползунок угла на месте');
  return slider!;
}

/** Блок контролов фонового цвета. */
function canvasColorBlock(backdrop: ShimElement): ShimElement {
  const block = section(backdrop).querySelector('.settings-canvas-color');
  assert.ok(block !== null, 'блок фонового цвета на месте');
  return block!;
}

/** Мини-превью 16:9 фонового цвета. */
function canvasColorPreview(backdrop: ShimElement): ShimElement {
  const preview = section(backdrop).querySelector('.settings-canvas-color-preview');
  assert.ok(preview !== null, 'мини-превью фона на месте');
  return preview!;
}

/** Строка фоновой картинки (обёртка поля с блоком `.settings-wallpaper`). */
function canvasImageField(backdrop: ShimElement): ShimElement {
  const field = section(backdrop).querySelector('.settings-canvas-image-field');
  assert.ok(field !== null, 'строка фоновой картинки на месте');
  return field!;
}

/** Текст строки ошибки в футере диалога. */
function footerError(backdrop: ShimElement): string {
  return (backdrop.querySelector('.settings-error')?.textContent ?? '').trim();
}

const CANVAS_FALLBACK = { top: '#f4f6fb', middle: '#e9eef7', bottom: '#dde5f0', angle: 0 };

describe('настройки: фон карты мыслей — вариант, цвета и угол (ad682693)', () => {
  it('вариант «Фоновый цвет»: сохраняет на change (не на input), HEX нормализуется, превью живое', async () => {
    const { backdrop, calls, store } = await openDialog('appearance');
    assert.equal(
      segmentButton(backdrop, 'Без фона').getAttribute('aria-pressed'),
      'true',
      'без настройки и картинки — none',
    );
    assert.equal(canvasColorBlock(backdrop).hidden, true);
    assert.equal(canvasImageField(backdrop).hidden, true);

    segmentButton(backdrop, 'Фоновый цвет').click();
    await flush();

    assert.equal(canvasColorBlock(backdrop).hidden, false, 'контролы цвета показаны');
    assert.equal(canvasImageField(backdrop).hidden, true, 'контролы картинки скрыты');
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: { variant: 'color', ...CANVAS_FALLBACK },
    });
    assert.equal(footerButton(backdrop, 'Применить').disabled, false, 'изменение учтено');

    const preview = canvasColorPreview(backdrop);
    assert.equal(
      preview.style.background,
      'linear-gradient(calc(180deg + 0deg), #f4f6fb 16.67%, #e9eef7 50%, #dde5f0 83.33%)',
    );

    // Потоковое движение палитры — только превью, без записи на сервер.
    const pickers = colorPickers(backdrop);
    assert.equal(pickers.length, 3, 'три палитры: верхний/средний/нижний сектор');
    const writesAfterVariant = calls.preferenceWrites.length;
    pickers[0]!.value = '#102030';
    pickers[0]!.fire('input');
    assert.equal(calls.preferenceWrites.length, writesAfterVariant, 'input палитры не сохраняет');
    assert.equal(colorHexInputs(backdrop)[0]!.value, '#102030', 'фасад синхронизирует HEX');
    assert.ok(preview.style.background.includes('#102030 16.67%'), 'живое превью обновилось');
    assert.equal(
      (store.state.canvasBackground as any).value.top,
      '#f4f6fb',
      'до change в store прежнее значение',
    );

    pickers[0]!.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, writesAfterVariant + 1, 'change сохраняет');
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: { variant: 'color', ...CANVAS_FALLBACK, top: '#102030' },
    });

    // HEX: нормализация в нижний регистр и запись на change.
    const hex = colorHexInputs(backdrop);
    assert.equal(hex.length, 3, 'три HEX-поля');
    const writesBeforeHex = calls.preferenceWrites.length;
    hex[1]!.value = '#AABBCC';
    hex[1]!.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, writesBeforeHex + 1);
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: { variant: 'color', ...CANVAS_FALLBACK, top: '#102030', middle: '#aabbcc' },
    });

    // Невалидный HEX фасад откатывает к палитре — лишней записи нет.
    hex[1]!.value = 'not-a-color';
    hex[1]!.fire('change');
    await flush();
    assert.equal(hex[1]!.value, '#aabbcc', 'HEX возвращён к значению палитры');
    assert.equal(calls.preferenceWrites.length, writesBeforeHex + 1, 'невалидный HEX не пишется');

    // Ползунок: input — превью и aria-valuetext, change — сохранение.
    const slider = angleSlider(backdrop);
    assert.equal(slider.getAttribute('aria-valuetext'), '0°');
    const writesBeforeAngle = calls.preferenceWrites.length;
    slider.value = '45';
    slider.fire('input');
    assert.equal(calls.preferenceWrites.length, writesBeforeAngle, 'input ползунка не сохраняет');
    assert.equal(slider.getAttribute('aria-valuetext'), '45°');
    assert.ok(
      preview.style.background.startsWith('linear-gradient(calc(180deg + 45deg),'),
      'живое превью следует углу',
    );
    slider.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, writesBeforeAngle + 1, 'change сохраняет угол');
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: {
        variant: 'color',
        top: '#102030',
        middle: '#aabbcc',
        bottom: '#dde5f0',
        angle: 45,
      },
    });

    // «Применить» фиксирует снимок: «Отмена» больше ничего не пишет.
    footerButton(backdrop, 'Применить').click();
    await flush();
    assert.equal(footerButton(backdrop, 'Применить').disabled, true, 'после применения чисто');
    const totalWrites = calls.preferenceWrites.length;
    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, totalWrites, 'откат к принятому снимку не пишет');
  });

  it('«Отмена» откатывает вариант, цвета и угол к снимку и записывает прежнее значение', async () => {
    const initial: CanvasBackgroundSetting = {
      variant: 'color',
      top: '#111111',
      middle: '#222222',
      bottom: '#333333',
      angle: -15,
    };
    const { backdrop, calls, store } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: initial },
    });
    assert.equal(
      segmentButton(backdrop, 'Фоновый цвет').getAttribute('aria-pressed'),
      'true',
    );
    assert.deepEqual(
      colorPickers(backdrop).map((p) => p.value),
      ['#111111', '#222222', '#333333'],
    );
    assert.equal(angleSlider(backdrop).value, '-15');
    assert.ok(
      canvasColorPreview(backdrop).style.background.startsWith(
        'linear-gradient(calc(180deg - 15deg),',
      ),
    );
    assert.equal(footerButton(backdrop, 'Применить').disabled, true, 'сразу применять нечего');

    const hex = colorHexInputs(backdrop)[0]!;
    hex.value = '#010203';
    hex.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, 1);
    const slider = angleSlider(backdrop);
    slider.value = '30';
    slider.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, 2);
    assert.equal(footerButton(backdrop, 'Применить').disabled, false);

    footerButton(backdrop, 'Отмена').click();
    await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      '«Отмена» закрыла диалог',
    );
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: initial,
    });
    assert.deepEqual(store.state.canvasBackground, { status: 'ok', value: initial });
  });

  it('legacy: без настройки при картинке — image; явный none скрывает, но не удаляет файл', async () => {
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
    });
    assert.equal(
      segmentButton(backdrop, 'Фоновая картинка').getAttribute('aria-pressed'),
      'true',
      'legacy-совместимость: файл есть — вариант image',
    );
    assert.equal(canvasImageField(backdrop).hidden, false, 'контролы картинки показаны');
    assert.equal(canvasColorBlock(backdrop).hidden, true);

    segmentButton(backdrop, 'Без фона').click();
    await flush();
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: { variant: 'none', ...CANVAS_FALLBACK },
    });
    assert.equal(canvasImageField(backdrop).hidden, true);
    assert.equal(calls.removes, 0, 'файл картинки не удаляется');
    assert.equal(calls.uploads.length, 0, 'лишней загрузки нет');
    assert.equal(server.wallpaper.status, 'ok', 'на сервере картинка осталась');
    assert.equal(wallpaperPreview(backdrop).hidden, false, 'превью файла на месте');

    segmentButton(backdrop, 'Фоновая картинка').click();
    await flush();
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: { variant: 'image', ...CANVAS_FALLBACK },
    });
    assert.equal(canvasImageField(backdrop).hidden, false, 'контролы картинки снова показаны');
    assert.equal(calls.removes, 0, 'файл не тронут переключением вариантов');
  });

  it('ошибка сервера — в футер, введённые значения не теряются', async () => {
    const failure = new Error('Сервер отверг настройку фона.');
    const { backdrop, calls, store } = await openDialog('appearance', {
      failCanvasWrite: failure,
    });
    segmentButton(backdrop, 'Фоновый цвет').click();
    await flush();

    assert.equal(calls.preferenceWrites.length, 1);
    assert.equal(footerError(backdrop), failure.message, 'ошибка показана в футере');
    assert.equal(store.state.canvasBackground.status, 'ok', 'оптимистичное значение сохранено');
    assert.equal(
      (store.state.canvasBackground as any).value.variant,
      'color',
      'значения не потеряны',
    );
    assert.equal(canvasColorBlock(backdrop).hidden, false, 'контролы цвета не сброшены');
    assert.equal(footerButton(backdrop, 'Применить').disabled, false);
  });

  it('повреждённая настройка — фолбэк к none', async () => {
    const { backdrop } = await openDialog('appearance', {
      canvasBackground: { status: 'invalid' },
    });
    assert.equal(
      segmentButton(backdrop, 'Без фона').getAttribute('aria-pressed'),
      'true',
      'invalid показывается как none',
    );
    assert.equal(canvasColorBlock(backdrop).hidden, true);
    assert.equal(canvasImageField(backdrop).hidden, true);
  });

  it('ошибка записи фона до «Применить»: «Применить» не фиксирует снимок и оставляет ошибку видимой', async () => {
    const failure = new Error('Сервер отверг настройку фона.');
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      failCanvasWrite: failure,
    });
    segmentButton(backdrop, 'Фоновый цвет').click();
    await flush();
    assert.equal(footerError(backdrop), failure.message, 'ошибка показана до «Применить»');

    footerButton(backdrop, 'Применить').click();
    await flush();

    assert.equal(footerError(backdrop), failure.message, 'ошибка остаётся видимой после «Применить»');
    assert.deepEqual(server.canvasBackground, { status: 'absent' }, 'на сервере значение не сохранилось');
    assert.equal(store.state.canvasBackground.status, 'ok', 'оптимистичные значения не потеряны');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'снимок не зафиксирован — применять всё ещё есть что',
    );
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог остался открыт',
    );
    assert.equal(calls.preferenceWrites.length, 1, 'лишней записи без смены значения нет');
  });

  it('ошибка записи фона во время «Применить и закрыть»: ждёт запись, не закрывает диалог, показывает ошибку', async () => {
    const failure = new Error('Сервер отверг настройку фона.');
    const gate = makeGate();
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      gateCanvas: gate,
      failCanvasWrite: failure,
    });
    segmentButton(backdrop, 'Фоновый цвет').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'запись пошла');
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Применить и закрыть» ждёт завершения записи',
    );

    gate.release();
    for (let i = 0; i < 6; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'после ошибки диалог не закрыт',
    );
    assert.equal(footerError(backdrop), failure.message, 'ошибка видна в футере');
    assert.deepEqual(server.canvasBackground, { status: 'absent' }, 'на сервере значение не сохранилось');
    assert.equal(store.state.canvasBackground.status, 'ok', 'оптимистичные значения не потеряны');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'снимок не зафиксирован',
    );
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);
  });

  it('откат к отсутствующей настройке удаляет ключ (legacy: картинка снова image)', async () => {
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
    });
    assert.equal(
      segmentButton(backdrop, 'Фоновая картинка').getAttribute('aria-pressed'),
      'true',
      'legacy: при отсутствии настройки и наличии картинки действует image',
    );
    segmentButton(backdrop, 'Без фона').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'выбор без фона записал явный none');
    assert.deepEqual(server.canvasBackground, {
      status: 'ok',
      value: { variant: 'none', ...CANVAS_FALLBACK },
    });

    footerButton(backdrop, 'Отмена').click();
    await flush();

    assert.equal(calls.preferenceDeletes.length, 1, 'откат к absent удаляет ключ, а не пишет значение');
    assert.equal(calls.preferenceDeletes[0]?.key, PREF_KEY.CANVAS_BACKGROUND);
    assert.equal(calls.preferenceWrites.length, 1, 'лишней записи при откате нет');
    assert.deepEqual(server.canvasBackground, { status: 'absent' }, 'настройка снова отсутствует');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после отката диалог закрыт',
    );
  });

  it('«Отмена» во время записи фона ждёт запись и удаляет ключ (снимок absent)', async () => {
    const gate = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', { gateCanvas: gate });
    segmentButton(backdrop, 'Фоновая картинка').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'запись пошла');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'выбор учтён сразу, не дожидаясь ответа',
    );

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'откат ждёт начатую запись');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог открыт, пока запись в полёте',
    );

    gate.release();
    for (let i = 0; i < 6; i++) await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'после записи откат не пишет значение');
    assert.equal(calls.preferenceDeletes.length, 1, 'после записи откат удалил ключ');
    assert.equal(calls.preferenceDeletes[0]?.key, PREF_KEY.CANVAS_BACKGROUND);
    assert.deepEqual(server.canvasBackground, { status: 'absent' });
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после отката диалог закрыт',
    );
  });

  it('ошибка удаления при откате к absent: диалог открыт, ошибка видна и переживает смену раздела', async () => {
    const failure = new Error('Сервер не удалил настройку фона.');
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
      failCanvasDelete: failure,
    });
    segmentButton(backdrop, 'Без фона').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'выбор без фона записал явный none');
    assert.deepEqual(server.canvasBackground, {
      status: 'ok',
      value: { variant: 'none', ...CANVAS_FALLBACK },
    });

    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 6; i++) await flush();

    assert.equal(calls.preferenceDeletes.length, 1, 'откат попытался удалить ключ');
    assert.equal(calls.preferenceDeletes[0]?.key, PREF_KEY.CANVAS_BACKGROUND);
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'ошибка отката не закрывает диалог',
    );
    assert.equal(footerError(backdrop), failure.message, 'ошибка отката видна в футере');
    assert.deepEqual(
      server.canvasBackground,
      { status: 'ok', value: { variant: 'none', ...CANVAS_FALLBACK } },
      'на сервере настройка осталась',
    );
    assert.equal(
      segmentButton(backdrop, 'Без фона').getAttribute('aria-pressed'),
      'true',
      'раздел перерисован по фактическому состоянию',
    );

    // Строка ошибки живёт в закреплённом футере и переживает смену раздела.
    const userNav = backdrop
      .findAll('settings-nav-item')
      .find((b) => (b.textContent ?? '').trim() === 'Пользователь');
    assert.ok(userNav !== undefined, 'пункт навигации «Пользователь» на месте');
    userNav!.click();
    await flush();
    assert.equal(footerError(backdrop), failure.message, 'смена раздела не стирает ошибку');
  });

  it('повторный change контрола на то же оптимистичное значение не стирает ошибку записи', async () => {
    const failure = new Error('Сервер отверг настройку фона.');
    const { backdrop, calls } = await openDialog('appearance', {
      failCanvasWrite: failure,
    });
    segmentButton(backdrop, 'Фоновый цвет').click();
    await flush();
    assert.equal(footerError(backdrop), failure.message, 'ошибка показана в футере');
    assert.equal(calls.preferenceWrites.length, 1);

    // Слайдер фиксирует то же значение, что уже стоит оптимистично в store
    // (0°): commitCanvas выходит по совпадению сигнатуры — ошибка остаётся.
    const slider = angleSlider(backdrop);
    slider.fire('change');
    await flush();

    assert.equal(calls.preferenceWrites.length, 1, 'лишней записи нет');
    assert.equal(footerError(backdrop), failure.message, 'ошибка не стёрта ранним возвратом');
  });

  it('ошибка неудавшегося отката не блокирует «Применить и закрыть», если значение уже на сервере', async () => {
    const failure = new Error('Сервер не удалил настройку фона.');
    const { backdrop, calls, server, store } = await openDialog('appearance');
    segmentButton(backdrop, 'Фоновый цвет').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'PUT значения прошёл');
    const written = { ...(store.state.canvasBackground as any).value };
    assert.deepEqual(server.canvasBackground, { status: 'ok', value: written });

    // Откат к снимку absent: DELETE падает — ошибка остаётся в футере.
    server.failCanvasDelete = failure;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(calls.preferenceDeletes.length, 1, 'откат попытался удалить ключ');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'ошибка отката оставляет диалог открытым',
    );
    assert.equal(footerError(backdrop), failure.message, 'ошибка отката видна');

    // Текущее значение (ok color) уже сохранено на сервере: применение
    // принимает его, а не залипает на ошибке удаления.
    server.failCanvasDelete = undefined;
    footerButton(backdrop, 'Применить и закрыть').click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'значение уже на сервере — «Применить и закрыть» закрывает диалог',
    );
    assert.equal(calls.preferenceWrites.length, 1, 'лишней записи при применении нет');
    assert.equal(calls.preferenceDeletes.length, 1, 'лишнего удаления нет');
    assert.deepEqual(server.canvasBackground, { status: 'ok', value: written });
    assert.deepEqual(store.state.canvasBackground, { status: 'ok', value: written });
  });

  it('повторная «Отмена» после неудачного отката фона доносит снимок до сервера и закрывает диалог', async () => {
    const snapshot: CanvasBackgroundSetting = {
      variant: 'color',
      top: '#111111',
      middle: '#222222',
      bottom: '#333333',
      angle: 0,
    };
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: snapshot },
    });
    const slider = angleSlider(backdrop);
    slider.value = '30';
    slider.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'изменение угла записано');
    assert.deepEqual(server.canvasBackground, {
      status: 'ok',
      value: { ...snapshot, angle: 30 },
    });

    // Сервер пропал: откат к снимку не доезжает, но оптимистично store уже
    // равен снимку — расхождение остаётся только с сервером.
    server.failCanvasWrite = new Error('Сервер недоступен.');
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат фона не закрывает диалог',
    );
    assert.equal(footerError(backdrop), 'Сервер недоступен.', 'ошибка отката видна в футере');
    assert.deepEqual(store.state.canvasBackground, { status: 'ok', value: snapshot });
    assert.deepEqual(
      server.canvasBackground,
      { status: 'ok', value: { ...snapshot, angle: 30 } },
      'на сервере осталось изменённое значение',
    );
    const writesBeforeRetry = calls.preferenceWrites.length;

    // Сервер вернулся: повторная «Отмена» записывает снимок и закрывает диалог.
    server.failCanvasWrite = undefined;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(
      calls.preferenceWrites.length,
      writesBeforeRetry + 1,
      'повторный откат записал снимок, несмотря на store == snapshot',
    );
    assert.deepEqual(calls.preferenceWrites.at(-1), {
      key: PREF_KEY.CANVAS_BACKGROUND,
      value: snapshot,
    });
    assert.deepEqual(server.canvasBackground, { status: 'ok', value: snapshot });
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('после неудачного отката фона причина блокировки видна: кнопки применения активны', async () => {
    const snapshot: CanvasBackgroundSetting = {
      variant: 'color',
      top: '#111111',
      middle: '#222222',
      bottom: '#333333',
      angle: 0,
    };
    const failure = new Error('Сервер недоступен.');
    const { backdrop, server, store } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: snapshot },
    });
    const slider = angleSlider(backdrop);
    slider.value = '30';
    slider.fire('change');
    await flush();
    assert.deepEqual(server.canvasBackground, {
      status: 'ok',
      value: { ...snapshot, angle: 30 },
    });

    // Откат не доезжает: локально store уже равен снимку, на сервере — угол 30.
    server.failCanvasWrite = failure;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат не закрывает диалог',
    );
    assert.equal(footerError(backdrop), failure.message, 'ошибка отката видна в футере');
    assert.deepEqual(store.state.canvasBackground, { status: 'ok', value: snapshot });
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'подтверждённое сервером значение расходится со снимком — применять есть что',
    );
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      '«Применить и закрыть» тоже доступна (видимая причина — ошибка в футере)',
    );

    // «Применить и закрыть» не закрывает диалог молча с расхождением на сервере.
    footerButton(backdrop, 'Применить и закрыть').click();
    for (let i = 0; i < 6; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог открыт: на сервере осталось расхождение со снимком',
    );
    assert.equal(footerError(backdrop), failure.message, 'причина — в закреплённом футере');
    assert.equal(server.canvasBackground.status === 'ok' && server.canvasBackground.value.angle, 30);
  });
});

// ---------------------------------------------------------------------------
// Кнопка «Сбросить» для угла наклона секторов (задача 683e2468, 0.17.3)
// ---------------------------------------------------------------------------

/** Настройка фонового цвета с заданным углом (цвета отличимы от дефолтов). */
function canvasColorAt(angle: number): CanvasBackgroundSetting {
  return { variant: 'color', top: '#112233', middle: '#445566', bottom: '#778899', angle };
}

/** Строка «Угол наклона секторов» — раскладка «ползунок + кнопка» `.input-with-btn`. */
function angleRow(backdrop: ShimElement): ShimElement {
  const row = angleSlider(backdrop).closest('.input-with-btn');
  assert.ok(row !== null, 'строка угла — раскладка .input-with-btn');
  return row!;
}

/** Кнопка «Сбросить» в строке угла (единственная кнопка раскладки). */
function angleResetButton(backdrop: ShimElement): ShimElement {
  const btn = angleRow(backdrop).querySelectorAll('button')[0];
  assert.ok(btn !== undefined, 'кнопка «Сбросить» в строке угла на месте');
  return btn!;
}

describe('настройки: кнопка «Сбросить» для угла наклона фона карты (683e2468)', () => {
  it('строка «ползунок + Сбросить»: фасад uiButton, справа от ползунка, тексты словаря, скрыта вместе с блоком цвета', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const zero = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(0) },
    });
    assert.equal(canvasColorBlock(zero.backdrop).hidden, false, 'блок цвета показан');
    const row = angleRow(zero.backdrop);
    const slider = angleSlider(zero.backdrop);
    const reset = angleResetButton(zero.backdrop);
    assert.equal(row.children[0], slider, 'ползунок слева');
    assert.equal(row.children[1], reset, 'кнопка справа от ползунка');
    assert.equal(reset.textContent, t('settings.canvasBackground.angleReset'), 'подпись из словаря');
    assert.equal(t('settings.canvasBackground.angleReset'), 'Сбросить');
    assert.equal(reset.title, t('settings.canvasBackground.angleResetTitle'), 'title из словаря');
    assert.equal(
      reset.getAttribute('aria-label'),
      t('settings.canvasBackground.angleResetTitle'),
      'aria-label равен подсказке',
    );
    assert.equal(t('settings.canvasBackground.angleResetTitle'), 'Сбросить угол наклона секторов');
    assert.equal(reset.classList.contains('ui-btn'), true, 'фасад uiButton');
    assert.equal(reset.classList.contains('ui-btn--secondary'), true, 'роль secondary');
    assert.equal(reset.classList.contains('ui-btn--s'), true, 'размер s');
    assert.equal(reset.disabled, true, 'при 0° сбрасывать нечего');
    await closeDialogs(zero.backdrop);

    const fortyFive = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(45) },
    });
    assert.equal(angleResetButton(fortyFive.backdrop).disabled, false, 'при 45° кнопка доступна');
    await closeDialogs(fortyFive.backdrop);

    // «Без фона» и «Фоновая картинка»: блок цвета скрыт вместе со строкой — кнопка в нём.
    const none = await openDialog('appearance');
    assert.equal(canvasColorBlock(none.backdrop).hidden, true, '«Без фона» — блок цвета скрыт');
    assert.equal(
      canvasColorBlock(none.backdrop).contains(angleResetButton(none.backdrop)),
      true,
      'кнопка скрыта вместе с блоком цвета (none)',
    );
    await closeDialogs(none.backdrop);

    const image = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: { variant: 'image', ...CANVAS_FALLBACK } },
    });
    assert.equal(
      canvasColorBlock(image.backdrop).hidden,
      true,
      '«Фоновая картинка» — блок цвета скрыт',
    );
    assert.equal(
      canvasColorBlock(image.backdrop).contains(angleResetButton(image.backdrop)),
      true,
      'кнопка скрыта вместе с блоком цвета (image)',
    );
    await closeDialogs(image.backdrop);
  });

  it('клик при 45°: ползунок 0, aria-valuetext «0°», превью и PUT с angle 0 и прежними цветами, «Отмена» возвращает снимок', async () => {
    const initial = canvasColorAt(45);
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: initial },
    });
    const slider = angleSlider(backdrop);
    assert.equal(slider.value, '45');
    assert.equal(slider.getAttribute('aria-valuetext'), '45°');
    assert.ok(
      canvasColorPreview(backdrop).style.background.startsWith('linear-gradient(calc(180deg + 45deg),'),
      'превью с исходным углом',
    );
    assert.equal(angleResetButton(backdrop).disabled, false, 'при 45° кнопка доступна');
    assert.equal(calls.preferenceWrites.length, 0, 'при открытии записей нет');

    angleResetButton(backdrop).click();
    await flush();

    assert.equal(slider.value, '0', 'ползунок показывает 0');
    assert.equal(slider.getAttribute('aria-valuetext'), '0°', 'aria-valuetext «0°»');
    assert.equal(angleResetButton(backdrop).disabled, true, 'при 0° кнопка disabled');
    assert.equal(
      canvasColorPreview(backdrop).style.background,
      'linear-gradient(calc(180deg + 0deg), #112233 16.67%, #445566 50%, #778899 83.33%)',
      'мини-превью с углом 0°',
    );
    assert.deepEqual(
      store.state.canvasBackground,
      { status: 'ok', value: { ...initial, angle: 0 } },
      'холст/оптимистичное значение — угол 0°',
    );
    assert.deepEqual(
      calls.preferenceWrites.at(-1),
      { key: PREF_KEY.CANVAS_BACKGROUND, value: { ...initial, angle: 0 } },
      'PUT с прежними цветами и angle: 0',
    );
    assert.deepEqual(
      server.canvasBackground,
      { status: 'ok', value: { ...initial, angle: 0 } },
      'на сервере угол 0°',
    );
    assert.equal(footerButton(backdrop, 'Применить').disabled, false, 'сброс — изменение для снимка');

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      '«Отмена» закрыла диалог',
    );
    assert.deepEqual(
      calls.preferenceWrites.at(-1),
      { key: PREF_KEY.CANVAS_BACKGROUND, value: initial },
      'откат записал снимок (45°)',
    );
    assert.deepEqual(server.canvasBackground, { status: 'ok', value: initial });
  });

  it('«Применить» фиксирует сброс: пересобранный раздел показывает 0° и disabled, «Отмена» больше не пишет', async () => {
    const { backdrop, calls, server } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(45) },
    });
    angleResetButton(backdrop).click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'сброс записал угол 0°');

    footerButton(backdrop, 'Применить').click();
    await flush();
    assert.equal(angleSlider(backdrop).value, '0', 'раздел пересобран с показанным 0°');
    assert.equal(angleResetButton(backdrop).disabled, true, 'после пересборки кнопка disabled при 0°');

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'откат к принятому 0° лишней записи не делает');
    assert.deepEqual(server.canvasBackground, {
      status: 'ok',
      value: { ...canvasColorAt(45), angle: 0 },
    });
  });

  it('доступность «Сбросить»: пересчёт в onInput/onChange ползунка, пересборка сменой языка, бездействие при 0°', async () => {
    const { backdrop, calls, store } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(0) },
    });
    const slider = angleSlider(backdrop);
    let reset = angleResetButton(backdrop);
    assert.equal(reset.disabled, true, '0° — кнопка disabled');

    // Программный click() по disabled-кнопке (DOM-шим не проверяет disabled):
    // обработчик обязан выйти по проверке «угол уже 0°» — даже если store уже
    // несёт другой угол (внешний user-preference.updated обновляет store, а
    // открытый раздел показывает прежние 0°). Без этой проверки commitCanvas
    // увидит расхождение со store и запишет показанный 0°, затерев внешнее
    // значение.
    store.update({ canvasBackground: { status: 'ok', value: canvasColorAt(45) } });
    reset.click();
    await flush();
    assert.equal(calls.preferenceWrites.length, 0, 'при 0° кнопка ничего не пишет');
    assert.equal(slider.value, '0', 'ползунок не тронут');
    assert.equal(reset.disabled, true, 'кнопка осталась disabled');
    assert.deepEqual(
      store.state.canvasBackground,
      { status: 'ok', value: canvasColorAt(45) },
      'внешнее значение в store не затёрто',
    );
    // Возвращаем store к показанному разделом значению (0°) — дальнейшие
    // шаги ползунка считают базой 0°.
    store.update({ canvasBackground: { status: 'ok', value: canvasColorAt(0) } });

    // Программная установка значения + только `input`: доступность пересчитана.
    slider.value = '30';
    slider.fire('input');
    assert.equal(reset.disabled, false, 'onInput ненулевого угла — кнопка доступна');
    assert.equal(calls.preferenceWrites.length, 0, 'input ползунка не сохраняет');
    slider.value = '0';
    slider.fire('input');
    assert.equal(reset.disabled, true, 'onInput 0° — кнопка снова disabled');

    // Программная установка значения + только `change` (как у тестов и стенда).
    slider.value = '45';
    slider.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, 1, 'change сохраняет угол');
    assert.equal(reset.disabled, false, 'onChange ненулевого угла — кнопка доступна');
    slider.value = '0';
    slider.fire('change');
    await flush();
    assert.equal(calls.preferenceWrites.length, 2, 'change нуля сохраняет угол');
    assert.equal(reset.disabled, true, 'onChange 0° — кнопка disabled');

    // Пересборка раздела сменой языка: тексты и доступность — по показанному углу.
    slider.value = '20';
    slider.fire('change');
    await flush();
    assert.equal(reset.disabled, false, '20° — кнопка доступна');
    const { applyLang } = await import('../src/renderer/lib/lang.js');
    applyLang('en');
    await flush();
    reset = angleResetButton(backdrop);
    assert.equal(reset.textContent, 'Reset', 'английская подпись');
    assert.equal(reset.title, 'Reset sector tilt angle', 'английская подсказка');
    assert.equal(reset.getAttribute('aria-label'), 'Reset sector tilt angle');
    assert.equal(angleSlider(backdrop).value, '20', 'раздел пересобран с показанным углом');
    assert.equal(reset.disabled, false, 'после смены языка доступность по показанному 20°');
    applyLang('zh');
    await flush();
    reset = angleResetButton(backdrop);
    assert.equal(reset.textContent, '重置', 'китайская подпись');
    assert.equal(reset.title, '重置扇区倾斜角度', 'китайская подсказка');
    assert.equal(reset.getAttribute('aria-label'), '重置扇区倾斜角度');
    applyLang('ru');
    await flush();
    assert.equal(angleResetButton(backdrop).textContent, 'Сбросить', 'русская подпись вернулась');
  });

  it('после неудачного отката раздел пересобран: доступность кнопки по показанному углу', async () => {
    const failure = new Error('Сервер недоступен.');
    const { backdrop, server } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(0) },
    });
    const slider = angleSlider(backdrop);
    assert.equal(angleResetButton(backdrop).disabled, true, 'снимок 0° — кнопка disabled');
    slider.value = '30';
    slider.fire('change');
    await flush();
    assert.equal(angleResetButton(backdrop).disabled, false, '30° — кнопка доступна');

    server.failCanvasWrite = failure;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат не закрывает диалог',
    );
    assert.equal(footerError(backdrop), failure.message, 'ошибка отката в футере');
    assert.equal(angleSlider(backdrop).value, '0', 'раздел пересобран по снимку (0°)');
    assert.equal(angleResetButton(backdrop).disabled, true, 'после пересборки кнопка снова disabled');
  });

  it('фокус: после сброса с фокусом на кнопке переходит на ползунок; с чужого элемента не перехватывается', async () => {
    const { backdrop } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(45) },
    });
    const doc = (globalThis as any).document;
    doc.activeElementTracking = true;
    const slider = angleSlider(backdrop);
    const reset = angleResetButton(backdrop);
    reset.focus();
    assert.equal(doc.activeElement, reset, 'фокус на кнопке');

    reset.click();
    await flush();
    assert.equal(angleResetButton(backdrop).disabled, true, 'после сброса кнопка disabled');
    assert.equal(doc.activeElement, slider, 'фокус переведён на ползунок');

    const second = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: canvasColorAt(45) },
    });
    const doc2 = (globalThis as any).document;
    doc2.activeElementTracking = true;
    const hex = colorHexInputs(second.backdrop)[0]!;
    hex.focus();
    assert.equal(doc2.activeElement, hex, 'фокус на поле HEX');
    angleResetButton(second.backdrop).click();
    await flush();
    assert.equal(doc2.activeElement, hex, 'сброс не перехватывает фокус с чужого элемента');
  });

  it('ошибка сервера при сбросе: строка в футере, значение не теряется, «Применить и закрыть» не фиксирует снимок', async () => {
    const initial = canvasColorAt(45);
    const failure = new Error('Сервер отверг настройку фона.');
    const { backdrop, calls, server, store } = await openDialog('appearance', {
      canvasBackground: { status: 'ok', value: initial },
      failCanvasWrite: failure,
    });
    angleResetButton(backdrop).click();
    await flush();
    assert.equal(angleSlider(backdrop).value, '0', 'значение показано: 0°');
    assert.equal(angleResetButton(backdrop).disabled, true, 'кнопка disabled при 0°');
    assert.equal(footerError(backdrop), failure.message, 'ошибка в закреплённом футере');
    assert.deepEqual(
      store.state.canvasBackground,
      { status: 'ok', value: { ...initial, angle: 0 } },
      'введённое значение не потеряно',
    );
    assert.deepEqual(
      server.canvasBackground,
      { status: 'ok', value: initial },
      'на сервере осталось прежнее значение',
    );
    assert.equal(calls.preferenceWrites.length, 1, 'попытка записи одна');

    footerButton(backdrop, 'Применить и закрыть').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'после ошибки диалог не закрыт',
    );
    assert.equal(footerError(backdrop), failure.message, 'ошибка осталась в футере');
    assert.equal(angleSlider(backdrop).value, '0', 'значение осталось 0°');
    assert.equal(calls.preferenceWrites.length, 1, 'лишних записей нет');
    assert.deepEqual(server.canvasBackground, { status: 'ok', value: initial });
  });
});

// ---------------------------------------------------------------------------
// Фоновая картинка и язык приложения: остаток класса ad682693 (ошибка 5b06611e)
// ---------------------------------------------------------------------------

/** Кнопка внутри активного раздела диалога по точной подписи. */
function sectionButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = section(backdrop)
    .querySelectorAll('button')
    .find((b) => (b.textContent ?? '').trim() === label);
  assert.ok(btn !== undefined, `кнопка раздела «${label}» найдена`);
  return btn!;
}

/** Радиокнопки «Язык приложения» в разделе «Клиент». */
function appLanguageRadios(backdrop: ShimElement): ShimElement[] {
  return section(backdrop)
    .querySelectorAll('input')
    .filter((n) => n.type === 'radio' && n.name === 'settings-app-lang');
}

/**
 * Фейковый браузерный пайплайн подготовки картинки: `Image.decode` и канва
 * без DOM. Возвращает годный data-URL малого размера, чтобы `pickWallpaper`
 * дошёл до `uploadWallpaper` и его серверного отказа. С переданным гейтом
 * `decode` держит фазу подготовки до `release()` — гонка «Применить/Отмена
 * во время подготовки» (блокер проверки круга 1).
 */
function installFakeWallpaperPipeline(decodeGate?: Gate): void {
  (globalThis as any).Image = class {
    naturalWidth = 64;
    naturalHeight = 36;
    src = '';
    async decode(): Promise<void> {
      if (decodeGate !== undefined) await decodeGate.promise;
      return undefined;
    }
  };
  const doc = (globalThis as any).document;
  const createElement = doc.createElement;
  doc.createElement = (tag: string) => {
    if (tag !== 'canvas') return createElement(tag);
    return {
      width: 64,
      height: 36,
      getContext: () => ({
        drawImage: () => undefined,
        getImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(Math.max(1, w * h * 4)).fill(255),
        }),
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
        }),
        putImageData: () => undefined,
      }),
      toDataURL: (mime: string) => `data:${mime};base64,AAAA`,
    };
  };
}

describe('настройки: картинка фона и язык приложения — отказ записи (5b06611e)', () => {
  it('отказ загрузки картинки: «Применить и закрыть» ждёт запись, не закрывает диалог и показывает ошибку', async () => {
    const { errText } = await import('../src/renderer/lib/dom.js');
    const failure = new Error('Сервер отверг картинку.');
    const gate = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', {
      gateWallpaperUpload: gate,
      failWallpaperUpload: failure,
    });
    installFakeWallpaperPipeline();
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(calls.uploads.length, 1, 'запись картинки в полёте');
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      'идущая запись картинки — непринятое состояние, кнопка доступна',
    );

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Применить и закрыть» ждёт завершения записи картинки',
    );

    gate.release();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отказ загрузки не закрывает диалог',
    );
    assert.equal(footerError(backdrop), errText(failure), 'отказ виден в закреплённом футере');
    assert.equal(server.wallpaper.status, 'none', 'на сервере картинки нет');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'отложенная запись — снимок не зафиксирован',
    );
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    // Строка ошибки переживает смену раздела и возврат обратно.
    const nav = backdrop.findAll('settings-nav-item');
    nav.find((b) => (b.textContent ?? '').trim() === 'Пользователь')!.click();
    await flush();
    assert.equal(footerError(backdrop), errText(failure), 'смена раздела не стирает ошибку');
    nav.find((b) => (b.textContent ?? '').trim() === 'Оформление')!.click();
    await flush();
    assert.equal(footerError(backdrop), errText(failure), 'возврат в раздел не стирает ошибку');

    // Повторное «Применить и закрыть» держит диалог с причиной.
    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'причина отказа не даёт закрыть диалог успехом',
    );
    assert.equal(footerError(backdrop), errText(failure));
    assert.equal(calls.uploads.length, 1, 'без смены значения лишней записи нет');

    // «Отмена»: подтверждённое сервером состояние равно снимку — лишней записи нет.
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      '«Отмена» закрывает диалог',
    );
    assert.equal(calls.uploads.length, 1, 'откат не перезагружал картинку');
    assert.equal(calls.removes, 0, 'откат не удалял картинку');
  });

  it('отказ удаления картинки: ошибка в футере, «Применить и закрыть» не закрывает диалог', async () => {
    const { errText } = await import('../src/renderer/lib/dom.js');
    const failure = new Error('Сервер не удалил картинку.');
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
      failWallpaperRemove: failure,
    });
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();

    assert.equal(calls.removes, 1, 'попытка удаления была');
    assert.equal(footerError(backdrop), errText(failure), 'отказ виден в футере');
    assert.equal(server.wallpaper.status, 'ok', 'картинка на сервере осталась');
    assert.equal(wallpaperPreview(backdrop).hidden, false, 'превью на месте');
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      'отложенная запись — применять есть что',
    );

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отказ удаления не закрывает диалог',
    );
    assert.equal(footerError(backdrop), errText(failure), 'ошибка осталась в футере');
    assert.equal(server.wallpaper.status, 'ok');

    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      '«Отмена» закрывает диалог (подтверждённое состояние равно снимку)',
    );
    assert.equal(calls.removes, 1, 'повторного удаления нет');
    assert.equal(calls.uploads.length, 0, 'лишней загрузки нет');
  });

  it('«Применить и закрыть» ждёт успешную запись картинки и закрывает диалог после ответа', async () => {
    const gate = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
      gateWallpaperRemove: gate,
    });
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(calls.removes, 1, 'запись в полёте');
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'диалог открыт, пока запись картинки в полёте',
    );

    gate.release();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(server.wallpaper.status, 'none', 'картинка удалена на сервере');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешной записи диалог закрыт',
    );
    assert.equal(calls.removes, 1, 'повторной записи нет');
  });

  it('отказ отката картинки: диалог открыт, «Применить и закрыть» не закрывает, повторная «Отмена» доносит снимок', async () => {
    const { errText } = await import('../src/renderer/lib/dom.js');
    const failure = new Error('Сервер недоступен для картинки.');
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
    });
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(calls.removes, 1, 'удаление прошло');
    assert.equal(server.wallpaper.status, 'none');

    // Сервер пропал: откат-загрузка прежних байтов не доезжает.
    server.failWallpaperUpload = failure;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат картинки не закрывает диалог',
    );
    assert.equal(footerError(backdrop), errText(failure), 'ошибка отката видна в футере');
    assert.equal(calls.uploads.length, 1, 'откат попытался вернуть прежние байты');
    assert.equal(calls.uploads[0]?.data_base64, 'AAA');
    assert.equal(server.wallpaper.status, 'none', 'на сервере картинки всё ещё нет');
    assert.equal(
      sectionButton(backdrop, 'Загрузить…').disabled,
      false,
      'после неудачного restore контролы раздела снова доступны',
    );

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'после неудачного отката «Применить и закрыть» не закрывает диалог молча',
    );
    assert.equal(footerError(backdrop), errText(failure), 'причина — в футере');

    // Сервер вернулся: повторная «Отмена» доносит снимок и закрывает диалог.
    server.failWallpaperUpload = undefined;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(calls.uploads.length, 2, 'повторный откат загрузил прежнюю картинку');
    assert.equal(calls.uploads[1]?.data_base64, 'AAA');
    const restoredWallpaper = server.wallpaper as { status: string; content_hash?: string };
    assert.equal(
      restoredWallpaper.status === 'ok' ? restoredWallpaper.content_hash : null,
      'h-AAA',
      'на сервере снова прежняя картинка',
    );
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('отказ смены языка приложения: ошибка в футере, снимок и подтверждённое состояние не двигаются, диалог открыт', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const appLanguage = await import('../src/renderer/lib/app-language.js');
    const failure = new Error('Сервер недоступен для языка.');
    const { backdrop, calls, server } = await openDialog('client', {
      failAppLanguage: failure,
    });
    const english = appLanguageRadios(backdrop).find((r) => r.value === 'en');
    assert.ok(english !== undefined, 'радиокнопка английского языка на месте');
    english!.checked = true;
    english!.fire('change');
    await flush();
    assert.equal(
      footerButton(backdrop, t('actions.applyClose')).disabled,
      false,
      'выбор языка — непринятое изменение',
    );

    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отказ смены языка не закрывает диалог',
    );
    assert.equal(
      footerError(backdrop),
      t('settings.languageSyncDeferred'),
      'ошибка смены языка видна в закреплённом футере',
    );
    assert.equal(server.appLanguage, null, 'профиль на сервере не изменился');
    assert.equal(
      appLanguage.getAppLanguageState().language,
      null,
      'подтверждённое сервером состояние не сдвинулось',
    );
    assert.deepEqual(
      calls.settingWrites.filter((w) => w.key === USER_SETTING_KEY.APP_LANGUAGE),
      [{ key: USER_SETTING_KEY.APP_LANGUAGE, value: 'en' }],
      'попытка записи в профиль была одна',
    );
    assert.equal(
      footerButton(backdrop, t('actions.applyClose')).disabled,
      false,
      'снимок не зафиксирован — применять всё ещё есть что',
    );

    // Сервер вернулся: повторное «Применить и закрыть» записывает язык и закрывает.
    server.failAppLanguage = undefined;
    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(server.appLanguage, 'en', 'язык доехал до сервера');
    assert.equal(appLanguage.getAppLanguageState().language, 'en');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешной записи диалог закрыт',
    );
  });

  it('язык: запись прошла, но подтверждение не прочитано — подтверждённое состояние не двигается, диалог открыт', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const appLanguage = await import('../src/renderer/lib/app-language.js');
    const failure = new Error('Чтение настроек языка не прошло.');
    const { backdrop, server } = await openDialog('client', {
      failLanguageRead: failure,
    });
    const english = appLanguageRadios(backdrop).find((r) => r.value === 'en');
    assert.ok(english !== undefined, 'радиокнопка английского языка на месте');
    english!.checked = true;
    english!.fire('change');
    await flush();

    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 8; i++) await flush();

    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неподтверждённая смена языка не закрывает диалог',
    );
    assert.equal(
      footerError(backdrop),
      t('settings.languageSyncDeferred'),
      'причина — в закреплённом футере',
    );
    assert.equal(server.appLanguage, 'en', 'PUT в профиль прошёл');
    assert.equal(
      appLanguage.getAppLanguageState().language,
      null,
      'подтверждённое состояние (прочитанное с сервера) не сдвинулось',
    );

    server.failLanguageRead = undefined;
    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(appLanguage.getAppLanguageState().language, 'en', 'язык подтверждён');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после подтверждения диалог закрыт',
    );
  });

  it('отказ смены языка: выбор возвращён к исходному — «Применить и закрыть» восстанавливает язык сервера', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const appLanguage = await import('../src/renderer/lib/app-language.js');
    const failure = new Error('Сервер недоступен для языка.');
    const { backdrop, server } = await openDialog('client', {
      failAppLanguage: failure,
    });
    const english = appLanguageRadios(backdrop).find((r) => r.value === 'en');
    assert.ok(english !== undefined, 'радиокнопка английского языка на месте');
    english!.checked = true;
    english!.fire('change');
    await flush();
    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отказ смены языка не закрывает диалог',
    );

    const inherit = appLanguageRadios(backdrop).find((r) => r.value === '');
    assert.ok(inherit !== undefined, 'радиокнопка «использовать язык сетей» на месте');
    inherit!.checked = true;
    inherit!.fire('change');
    await flush();
    server.failAppLanguage = undefined;
    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 10; i++) await flush();

    assert.equal(server.appLanguage, null, 'в профиле снова наследование');
    assert.equal(appLanguage.getAppLanguageState().language, null);
    assert.equal(
      (globalThis as any).document.documentElement.lang,
      'ru',
      'интерфейс вернулся к эффективному языку сети',
    );
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного подтверждения диалог закрыт',
    );
  });

  it('отказ смены языка: «Отмена» при недоступном сервере держит диалог, повтор после восстановления возвращает подтверждённый язык', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const appLanguage = await import('../src/renderer/lib/app-language.js');
    const failure = new Error('Сервер недоступен для языка.');
    const { backdrop, server } = await openDialog('client', {
      failAppLanguage: failure,
    });
    const english = appLanguageRadios(backdrop).find((r) => r.value === 'en');
    assert.ok(english !== undefined, 'радиокнопка английского языка на месте');
    english!.checked = true;
    english!.fire('change');
    await flush();
    footerButton(backdrop, t('actions.applyClose')).click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отказ смены языка не закрывает диалог',
    );

    footerButton(backdrop, t('actions.cancel')).click();
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный откат языка не закрывает диалог',
    );
    assert.equal(footerError(backdrop), t('settings.languageSyncDeferred'));

    server.failAppLanguage = undefined;
    footerButton(backdrop, t('actions.cancel')).click();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(server.appLanguage, null, 'профиль не изменился');
    assert.equal(appLanguage.getAppLanguageState().language, null);
    assert.equal(
      (globalThis as any).document.documentElement.lang,
      'ru',
      'интерфейс вернулся к эффективному языку сети',
    );
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('«Отмена» во время загрузки картинки ждёт запись и откатывает её', async () => {
    const gate = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', {
      gateWallpaperUpload: gate,
    });
    installFakeWallpaperPipeline();
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(calls.uploads.length, 1, 'запись картинки в полёте');
    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Отмена» ждёт завершения записи картинки',
    );

    gate.release();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(server.wallpaper.status, 'none', 'загрузка откачена удалением');
    assert.equal(calls.removes, 1, 'откат удалил загруженную картинку');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('«Применить и закрыть» во время подготовки картинки ждёт её завершения и применяет подтверждённый результат', async () => {
    const decode = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance');
    installFakeWallpaperPipeline(decode);
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(calls.uploads.length, 0, 'подготовка ещё не дошла до загрузки');
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      'идущая подготовка картинки — непринятое состояние, кнопка доступна',
    );

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Применить и закрыть» ждёт завершения подготовки картинки',
    );
    assert.equal(calls.uploads.length, 0, 'до завершения подготовки загрузки нет');

    decode.release();
    for (let i = 0; i < 12; i++) await flush();
    assert.equal(calls.uploads.length, 1, 'после подготовки — одна загрузка');
    assert.equal(server.wallpaper.status, 'ok', 'на сервере подтверждённая картинка');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после подтверждённой загрузки диалог закрыт',
    );

    // Снимок зафиксировал подтверждённую картинку: повторное открытие не
    // показывает непринятых изменений.
    const second = await openDialog('appearance', { wallpaper: server.wallpaper });
    assert.equal(
      footerButton(second.backdrop, 'Применить и закрыть').disabled,
      true,
      'подтверждённое состояние стало снимком',
    );
  });

  it('офлайн-удаление картинки: ошибка в футере, снимок не двигается, после восстановления удаление проходит', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const offline = new EtnError('INTERNAL', 'the server is not connected', {
      kind: 'connection-lost',
    });
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
    });
    server.failWallpaperRemove = offline;
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(calls.removes, 1, 'попытка удаления была');
    assert.equal(footerError(backdrop), t('errors.connectionLost'), 'ошибка сети в футере');
    assert.equal(server.wallpaper.status, 'ok', 'картинка на сервере осталась');
    assert.equal(wallpaperPreview(backdrop).hidden, false, 'превью прежней картинки на месте');

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'отказ удаления не закрывает диалог',
    );
    assert.equal(footerError(backdrop), t('errors.connectionLost'), 'причина осталась в футере');
    assert.equal(
      footerButton(backdrop, 'Применить и закрыть').disabled,
      false,
      'снимок не сдвинут — применять есть что',
    );

    // Сервер вернулся: удаление проходит, «Применить и закрыть» закрывает диалог.
    server.failWallpaperRemove = undefined;
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(server.wallpaper.status, 'none', 'картинка удалена на сервере');
    footerButton(backdrop, 'Применить и закрыть').click();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после подтверждённого удаления диалог закрыт',
    );
  });

  it('«Отмена» во время удаления картинки ждёт запись и восстанавливает прежнюю картинку', async () => {
    const gate = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('AAA', 'h-AAA'),
      gateWallpaperRemove: gate,
    });
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(calls.removes, 1, 'удаление картинки в полёте');

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Отмена» ждёт завершения удаления картинки',
    );
    assert.equal(calls.uploads.length, 0, 'до завершения удаления откат не начат');

    gate.release();
    for (let i = 0; i < 12; i++) await flush();
    const restored = server.wallpaper;
    assert.equal(restored.status, 'ok', 'на сервере снова картинка');
    assert.equal(
      restored.status === 'ok' ? restored.content_hash : null,
      'h-AAA',
      'прежняя картинка возвращена',
    );
    assert.equal(calls.uploads.length, 1, 'откат загрузил прежние байты');
    assert.equal(calls.uploads[0]?.data_base64, 'AAA');
    assert.equal(calls.removes, 1, 'повторного удаления нет');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('отказ remove-отката при снимке без картинки: ошибка в футере, повторная «Отмена» удаляет загруженную', async () => {
    const { errText } = await import('../src/renderer/lib/dom.js');
    const failure = new EtnError('VALIDATION_ERROR', 'Сервер отклонил удаление.', {
      field: 'file_size',
    });
    const { backdrop, calls, server } = await openDialog('appearance');
    installFakeWallpaperPipeline();
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(calls.uploads.length, 1, 'картинка загружена');
    assert.equal(server.wallpaper.status, 'ok');
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    // Снимок без картинки: «Отмена» откатывает загрузку удалением, и оно падает.
    server.failWallpaperRemove = failure;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      'неудачный remove-откат не закрывает диалог',
    );
    assert.equal(footerError(backdrop), errText(failure), 'ошибка remove-отката — в футере');
    assert.equal(calls.removes, 1, 'откат попытался удалить загруженную картинку');
    assert.equal(server.wallpaper.status, 'ok', 'на сервере картинка осталась');
    assert.equal(footerButton(backdrop, 'Применить и закрыть').disabled, false);

    footerButton(backdrop, 'Применить и закрыть').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Применить и закрыть» не закрывает диалог после неудачного remove-отката',
    );
    assert.equal(footerError(backdrop), errText(failure), 'причина — в футере');

    // Сервер вернулся: повторная «Отмена» удаляет загруженную картинку и закрывает.
    server.failWallpaperRemove = undefined;
    footerButton(backdrop, 'Отмена').click();
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(calls.removes, 2, 'повторный откат удалил загруженную картинку');
    assert.equal(server.wallpaper.status, 'none', 'снимок без картинки восстановлен');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после успешного отката диалог закрыт',
    );
  });

  it('«Отмена» во время подготовки картинки: ждёт завершения, загрузку не начинает, состояние прежнее', async () => {
    const decode = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance');
    installFakeWallpaperPipeline(decode);
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(calls.uploads.length, 0, 'подготовка в полёте');

    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Отмена» ждёт завершения подготовки картинки',
    );

    decode.release();
    for (let i = 0; i < 12; i++) await flush();
    assert.equal(calls.uploads.length, 0, 'отменённая картинка не загружена');
    assert.equal(server.wallpaper.status, 'none', 'на сервере картинки нет');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после завершения подготовки диалог закрыт',
    );
  });

  it('«Отмена» во время подготовки новой картинки при существующей: прежняя картинка остаётся', async () => {
    const decode = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('OLD', 'h-OLD'),
    });
    installFakeWallpaperPipeline(decode);
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    footerButton(backdrop, 'Отмена').click();
    await flush();
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      1,
      '«Отмена» ждёт завершения подготовки новой картинки',
    );

    decode.release();
    for (let i = 0; i < 12; i++) await flush();
    assert.equal(calls.uploads.length, 0, 'новая картинка не загружена');
    assert.equal(calls.removes, 0, 'прежняя картинка не удалялась');
    const wallpaper = server.wallpaper;
    assert.equal(
      wallpaper.status === 'ok' ? wallpaper.content_hash : null,
      'h-OLD',
      'прежняя картинка осталась на сервере',
    );
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после завершения подготовки диалог закрыт',
    );
  });

  it('«Отмена» во время restore-отката картинки: контролы «Оформления» заблокированы, новая выборка не стартует', async () => {
    const first = makeGate();
    const restore = makeGate();
    const third = makeGate();
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('OLD', 'h-OLD'),
      gateWallpaperUploadsByCall: [first, restore, third],
    });
    installFakeWallpaperPipeline();
    let picks = 0;
    const pickImage = (globalThis as any).window.etn.system.pickImage;
    (globalThis as any).window.etn.system.pickImage = async (...args: any[]) => {
      picks += 1;
      return pickImage(...args);
    };

    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(calls.uploads.length, 1, 'первая загрузка в полёте');
    assert.equal(picks, 1, 'первый выбор файла был');
    footerButton(backdrop, 'Отмена').click();
    await flush();
    first.release();
    for (let i = 0; i < 20; i++) await flush();
    assert.equal(calls.uploads.length, 2, 'откат начал restore-загрузку прежней картинки');

    assert.equal(
      sectionButton(backdrop, 'Загрузить…').disabled,
      true,
      'на время restore-отката «Загрузить…» заблокирована',
    );
    assert.equal(
      sectionButton(backdrop, 'Убрать картинку').disabled,
      true,
      'на время restore-отката «Убрать картинку» заблокирована',
    );
    sectionButton(backdrop, 'Загрузить…').click();
    await flush();
    assert.equal(picks, 1, 'новая выборка во время restore-отката не начинается');
    assert.equal(calls.uploads.length, 2, 'новая загрузка не стартовала');

    restore.release();
    for (let i = 0; i < 16; i++) await flush();
    third.release();
    for (let i = 0; i < 8; i++) await flush();
    const wallpaper = server.wallpaper;
    assert.equal(
      wallpaper.status === 'ok' ? wallpaper.content_hash : null,
      'h-OLD',
      'после restore-отката на сервере прежняя картинка',
    );
    assert.equal(calls.uploads.length, 2, 'лишней загрузки после отката нет');
    assert.equal(
      (globalThis as any).document.body.findAll('dialog-backdrop').length,
      0,
      'после завершения restore-отката диалог закрыт',
    );
  });

  it('исключение в обновлении раздела при restore-откате: busy не залипает, restore отслеживается, кнопки доступны', async () => {
    const { errText } = await import('../src/renderer/lib/dom.js');
    const failure = new Error('Сервер недоступен для картинки.');
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('OLD', 'h-OLD'),
    });
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(calls.removes, 1, 'удаление прошло');
    assert.equal(server.wallpaper.status, 'none');

    // Сервер пропал, а обновление раздела «Оформление» падает на первом же
    // вызове в начале restore-отката: busy-состояние не должно залипнуть, а
    // restore обязан остаться отслеживаемой записью (замечание круга 3,
    // 5b06611e).
    server.failWallpaperUpload = failure;
    const preview = wallpaperPreview(backdrop);
    const originalRemoveAttribute = preview.removeAttribute.bind(preview);
    let refreshThrows = 0;
    preview.removeAttribute = (name: string) => {
      if (refreshThrows === 0) {
        refreshThrows += 1;
        throw new Error('Сбой обновления раздела «Оформление».');
      }
      originalRemoveAttribute(name);
    };
    const originalError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      footerButton(backdrop, 'Отмена').click();
      for (let i = 0; i < 10; i++) await flush();

      assert.equal(refreshThrows, 1, 'обновление раздела во время restore упало один раз');
      assert.equal(logged.length, 1, 'сбой обновления раздела залогирован');
      assert.equal(
        (globalThis as any).document.body.findAll('dialog-backdrop').length,
        1,
        'неудачный restore-откат не закрывает диалог',
      );
      assert.equal(
        footerError(backdrop),
        errText(failure),
        'в футере ошибка restore, а не сбоя обновления раздела',
      );
      assert.equal(calls.uploads.length, 1, 'откат попытался вернуть прежние байты');
      assert.equal(calls.uploads[0]?.data_base64, 'OLD');
      assert.equal(server.wallpaper.status, 'none', 'на сервере картинки всё ещё нет');
      assert.equal(
        sectionButton(backdrop, 'Загрузить…').disabled,
        false,
        'после отказа restore контролы раздела снова доступны (busy не залип)',
      );

      // Сервер вернулся: повторная «Отмена» доносит снимок и закрывает диалог.
      server.failWallpaperUpload = undefined;
      footerButton(backdrop, 'Отмена').click();
      for (let i = 0; i < 12; i++) await flush();
      assert.equal(calls.uploads.length, 2, 'повторный откат загрузил прежнюю картинку');
      const restoredWallpaper = server.wallpaper as { status: string; content_hash?: string };
      assert.equal(
        restoredWallpaper.status === 'ok' ? restoredWallpaper.content_hash : null,
        'h-OLD',
        'на сервере снова прежняя картинка',
      );
      assert.equal(
        (globalThis as any).document.body.findAll('dialog-backdrop').length,
        0,
        'после успешного отката диалог закрыт',
      );
    } finally {
      console.error = originalError;
    }
  });

  it('исключение в обновлении раздела не прерывает успешный restore-откат картинки', async () => {
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('OLD', 'h-OLD'),
    });
    sectionButton(backdrop, 'Убрать картинку').click();
    await flush();
    assert.equal(calls.removes, 1, 'удаление прошло');

    const preview = wallpaperPreview(backdrop);
    const originalRemoveAttribute = preview.removeAttribute.bind(preview);
    let refreshThrows = 0;
    preview.removeAttribute = (name: string) => {
      if (refreshThrows === 0) {
        refreshThrows += 1;
        throw new Error('Сбой обновления раздела «Оформление».');
      }
      originalRemoveAttribute(name);
    };
    const originalError = console.error;
    console.error = () => undefined;
    try {
      footerButton(backdrop, 'Отмена').click();
      for (let i = 0; i < 14; i++) await flush();

      assert.equal(refreshThrows, 1, 'обновление раздела во время restore упало один раз');
      assert.equal(calls.uploads.length, 1, 'restore-откат загрузил прежние байты');
      assert.equal(calls.uploads[0]?.data_base64, 'OLD');
      const restoredWallpaper = server.wallpaper as { status: string; content_hash?: string };
      assert.equal(
        restoredWallpaper.status === 'ok' ? restoredWallpaper.content_hash : null,
        'h-OLD',
        'на сервере снова прежняя картинка',
      );
      assert.equal(
        (globalThis as any).document.body.findAll('dialog-backdrop').length,
        0,
        'исключение в обновлении раздела не прерывает успешный откат — диалог закрыт',
      );
    } finally {
      console.error = originalError;
    }
  });

  it('сбой обновления раздела в pickWallpaper: busy сброшен, загрузка завершена, кнопки доступны', async () => {
    const { backdrop, calls, server } = await openDialog('appearance');
    installFakeWallpaperPipeline();
    const preview = wallpaperPreview(backdrop);
    const originalRemoveAttribute = preview.removeAttribute.bind(preview);
    let refreshThrows = 0;
    preview.removeAttribute = (name: string) => {
      if (refreshThrows === 0) {
        refreshThrows += 1;
        throw new Error('Сбой обновления раздела «Оформление».');
      }
      originalRemoveAttribute(name);
    };
    const originalError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      sectionButton(backdrop, 'Загрузить…').click();
      for (let i = 0; i < 16; i++) await flush();

      assert.equal(refreshThrows, 1, 'обновление раздела на старте загрузки упало один раз');
      assert.equal(logged.length, 1, 'сбой обновления раздела залогирован');
      assert.equal(calls.uploads.length, 1, 'загрузка картинки дошла до сервера');
      assert.equal(server.wallpaper.status, 'ok', 'картинка сохранена на сервере');
      assert.equal(
        sectionButton(backdrop, 'Загрузить…').disabled,
        false,
        'busy сброшен — «Загрузить…» снова доступна',
      );
      assert.equal(
        sectionButton(backdrop, 'Убрать картинку').disabled,
        false,
        'картинка есть — «Убрать картинку» доступна',
      );
    } finally {
      console.error = originalError;
    }
  });

  it('сбой обновления раздела в dropWallpaper: busy сброшен, удаление завершено, кнопки доступны', async () => {
    const { backdrop, calls, server } = await openDialog('appearance', {
      wallpaper: okWallpaper('OLD', 'h-OLD'),
    });
    const preview = wallpaperPreview(backdrop);
    let refreshThrows = 0;
    let srcValue = preview.src;
    Object.defineProperty(preview, 'src', {
      configurable: true,
      get: () => srcValue,
      set: (value: string) => {
        if (refreshThrows === 0) {
          refreshThrows += 1;
          throw new Error('Сбой обновления раздела «Оформление».');
        }
        srcValue = value;
      },
    });
    const originalError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      sectionButton(backdrop, 'Убрать картинку').click();
      for (let i = 0; i < 16; i++) await flush();

      assert.equal(refreshThrows, 1, 'обновление раздела на старте удаления упало один раз');
      assert.equal(logged.length, 1, 'сбой обновления раздела залогирован');
      assert.equal(calls.removes, 1, 'удаление картинки дошло до сервера');
      assert.equal(server.wallpaper.status, 'none', 'картинка удалена на сервере');
      assert.equal(
        sectionButton(backdrop, 'Загрузить…').disabled,
        false,
        'busy сброшен — «Загрузить…» снова доступна',
      );
      assert.equal(
        sectionButton(backdrop, 'Убрать картинку').disabled,
        true,
        'картинки нет — «Убрать картинку» недоступна',
      );
    } finally {
      console.error = originalError;
    }
  });
});
