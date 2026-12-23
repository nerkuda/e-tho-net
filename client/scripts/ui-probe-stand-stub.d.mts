/**
 * Типы для `ui-probe-stand-stub.mjs` (штатный стендовый стаб собранного main,
 * ошибка e0c0ef0c, круг 2). Нужны юнит-тестам `tests/ui-probe-stand.test.ts`.
 */

export declare const STUB_MARK: string;
export declare const STUB_MARK_END: string;
export declare const STUB_SOURCE: string;
export declare const STUB_REPLACEMENTS: [string, string][];
export declare const STUB_ONLY_ENV_VARS: string[];
export declare const STUB_MANAGED_ENV_VARS: string[];
export declare const DIALOG_QUEUE_MODES: string[];

export declare function patchMainSource(text: string): string;
export declare function buildDialogQueue(
  spec: unknown,
  ctx?: { dataDir?: string; workDir?: string },
): unknown;
export declare function buildShellQueue(spec: unknown): unknown;
export declare function prepareStubApp(options: {
  outSourceDir: string;
  appDir: string;
  clientDir: string;
  repoRoot: string;
}): { mainFile: string; outDir: string; appDir: string };
export declare function stubEnvKeys(env: Record<string, unknown> | null | undefined): string[];
