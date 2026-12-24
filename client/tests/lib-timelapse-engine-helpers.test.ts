/**
 * Юнит-тесты хелперов движка таймлапса (`lib/timelapse/engine.ts`), вынесенных
 * из DOM-адаптера для проверки в Node: подпись типа связи по наведению
 * (ревизия 3: связь без типа подписи не имеет — баг `linkTypeName(null)`) и
 * отрисовка иконки облачка, включая дефолтный глиф `'default'` (З.5).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { drawCloudIcon, linkTypeLabel } from '../src/renderer/lib/timelapse/engine.js';

describe('linkTypeLabel (подпись связи только для назначенного типа, З.2)', () => {
  const linkTypes = [
    { id: 'root', name_forward: 'Основной тип' },
    { id: 't-depends', name_forward: 'зависит от' },
    { id: 't-empty', name_forward: '   ' },
  ];

  it('связь без типа (typeId === null) не получает подпись — корневой тип не подставляется', () => {
    assert.equal(linkTypeLabel(null, linkTypes), null);
  });

  it('связь с назначенным типом подписывается его прямым именем', () => {
    assert.equal(linkTypeLabel('t-depends', linkTypes), 'зависит от');
    assert.equal(linkTypeLabel('root', linkTypes), 'Основной тип');
  });

  it('неизвестный/удалённый тип и пустое имя — подписи нет', () => {
    assert.equal(linkTypeLabel('missing', linkTypes), null);
    assert.equal(linkTypeLabel('t-empty', linkTypes), null);
    assert.equal(linkTypeLabel('t-depends', []), null);
  });
});

describe('drawCloudIcon (иконка детального облачка, З.5)', () => {
  interface DrawCall {
    img: unknown;
    args: number[];
  }

  function fakeCtx(calls: { text: string[]; drawn: DrawCall[] }) {
    const ctx = {
      save(): void {},
      restore(): void {},
      fillText(text: string): void {
        calls.text.push(text);
      },
      drawImage(img: unknown, ...args: number[]): void {
        calls.drawn.push({ img, args });
      },
      font: '',
      textAlign: '',
      textBaseline: '',
      fillStyle: '',
    };
    return ctx as unknown as CanvasRenderingContext2D;
  }

  it("иконка 'default' (дефолтное облачко формы v1) рисуется растром и возвращает true", () => {
    const calls = { text: [] as string[], drawn: [] as DrawCall[] };
    const raster = { naturalWidth: 64, naturalHeight: 64, width: 64, height: 64 };
    let requested = 0;
    const drawn = drawCloudIcon(
      fakeCtx(calls),
      { kind: 'default', text: '' },
      100,
      50,
      18,
      '#5c6675',
      () => {
        requested += 1;
        return raster as unknown as HTMLImageElement;
      },
    );
    assert.equal(drawn, true, 'иконка дефолтного глифа отрисована');
    assert.equal(requested, 1, 'растр дефолтной иконки запрошен');
    assert.equal(calls.drawn.length, 1);
    assert.equal(calls.drawn[0]?.img, raster);
    // Квадрат 18×18 с центром (100, 50): левый верхний угол (91, 41), сторона 18.
    assert.deepEqual(calls.drawn[0]?.args, [91, 41, 18, 18]);
    assert.deepEqual(calls.text, []);
  });

  it('пока растр дефолтной иконки не готов — иконка не рисуется и возвращает false', () => {
    const calls = { text: [] as string[], drawn: [] as DrawCall[] };
    const drawn = drawCloudIcon(
      fakeCtx(calls),
      { kind: 'default', text: '' },
      0,
      0,
      18,
      '#5c6675',
      () => null,
    );
    assert.equal(drawn, false);
    assert.equal(calls.drawn.length, 0);
  });

  it("эмодзи рисуется текстом по центру; пустой эмодзи и нулевой размер — false", () => {
    const calls = { text: [] as string[], drawn: [] as DrawCall[] };
    const ctx = fakeCtx(calls);
    assert.equal(
      drawCloudIcon(ctx, { kind: 'emoji', text: '💡' }, 30, 40, 16, '#111111', () => null),
      true,
    );
    assert.deepEqual(calls.text, ['💡']);
    assert.equal(
      drawCloudIcon(ctx, { kind: 'emoji', text: '' }, 30, 40, 16, '#111111', () => null),
      false,
    );
    assert.equal(
      drawCloudIcon(ctx, { kind: 'emoji', text: '💡' }, 30, 40, 0, '#111111', () => null),
      false,
    );
  });
});
