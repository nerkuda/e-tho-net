/**
 * Юнит-тесты общих помощников серверных тестов (`process-helpers.ts`).
 *
 * Регресс ошибки ebe37163: `waitProcessClose` на уже закрытом процессе
 * обязан резолвиться сразу с кодом/сигналом `close`, а не ждать тайм-аута.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';

import { waitProcessClose } from './process-helpers.js';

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
