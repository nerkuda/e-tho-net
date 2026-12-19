/**
 * Типы для `gen-hotkeys-doc.mjs` (генератор страницы «Горячие клавиши» из
 * реестра действий, требование 812420d1, ADR 3748f368, задача 09708dad).
 * Нужны юнит-тесту `tests/hotkeys-doc.test.ts`: скрипт — `.mjs`, поэтому без
 * декларации TypeScript не выводит его экспорты.
 */

export declare const HOTKEYS_LANGS: readonly string[];

/** Строка действия в модели страницы. */
export interface HotkeysActionModel {
  readonly id: string;
  readonly title: string;
  /** Подписи сочетаний (уже через `formatChord`); у жеста и действия без сочетания пусто. */
  readonly chords: readonly string[];
  readonly gesture: boolean;
  /**
   * Переназначается ли действие в редакторе сочетаний. `false` — механизм
   * (`list.add`): строка помечается «не переназначается»; в редактор не попадает.
   */
  readonly reassignable: boolean;
}

/** Область: глобальная или локальный контекст диспетчера. */
export interface HotkeysScopeModel {
  readonly id: string;
  readonly titleKey: string;
  readonly title: string;
  readonly isGlobal: boolean;
  readonly actions: readonly HotkeysActionModel[];
  /** Действий реестра в группе, включая слитые OS-двойники (счётчик снимка). */
  readonly registryActions: number;
  /** Жестов реестра в группе (снимок). */
  readonly registryGestures: number;
}

/** Счётчики снимка покрытия. */
export interface HotkeysCoverage {
  readonly actions: number;
  /** Строк в таблицах: действия реестра без слитых OS-двойников. */
  readonly rows: number;
  /** Сколько OS-двойников слито с базовыми строками. */
  readonly merged: number;
  readonly scopes: number;
  readonly global: number;
  readonly local: number;
  /** Действия с непустым набором умолчаний (без жестов). */
  readonly withChords: number;
  readonly gestures: number;
  /** Действия без сочетаний, кроме жестов: законная запись (ADR fc1f92c9), не ошибка. */
  readonly missing: number;
}

/** Вход модели для фикстур: минимальная форма записи реестра. */
export interface HotkeysSourceAction {
  readonly id: string;
  readonly titleKey: string;
  readonly scopeTitleKey: string;
  readonly scope: string;
  readonly defaultChords: readonly string[];
  readonly gesture?: boolean;
}

/** Готовая модель страницы выбранного языка. */
export interface HotkeysModel {
  readonly lang: string;
  /** Статичные подписи страницы выбранного языка. */
  readonly labels: Readonly<Record<string, string>>;
  readonly scopes: readonly HotkeysScopeModel[];
  readonly coverage: HotkeysCoverage;
}

export declare function assertTranslations(keys: readonly string[]): void;
export declare function buildHotkeysModel(
  lang?: string,
  actions?: readonly HotkeysSourceAction[],
): HotkeysModel;
export declare function renderHotkeysDoc(model: HotkeysModel): string;
export declare function buildHotkeysDoc(lang?: string): string;

export interface HotkeysCliOptions {
  readonly lang: string;
  readonly out: string | null;
  readonly help: boolean;
}

export declare function parseArgs(argv: readonly string[]): HotkeysCliOptions;
export declare function main(argv?: readonly string[]): number;
