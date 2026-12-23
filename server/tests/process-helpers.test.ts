/**
 * Юнит-тесты общих помощников серверных тестов (`process-helpers.ts`).
 *
 * Регресс ошибки ebe37163: `waitProcessClose` на уже закрытом процессе
 * обязан резолвиться сразу с кодом/сигналом `close`, а не ждать тайм-аута.
 * Регресс ошибки 507c9549: тайм-аут `watchTransportClose` по умолчанию
 * обязан покрывать медленный старт дочернего `etn mcp` через `tsx` (>10 с),
 * иначе под полным параллельным прогоном на Windows таймер срабатывает
 * раньше `onclose`.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, it, mock } from 'node:test';

import type { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import {
  TRANSPORT_CLOSE_TIMEOUT_MS,
  waitProcessClose,
  watchTransportClose,
} from './process-helpers.js';

describe('process-helpers: waitProcessClose для уже закрытого процесса', () => {
  it('уже закрытый процесс: резолв сразу, без ожидания тайм-аута', { timeout: 3_000 }, async () => {
    const child = spawn(process.execPath, ['-e', 'process.exit(3)'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    await new Promise<void>((resolve) => child.once('close', () => resolve()));

    const startedAt = Date.now();
    const result = await waitProcessClose(child, {
      label: 'already closed fixture',
      timeoutMs: 400,
    });
    const elapsedMs = Date.now() - startedAt;
    assert.deepEqual(result, { code: 3, signal: null });
    assert.ok(elapsedMs < 200, `ожидали мгновенный резолв, прошло ${elapsedMs} мс`);
  });
});

describe('process-helpers: watchTransportClose — запас на медленный старт tsx (507c9549)', () => {
  it('onclose через 10.2 с: тайм-аут по умолчанию не срабатывает раньше onclose', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    let timeoutError: Error | null = null;
    try {
      const stderr = new PassThrough();
      const fake = {
        onclose: undefined,
        pid: 4321,
        stderr,
      } as unknown as StdioClientTransport;
      const closed = watchTransportClose(fake).catch((error: unknown) => {
        timeoutError = error instanceof Error ? error : new Error(String(error));
      });
      // Хук ставится до `connect` и таймер стартует до запуска дочернего
      // `etn mcp`: под полным параллельным прогоном на Windows старт tsx и
      // обмен занимали >10 с от установки хука до `onclose` (507c9549).
      mock.timers.tick(10_200);
      fake.onclose?.();
      await closed;
    } finally {
      mock.timers.reset();
    }
    assert.equal(
      timeoutError,
      null,
      `тайм-аут сработал раньше onclose: ${(timeoutError as Error | null)?.message ?? ''}`,
    );
    assert.ok(
      TRANSPORT_CLOSE_TIMEOUT_MS >= 30_000,
      `тайм-аут по умолчанию ${TRANSPORT_CLOSE_TIMEOUT_MS} мс не покрывает старт tsx (>10 с) с запасом`,
    );
  });
});
