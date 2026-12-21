/**
 * Общие помощники серверных тестов для дочерних процессов и временных
 * каталогов (ошибка ebe37163, класс 4902596a).
 *
 * - {@link removeTempDir} — уборка временного каталога с повторами: на Windows
 *   `_system.db` может ещё мгновение удерживаться антивирусом/индексатором
 *   (EBUSY/EPERM/ENOTEMPTY).
 * - {@link watchTransportClose} — ожидание `close` stdio-транспорта SDK с
 *   тайм-аутом и диагностикой (pid, stderr-хвост): в ветке SIGKILL
 *   `StdioClientTransport.close()` возвращается до фактического `close`
 *   дочернего процесса. Хук ставится до `connect`, поэтому тайм-аут
 *   отсчитывается от установки хука и включает старт tsx (ошибка 507c9549).
 * - {@link waitProcessClose} — ожидание именно `close` (exit + закрытые
 *   stdio-потоки), а не `exit`, с тайм-аутом и диагностикой.
 */

import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';

import type { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/**
 * Повторы уборки временного каталога. Node применяет к `maxRetries` линейный
 * backoff: `retryDelay * (1 + 2 + ... + maxRetries)`. При 10 × 50 мс это
 * 50 * 55 = 2750 мс (~2.75 с) суммарного ожидания — достаточно для
 * кратковременных удержаний антивирусом/индексатором, но без прежних 21 с
 * (20 × 100 мс: 100 * 210 = 21000 мс).
 */
export const TEMP_DIR_MAX_RETRIES = 10;
export const TEMP_DIR_RETRY_DELAY_MS = 50;

/** Удалить временный каталог с повторами (см. TEMP_DIR_MAX_RETRIES). */
export function removeTempDir(dir: string): void {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: TEMP_DIR_MAX_RETRIES,
    retryDelay: TEMP_DIR_RETRY_DELAY_MS,
  });
}

/**
 * Сколько ждать `close` stdio-транспорта с момента установки хука.
 * Таймер стартует до `connect` (хук обязан обернуть `onclose` до
 * `Protocol.connect`) и потому включает запуск дочернего `etn mcp` через
 * `node --import tsx`, обмен и закрытие: под полным параллельным прогоном
 * на Windows старт tsx и работа занимали >10 с (ошибка 507c9549), поэтому
 * запас 30 с — как HANDSHAKE_TIMEOUT_MS в mcp-stdio.test.ts.
 */
export const TRANSPORT_CLOSE_TIMEOUT_MS = 30_000;

/** Длина stderr-хвоста в диагностике тайм-аута. */
const STDERR_TAIL_CHARS = 500;

export interface WatchTransportCloseOptions {
  /** Тайм-аут ожидания `close`, мс (по умолчанию TRANSPORT_CLOSE_TIMEOUT_MS). */
  timeoutMs?: number;
}

/**
 * Дождаться фактического `close` дочернего процесса SDK-транспорта с
 * тайм-аутом. Хук ставится ДО `connect`: `Protocol.connect` оборачивает
 * существующий `onclose`, а транспорт вызывает его по событию `close`
 * дочернего процесса. Тайм-аут по умолчанию — TRANSPORT_CLOSE_TIMEOUT_MS
 * (30 с): отсчёт идёт от вызова до `close` и покрывает запуск tsx-подпроцесса
 * (507c9549). По тайм-ауту — reject с pid и stderr-хвостом, чтобы
 * зависание давало доменную диагностику, а не общий тайм-аут теста.
 */
export function watchTransportClose(
  transport: StdioClientTransport,
  options: WatchTransportCloseOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? TRANSPORT_CLOSE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let stderrTail = '';
    const stderr = transport.stderr;
    const onStderr = (chunk: Buffer | string): void => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
    };
    stderr?.on('data', onStderr);
    const previous = transport.onclose;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      stderr?.off('data', onStderr);
    };
    timer = setTimeout(() => {
      timer = null;
      if (settled) return;
      settled = true;
      cleanup();
      const pid = transport.pid;
      const tail = stderrTail.trim().slice(-STDERR_TAIL_CHARS);
      reject(
        new Error(
          `timed out waiting for stdio transport close (pid=${
            pid === null || pid === undefined ? 'unknown' : String(pid)
          }, ${timeoutMs} ms)${tail === '' ? '' : `; stderr: ${tail}`}`,
        ),
      );
    }, timeoutMs);
    transport.onclose = () => {
      if (settled) {
        previous?.();
        return;
      }
      settled = true;
      cleanup();
      try {
        previous?.();
      } finally {
        resolve();
      }
    };
  });
}

/** Сколько ждать `close` дочернего процесса по умолчанию. */
export const PROCESS_CLOSE_TIMEOUT_MS = 10_000;

export interface WaitProcessCloseOptions {
  /** Тайм-аут ожидания `close`, мс (по умолчанию PROCESS_CLOSE_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Имя процесса для диагностики тайм-аута. */
  label?: string;
  /** Поставщик stderr-хвоста для диагностики тайм-аута. */
  stderr?: () => string;
}

/**
 * Процесс уже полностью закрыт? `exitCode`/`signalCode` выставляются на
 * `exit`, но `close` наступает позже, пока stdio-пайпы держит внук; поэтому
 * одних кодов недостаточно — потоки тоже должны быть уничтожены.
 */
function isProcessClosed(child: ChildProcess): boolean {
  if (child.exitCode === null && child.signalCode === null) return false;
  return [child.stdin, child.stdout, child.stderr].every(
    (stream) => stream === null || stream.destroyed,
  );
}

/**
 * Дождаться именно `close` дочернего процесса (exit + закрытые stdio-потоки).
 * `exit` наступает раньше `close`, если stdio-пайпы унаследовал внук: дочерний
 * процесс уже завершён, а читать его вывод и удалять каталог данных ещё нельзя.
 * Если процесс уже закрыт до вызова, резолвим сразу (`close` не повторится).
 */
export function waitProcessClose(
  child: ChildProcess,
  options: WaitProcessCloseOptions = {},
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const timeoutMs = options.timeoutMs ?? PROCESS_CLOSE_TIMEOUT_MS;
  const label = options.label ?? 'child process';
  if (isProcessClosed(child)) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      resolve({ code, signal });
    };
    timer = setTimeout(() => {
      timer = null;
      if (settled) return;
      settled = true;
      child.off('close', onClose);
      const tail = (options.stderr?.() ?? '').trim().slice(-STDERR_TAIL_CHARS);
      reject(
        new Error(
          `timed out waiting for close of ${label} (pid=${String(child.pid)}, ${timeoutMs} ms)${
            tail === '' ? '' : `; stderr: ${tail}`
          }`,
        ),
      );
    }, timeoutMs);
    child.once('close', onClose);
  });
}
