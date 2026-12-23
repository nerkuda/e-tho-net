/**
 * Unit tests for the «open externally» target classification (main process).
 * Pure TS — no Electron runtime required. Guards the URL-attachment/property
 * open path: local paths and file:// go to shell.openPath, web and custom
 * registered protocols (obsidian://, …) to shell.openExternal, dangerous
 * schemes are refused with a machine-readable code (пользовательский текст
 * собирает рендерер по словарю — ошибка e0c0ef0c).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { classifyOpenTarget } from '../src/main/ipc/open-target.js';

/** Narrows the union to the `refused` variant and returns it. */
function refused(raw: string): Extract<ReturnType<typeof classifyOpenTarget>, { kind: 'refused' }> {
  const res = classifyOpenTarget(raw);
  assert.equal(res.kind, 'refused');
  if (res.kind !== 'refused') throw new Error('expected the refused variant');
  return res;
}

describe('classifyOpenTarget', () => {
  it('classifies web and custom-protocol URLs as external', () => {
    assert.deepEqual(classifyOpenTarget('https://example.com/page?x=1'), {
      kind: 'external',
      url: 'https://example.com/page?x=1',
    });
    assert.deepEqual(classifyOpenTarget('  http://localhost:3000  '), {
      kind: 'external',
      url: 'http://localhost:3000',
    });
    assert.deepEqual(classifyOpenTarget('obsidian://open?vault=myvault'), {
      kind: 'external',
      url: 'obsidian://open?vault=myvault',
    });
    assert.deepEqual(classifyOpenTarget('mailto:someone@example.com'), {
      kind: 'external',
      url: 'mailto:someone@example.com',
    });
  });

  it('classifies Windows/UNC paths as local paths', () => {
    assert.deepEqual(classifyOpenTarget('C:\\docs\\report.pdf'), {
      kind: 'path',
      path: 'C:\\docs\\report.pdf',
    });
    assert.deepEqual(classifyOpenTarget('C:/docs/report.pdf'), {
      kind: 'path',
      path: 'C:/docs/report.pdf',
    });
    // A drive letter without a separator looks like a 1-char scheme — still a path.
    assert.deepEqual(classifyOpenTarget('C:docs\\report.pdf'), {
      kind: 'path',
      path: 'C:docs\\report.pdf',
    });
    assert.deepEqual(classifyOpenTarget('\\\\server\\share\\file.txt'), {
      kind: 'path',
      path: '\\\\server\\share\\file.txt',
    });
    // No scheme at all — treated as a (relative) path, openPath reports errors.
    assert.deepEqual(classifyOpenTarget('docs/report.pdf'), {
      kind: 'path',
      path: 'docs/report.pdf',
    });
  });

  it('decodes file:// URLs into local paths', () => {
    const decoded = classifyOpenTarget('file:///C:/My%20Docs/report.pdf');
    assert.equal(decoded.kind, 'path');
    if (decoded.kind !== 'path') return;
    assert.ok(!decoded.path.includes('%20'), 'percent-encoding is decoded');
    // Exact path spelling is platform-specific; the project targets Windows.
    if (process.platform === 'win32') {
      assert.equal(decoded.path, 'C:\\My Docs\\report.pdf');
      const unc = classifyOpenTarget('file://server/share/file.txt');
      assert.deepEqual(unc, { kind: 'path', path: '\\\\server\\share\\file.txt' });
    }
  });

  it('refuses dangerous schemes and empty input with a code', () => {
    assert.deepEqual(refused('javascript:alert(1)'), {
      kind: 'refused',
      code: 'protocol_unsupported',
      scheme: 'javascript',
    });
    assert.deepEqual(refused('data:text/html,hi'), {
      kind: 'refused',
      code: 'protocol_unsupported',
      scheme: 'data',
    });
    assert.deepEqual(refused('vbscript:msgbox'), {
      kind: 'refused',
      code: 'protocol_unsupported',
      scheme: 'vbscript',
    });
    assert.deepEqual(refused('blob:https://x'), {
      kind: 'refused',
      code: 'protocol_unsupported',
      scheme: 'blob',
    });
    assert.deepEqual(refused('   '), { kind: 'refused', code: 'empty_target' });
    // A file URL that cannot decode to a path is refused, not opened.
    assert.deepEqual(refused('file://bad host'), { kind: 'refused', code: 'invalid_file_url' });
  });
});
