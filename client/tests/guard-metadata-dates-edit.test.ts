/**
 * Сторож ручной правки дат метаданных (волна 24б, ошибка a1b2ea26,
 * требование 233d7c63).
 *
 * Правила (редактируемые «Дата создания»/«Дата изменения» в редакторе мысли и
 * связи, только для чтения — в диалогах типов/свойств):
 * 1. Блок «Метаданные» (`lib/metadata.ts`): правка даты — только фасад
 *    `fieldInput({ type: 'datetime-local', step: 1 })`; двойной клик
 *    включается лишь при `editableDates` и поднимает контекст клавиатуры
 *    реестра (`metadata.date.save`/`metadata.date.cancel`), локального
 *    перехвата `keydown` нет; до сервера отсекаются будущее и «дата изменения
 *    раньше даты создания»; `buildMetadataBlock`/`buildMetadataRows` (диалоги)
 *    правку не включают.
 * 2. Вкладка редактора (`editor/metadata-tab.ts`): строит блок с
 *    `editableDates: true` и `onSaveDate`, раскладывая поле в
 *    `created_at`/`updated_at`, и сохраняет через `saveEditorMetadataDates`.
 * 3. Редактор (`editor/editor.ts`): `saveEditorMetadataDates` идёт штатным
 *    путём `saveThought`/`saveLink`; live-обновление открытой мысли и связи
 *    достраивает миллисекундные штампы дат через `dateChangeStamps`.
 * 4. Live-слой: роутер кэша (`lib/live/event-router.ts`) патчит даты со
 *    штампами и инвалидирует состав отбора (`viewComposition`) при смене
 *    `created_at`/`updated_at`; main-апплаер (`main/realtime/applier.ts`)
 *    кладёт штампы в кэш; редьюсер таймлапса (`lib/timelapse/live.ts`)
 *    переносит ручные даты в строки истории и требует ресинка.
 * 5. Сервер: `created_at`/`updated_at` — поля DTO (`shared`), REST-контрактов
 *    (zod и карты `from`), маршрутов (через `resolveMetadataDate`), домена
 *    (`resolveMetadataDates` + `assertMetadataDatesOrder` в обоих сервисах);
 *    валидаторы объявлены в `domain/history-date.ts`.
 *
 * Самопроверка: логика — чистые детекторы над текстами источников; таблица
 * `SELF_CHECK_CASES` даёт по одному «должно краснить» на каждое правило и
 * каждую ветвь детектора (включая ветки «не найден» и обе стороны составных
 * подусловий; ожидается точный единственный перечень нарушений), а
 * `SELF_CHECK_BASELINE` держит имена кейсов двусторонне (снятый кейс и кейс
 * вне линии — красный). Чистый образец обязан проходить без нарушений. Якоря
 * самопроверки — блок `self-source-anchors` + `selfSourceAnchorSuite`.
 *
 * Граница. Сторож статический: синтаксис и типы держит `typecheck`, поведение
 * живого обновления и серверного контракта — `metadata-dates-edit.test.ts`,
 * `metadata-dates-live.test.ts`, `server/tests/metadata-dates.test.ts`;
 * сквозной GUI-сценарий (двойной клик, календарь) — живой стенд.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { selfSourceAnchorSuite, stripSourceComments } from './guard-helpers.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

/** Тексты источников, которые разбирает сторож. */
interface MetadataDatesSources {
  metadata: string;
  metadataTab: string;
  editor: string;
  router: string;
  applier: string;
  timelapseLive: string;
  sharedThought: string;
  sharedLink: string;
  historyDate: string;
  thoughtRoute: string;
  linkRoute: string;
  thoughtService: string;
  linkService: string;
  contracts: string;
}

function readSource(...parts: string[]): string {
  return readFileSync(resolve(REPO_ROOT, ...parts), 'utf8');
}

/** Реальные исходники репозитория. */
function realSources(): MetadataDatesSources {
  return {
    metadata: readSource('client', 'src', 'renderer', 'lib', 'metadata.ts'),
    metadataTab: readSource('client', 'src', 'renderer', 'editor', 'metadata-tab.ts'),
    editor: readSource('client', 'src', 'renderer', 'editor', 'editor.ts'),
    router: readSource('client', 'src', 'renderer', 'lib', 'live', 'event-router.ts'),
    applier: readSource('client', 'src', 'main', 'realtime', 'applier.ts'),
    timelapseLive: readSource('client', 'src', 'renderer', 'lib', 'timelapse', 'live.ts'),
    sharedThought: readSource('shared', 'src', 'types', 'thought.ts'),
    sharedLink: readSource('shared', 'src', 'types', 'link.ts'),
    historyDate: readSource('server', 'src', 'domain', 'history-date.ts'),
    thoughtRoute: readSource('server', 'src', 'routes', 'thoughts.ts'),
    linkRoute: readSource('server', 'src', 'routes', 'links.ts'),
    thoughtService: readSource('server', 'src', 'domain', 'thought-service.ts'),
    linkService: readSource('server', 'src', 'domain', 'link-service.ts'),
    contracts: readSource('server', 'src', 'contracts.ts'),
  };
}

/** Число вхождений подстроки. */
function countOf(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

/** Тело функции верхнего уровня (`export [async] function Имя(...) { … }`). */
function topLevelBody(source: string, name: string): string {
  const re = new RegExp(`(?:export\\s+)?(?:async\\s+)?function ${name}\\([\\s\\S]*?\\n\\}`);
  return re.exec(source)?.[0] ?? '';
}

/** Тело экспортируемого интерфейса. */
function interfaceBody(source: string, name: string): string {
  const re = new RegExp(`export interface ${name} [\\s\\S]*?\\n\\}`);
  return re.exec(source)?.[0] ?? '';
}

/** Срез ветки `switch` от `start` до `end`. */
function branchBody(source: string, start: string, end: string): string {
  const i = source.indexOf(start);
  if (i < 0) return '';
  const j = source.indexOf(end, i + start.length);
  return j < 0 ? '' : source.slice(i, j);
}

/** Нарушения правила ручной правки дат метаданных. */
function metadataDatesEditViolations(input: MetadataDatesSources): string[] {
  const v: string[] = [];
  const metadata = stripSourceComments(input.metadata);
  const metadataTab = stripSourceComments(input.metadataTab);
  const editor = stripSourceComments(input.editor);
  const router = stripSourceComments(input.router);
  const applier = stripSourceComments(input.applier);
  const timelapseLive = stripSourceComments(input.timelapseLive);
  const sharedThought = stripSourceComments(input.sharedThought);
  const sharedLink = stripSourceComments(input.sharedLink);
  const historyDate = stripSourceComments(input.historyDate);
  const thoughtRoute = stripSourceComments(input.thoughtRoute);
  const linkRoute = stripSourceComments(input.linkRoute);
  const thoughtService = stripSourceComments(input.thoughtService);
  const linkService = stripSourceComments(input.linkService);
  const contracts = stripSourceComments(input.contracts);

  // --- 1. Блок «Метаданные» ------------------------------------------------
  const block = topLevelBody(metadata, 'createMetadataBlock');
  if (block === '') {
    v.push('metadata: createMetadataBlock не найден');
  } else {
    if (!/fieldInput\(\{\s*type: 'datetime-local',\s*step: 1,/.test(block)) {
      v.push('metadata: поле даты строится не фасадом fieldInput({ type: datetime-local, step: 1 })');
    }
    if (!/if \(datesEditable\) \{[\s\S]*?addEventListener\('dblclick'/.test(block)) {
      v.push('metadata: двойной клик ставится не под условием datesEditable');
    }
    if (!/nextMs > Date\.now\(\)/.test(block) || !/nextMs < createdMs/.test(block)) {
      v.push('metadata: нет клиентской проверки будущего/порядка дат');
    }
    if (
      !/binding\('metadata\.date\.save'/.test(block) ||
      !/binding\('metadata\.date\.cancel'/.test(block)
    ) {
      v.push('metadata: Enter/Escape правки даты не через контекст клавиатуры реестра');
    }
  }
  if (/addEventListener\('keydown'/.test(metadata)) {
    v.push('metadata: локальный keydown-перехват запрещён (только контекст клавиатуры)');
  }
  const buildBlock = topLevelBody(metadata, 'buildMetadataBlock');
  if (buildBlock === '') {
    v.push('metadata: buildMetadataBlock не найден');
  } else if (/editableDates|onSaveDate|datetime-local/.test(buildBlock)) {
    v.push('metadata: buildMetadataBlock (диалоги) включает правку дат');
  }
  const buildRows = topLevelBody(metadata, 'buildMetadataRows');
  if (buildRows === '') {
    v.push('metadata: buildMetadataRows не найден');
  } else if (/editableDates|onSaveDate|datetime-local/.test(buildRows)) {
    v.push('metadata: buildMetadataRows (диалоги) включает правку дат');
  }

  // --- 2. Вкладка «Метаданные» редактора -----------------------------------
  if (
    !/import\s*\{[^}]*saveEditorMetadataDates[^}]*\}\s*from\s*'\.\/editor\.js'/.test(
      metadataTab,
    )
  ) {
    v.push('metadataTab: saveEditorMetadataDates не импортируется из editor');
  }
  if (
    !/createMetadataBlock\(\s*fields\s*,\s*\{\s*editableDates: true,\s*onSaveDate:/.test(
      metadataTab,
    )
  ) {
    v.push('metadataTab: блок строится без editableDates/onSaveDate');
  }
  if (
    !/field === 'created_at' \? \{ created_at: iso \} : \{ updated_at: iso \}/.test(metadataTab)
  ) {
    v.push('metadataTab: дата не раскладывается в created_at/updated_at');
  }

  // --- 3. Редактор ----------------------------------------------------------
  const applyRealtime = topLevelBody(editor, 'applyRealtimeToEditorTarget');
  if (applyRealtime === '') {
    v.push('editor: applyRealtimeToEditorTarget не найден');
  } else if (countOf(applyRealtime, 'dateChangeStamps(') < 2) {
    v.push('editor: live-обновление открытой мысли/связи не достраивает *_ms дат');
  }
  const saveDates = topLevelBody(editor, 'saveEditorMetadataDates');
  if (saveDates === '') {
    v.push('editor: saveEditorMetadataDates не найдена');
  } else if (!/saveThought\(patch\)/.test(saveDates) || !/saveLink\(ctx\.link, patch\)/.test(saveDates)) {
    v.push('editor: saveEditorMetadataDates не идёт через saveThought/saveLink');
  }

  // --- 4. Live-слой ---------------------------------------------------------
  const routerPatch = topLevelBody(router, 'patch');
  if (routerPatch === '') {
    v.push('router: patch не найдена');
  } else if (!/dateChangeStamps\(base\)/.test(routerPatch) || !/\.\.\.stamps/.test(routerPatch)) {
    v.push('router: патч кэша не достраивает *_ms дат');
  }
  const updateKeys = topLevelBody(router, 'thoughtUpdateKeys');
  if (updateKeys === '') {
    v.push('router: thoughtUpdateKeys не найдена');
  } else if (
    !/changes\['created_at'\] !== undefined/.test(updateKeys) ||
    !/changes\['updated_at'\] !== undefined/.test(updateKeys)
  ) {
    v.push('router: thoughtUpdateKeys не инвалидирует состав отбора при ручной правке дат');
  }
  if (countOf(applier, 'dateChangeStamps(event.data.changes)') < 2) {
    v.push('applier: thought.updated/link.updated не достраивают *_ms дат');
  }
  for (const [branchName, start, end] of [
    ['thought.updated', "case 'thought.updated':", "case 'thought.deleted':"],
    ['link.updated', "case 'link.updated':", "case 'link.deleted':"],
  ] as const) {
    const branch = branchBody(timelapseLive, start, end);
    if (branch === '') {
      v.push(`timelapseLive: ветка ${branchName} не найдена`);
      continue;
    }
    if (
      !/changes\.created_at !== undefined/.test(branch) ||
      !/changes\.updated_at !== undefined/.test(branch)
    ) {
      v.push(`timelapseLive: ${branchName} не обрабатывает ручные created_at/updated_at`);
    }
    const resync = /(?:const resync\s*=|resync:)([\s\S]*?)(?:;|rangeAffected)/.exec(branch)?.[1] ?? '';
    if (!/manualCreated/.test(resync) || !/manualUpdated/.test(resync)) {
      v.push(`timelapseLive: ${branchName} не требует ресинка при ручной правке дат`);
    }
  }

  // --- 5. Сервер и общие типы ------------------------------------------------
  const thoughtInput = interfaceBody(sharedThought, 'ThoughtUpdateInput');
  if (!/created_at\?: string;/.test(thoughtInput) || !/updated_at\?: string;/.test(thoughtInput)) {
    v.push('shared: ThoughtUpdateInput без created_at/updated_at');
  }
  const linkInput = interfaceBody(sharedLink, 'LinkUpdateInput');
  if (!/created_at\?: string;/.test(linkInput) || !/updated_at\?: string;/.test(linkInput)) {
    v.push('shared: LinkUpdateInput без created_at/updated_at');
  }
  if (
    !/export function resolveMetadataDate\(/.test(historyDate) ||
    !/export function resolveMetadataDates\(/.test(historyDate) ||
    !/export function assertMetadataDatesOrder\(/.test(historyDate)
  ) {
    v.push('history-date: нет resolveMetadataDate/resolveMetadataDates/assertMetadataDatesOrder');
  }
  if (
    !/resolveMetadataDate\(out\.created_at, 'created_at'\)/.test(thoughtRoute) ||
    !/resolveMetadataDate\(out\.updated_at, 'updated_at'\)/.test(thoughtRoute)
  ) {
    v.push('routes/thoughts: даты не проходят resolveMetadataDate');
  }
  if (
    !/resolveMetadataDate\(input\.created_at, 'created_at'\)/.test(linkRoute) ||
    !/resolveMetadataDate\(input\.updated_at, 'updated_at'\)/.test(linkRoute)
  ) {
    v.push('routes/links: даты не проходят resolveMetadataDate');
  }
  for (const [name, source] of [
    ['thought-service', thoughtService],
    ['link-service', linkService],
  ] as const) {
    if (
      !/resolveMetadataDates\(changes\)/.test(source) ||
      !/assertMetadataDatesOrder\(metadataDates, current\.created_at\)/.test(source)
    ) {
      v.push(`${name}: ручные даты не валидируются/не применяются`);
    }
  }
  if (
    countOf(contracts, 'created_at: z.string().optional()') < 2 ||
    countOf(contracts, 'updated_at: z.string().optional()') < 2
  ) {
    v.push('contracts: z.object мысли/связи без created_at/updated_at');
  }
  if (
    !/created_at: \{ from: \{ kind: 'body' \} \},/.test(contracts) ||
    !/updated_at: \{ from: \{ kind: 'body' \} \},/.test(contracts)
  ) {
    v.push('contracts: карта RestThoughtUpdateBody не прокидывает даты');
  }
  if (
    !/created_at: \{ from: \{ kind: 'body' \}, t: z\.string\(\)\.optional\(\) \}/.test(contracts) ||
    !/updated_at: \{ from: \{ kind: 'body' \}, t: z\.string\(\)\.optional\(\) \}/.test(contracts)
  ) {
    v.push('contracts: карта RestLinkPatch не прокидывает даты');
  }
  return v;
}

/** Чистый синтетический образец: каждое правило выполнено, нарушений нет. */
function cleanSources(): MetadataDatesSources {
  return {
    metadata: `
export function createMetadataBlock(initial, options = {}) {
  const input = fieldInput({ type: 'datetime-local', step: 1, extraClass: 'metadata-date-input' });
  if (!datesEditable || options.onSaveDate === undefined) return;
  if (nextMs > Date.now()) { notice(); }
  if (field === 'updated_at') { if (createdMs !== null && nextMs < createdMs) { notice(); } }
  if (datesEditable) {
    for (const [field, view] of rows) {
      view.value.addEventListener('dblclick', () => startDateEdit(field));
    }
  }
  binding('metadata.date.save', () => true);
  binding('metadata.date.cancel', () => true);
}
export function buildMetadataBlock(fields) {
  return createMetadataBlock(fields).root;
}
export function buildMetadataRows(fields) {
  return root;
}
`,
    metadataTab: `
import { registerTabContent, saveEditorMetadataDates } from './editor.js';
const handle = createMetadataBlock(fields, {
  editableDates: true,
  onSaveDate: (field, iso) =>
    saveEditorMetadataDates(
      slot.ownerType,
      slot.ownerId,
      field === 'created_at' ? { created_at: iso } : { updated_at: iso },
    ),
});
`,
    editor: `
function applyRealtimeToEditorTarget(evt) {
  const dateStamps = dateChangeStamps(fields);
  const updated = withAuthorship({ ...snapshot, ...dateStamps, ...fields });
  const updatedLink = withAuthorship({ ...target.link, ...dateChangeStamps(evt.data.changes), ...evt.data.changes });
}
export async function saveEditorMetadataDates(ownerType, ownerId, patch) {
  if (ownerType === 'thought') return saveThought(patch);
  if (ctx.link === null) return false;
  return saveLink(ctx.link, patch);
}
`,
    router: `
function patch(kind, id, changes, evt, version, extra) {
  const base = asPatch(changes);
  const stamps = dateChangeStamps(base);
  const merged = { ...stamps, ...base };
  return [kind];
}
export function thoughtUpdateKeys(id, changes) {
  if (changes['created_at'] !== undefined || changes['updated_at'] !== undefined) {
    keys.push(queryKeys.viewComposition());
  }
  return keys;
}
`,
    applier: `
const t = { ...current, ...dateChangeStamps(event.data.changes), ...event.data.changes };
const l = { ...current, ...dateChangeStamps(event.data.changes), ...event.data.changes };
`,
    timelapseLive: `
switch (event.type) {
  case 'thought.updated': {
    const manualCreated = changes.created_at !== undefined;
    const manualUpdated = changes.updated_at !== undefined;
    const resync = changes.parent_id !== undefined || manualCreated || manualUpdated;
    break;
  }
  case 'thought.deleted': {
    break;
  }
  case 'link.updated': {
    const manualCreated = changes.created_at !== undefined;
    const manualUpdated = changes.updated_at !== undefined;
    const resync = changes.source_id !== undefined || manualCreated || manualUpdated;
    break;
  }
  case 'link.deleted': {
    break;
  }
}
`,
    sharedThought: `
export interface ThoughtUpdateInput {
  edit_date?: string;
  created_at?: string;
  updated_at?: string;
}
`,
    sharedLink: `
export interface LinkUpdateInput {
  edit_date?: string;
  created_at?: string;
  updated_at?: string;
}
`,
    historyDate: `
export function resolveMetadataDate(raw, field) {}
export function resolveMetadataDates(changes) {}
export function assertMetadataDatesOrder(dates, currentCreatedAt) {}
`,
    thoughtRoute: `
const createdAt = resolveMetadataDate(out.created_at, 'created_at');
const updatedAt = resolveMetadataDate(out.updated_at, 'updated_at');
`,
    linkRoute: `
const createdAt = resolveMetadataDate(input.created_at, 'created_at');
const updatedAt = resolveMetadataDate(input.updated_at, 'updated_at');
`,
    thoughtService: `
const metadataDates = resolveMetadataDates(changes);
assertMetadataDatesOrder(metadataDates, current.created_at);
`,
    linkService: `
const metadataDates = resolveMetadataDates(changes);
assertMetadataDatesOrder(metadataDates, current.created_at);
`,
    contracts: `
created_at: z.string().optional(),
updated_at: z.string().optional(),
created_at: z.string().optional(),
updated_at: z.string().optional(),
created_at: { from: { kind: 'body' } },
updated_at: { from: { kind: 'body' } },
created_at: { from: { kind: 'body' }, t: z.string().optional() },
updated_at: { from: { kind: 'body' }, t: z.string().optional() },
`,
  };
}

interface SelfCheckCase {
  name: string;
  /** Префикс нарушения, которое обязано появиться после поломки образца. */
  expect: string;
  mutate(sources: MetadataDatesSources): MetadataDatesSources;
}

const M_METADATA_FIELD = 'metadata: поле даты строится не фасадом fieldInput({ type: datetime-local, step: 1 })';
const M_METADATA_DBLCLICK = 'metadata: двойной клик ставится не под условием datesEditable';
const M_METADATA_CHECKS = 'metadata: нет клиентской проверки будущего/порядка дат';
const M_METADATA_BINDINGS = 'metadata: Enter/Escape правки даты не через контекст клавиатуры реестра';
const M_METADATATAB_BLOCK = 'metadataTab: блок строится без editableDates/onSaveDate';
const M_EDITOR_SAVE = 'editor: saveEditorMetadataDates не идёт через saveThought/saveLink';
const M_ROUTER_KEYS = 'router: thoughtUpdateKeys не инвалидирует состав отбора при ручной правке дат';
const M_ROUTER_PATCH = 'router: патч кэша не достраивает *_ms дат';
const M_APPLIER = 'applier: thought.updated/link.updated не достраивают *_ms дат';
const M_TIMELAPSE_DATES = (branch: string): string =>
  `timelapseLive: ${branch} не обрабатывает ручные created_at/updated_at`;
const M_TIMELAPSE_RESYNC = (branch: string): string =>
  `timelapseLive: ${branch} не требует ресинка при ручной правке дат`;
const M_HISTORY_DATE = 'history-date: нет resolveMetadataDate/resolveMetadataDates/assertMetadataDatesOrder';
const M_CONTRACTS_Z = 'contracts: z.object мысли/связи без created_at/updated_at';

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  // --- 1. Блок «Метаданные» (metadata.ts) ---
  {
    name: 'metadata: createMetadataBlock не найден',
    expect: 'metadata: createMetadataBlock не найден',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace(/export function createMetadataBlock\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'metadata: дата не через datetime-local',
    expect: M_METADATA_FIELD,
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace("type: 'datetime-local'", "type: 'date'"),
    }),
  },
  {
    name: 'metadata: поле даты без шага 1с',
    expect: M_METADATA_FIELD,
    mutate: (s) => ({ ...s, metadata: s.metadata.replace('step: 1,', 'step: 60,') }),
  },
  {
    name: 'metadata: двойной клик без условия editableDates',
    expect: M_METADATA_DBLCLICK,
    mutate: (s) => ({ ...s, metadata: s.metadata.replace('if (datesEditable) {', 'if (true) {') }),
  },
  {
    name: 'metadata: двойной клик не слушает dblclick',
    expect: M_METADATA_DBLCLICK,
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace("addEventListener('dblclick'", "addEventListener('click'"),
    }),
  },
  {
    name: 'metadata: нет клиентской проверки будущего',
    expect: M_METADATA_CHECKS,
    mutate: (s) => ({ ...s, metadata: s.metadata.replace('nextMs > Date.now()', 'false') }),
  },
  {
    name: 'metadata: нет клиентской проверки порядка дат',
    expect: M_METADATA_CHECKS,
    mutate: (s) => ({ ...s, metadata: s.metadata.replace('nextMs < createdMs', 'false') }),
  },
  {
    name: 'metadata: Enter/Escape без binding сохранения',
    expect: M_METADATA_BINDINGS,
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace("binding('metadata.date.save'", "binding('metadata.date.saveX'"),
    }),
  },
  {
    name: 'metadata: Enter/Escape без binding отмены',
    expect: M_METADATA_BINDINGS,
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace("binding('metadata.date.cancel'", "binding('metadata.date.cancelX'"),
    }),
  },
  {
    name: 'metadata: локальный keydown-перехват',
    expect: 'metadata: локальный keydown-перехват запрещён (только контекст клавиатуры)',
    mutate: (s) => ({
      ...s,
      metadata: `${s.metadata}\nnode.addEventListener('keydown', () => {});\n`,
    }),
  },
  {
    name: 'metadata: buildMetadataBlock не найден',
    expect: 'metadata: buildMetadataBlock не найден',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace(/export function buildMetadataBlock\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'metadata: диалоговый buildMetadataBlock включает правку',
    expect: 'metadata: buildMetadataBlock (диалоги) включает правку дат',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace(
        'return createMetadataBlock(fields).root;',
        'return createMetadataBlock(fields, { editableDates: true }).root;',
      ),
    }),
  },
  {
    name: 'metadata: buildMetadataRows не найден',
    expect: 'metadata: buildMetadataRows не найден',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace(/export function buildMetadataRows\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'metadata: диалоговый buildMetadataRows включает правку',
    expect: 'metadata: buildMetadataRows (диалоги) включает правку дат',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace(
        'return root;',
        'return createMetadataBlock(fields, { editableDates: true });',
      ),
    }),
  },

  // --- 2. Вкладка «Метаданные» (metadata-tab.ts) ---
  {
    name: 'metadataTab: saveEditorMetadataDates не импортируется из editor',
    expect: 'metadataTab: saveEditorMetadataDates не импортируется из editor',
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace('saveEditorMetadataDates', 'otherSave'),
    }),
  },
  {
    name: 'metadataTab: правка не включена',
    expect: M_METADATATAB_BLOCK,
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace('editableDates: true', 'editableDates: false'),
    }),
  },
  {
    name: 'metadataTab: блок без onSaveDate',
    expect: M_METADATATAB_BLOCK,
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace('onSaveDate:', 'onSave:'),
    }),
  },
  {
    name: 'metadataTab: дата не раскладывается в created_at/updated_at',
    expect: 'metadataTab: дата не раскладывается в created_at/updated_at',
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace(
        "field === 'created_at' ? { created_at: iso } : { updated_at: iso }",
        '{}',
      ),
    }),
  },

  // --- 3. Редактор (editor.ts) ---
  {
    name: 'editor: applyRealtimeToEditorTarget не найден',
    expect: 'editor: applyRealtimeToEditorTarget не найден',
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace(/function applyRealtimeToEditorTarget\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'editor: live-обновление без дат связи',
    expect: 'editor: live-обновление открытой мысли/связи не достраивает *_ms дат',
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace('...dateChangeStamps(evt.data.changes), ', ''),
    }),
  },
  {
    name: 'editor: saveEditorMetadataDates не найдена',
    expect: 'editor: saveEditorMetadataDates не найдена',
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace(/export async function saveEditorMetadataDates\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'editor: saveEditorMetadataDates идёт мимо saveThought',
    expect: M_EDITOR_SAVE,
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace('return saveThought(patch);', 'return false;'),
    }),
  },
  {
    name: 'editor: saveEditorMetadataDates идёт мимо saveLink',
    expect: M_EDITOR_SAVE,
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace('return saveLink(ctx.link, patch);', 'return false;'),
    }),
  },

  // --- 4. Live-слой (router, applier, timelapse) ---
  {
    name: 'router: patch не найдена',
    expect: 'router: patch не найдена',
    mutate: (s) => ({
      ...s,
      router: s.router.replace(/function patch\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'router: патч кэша без штампов дат',
    expect: M_ROUTER_PATCH,
    mutate: (s) => ({ ...s, router: s.router.replace('dateChangeStamps(base)', '{}') }),
  },
  {
    name: 'router: патч кэша без ...stamps',
    expect: M_ROUTER_PATCH,
    mutate: (s) => ({ ...s, router: s.router.replace('{ ...stamps, ...base }', '{ ...base }') }),
  },
  {
    name: 'router: thoughtUpdateKeys не найдена',
    expect: 'router: thoughtUpdateKeys не найдена',
    mutate: (s) => ({
      ...s,
      router: s.router.replace(/export function thoughtUpdateKeys\([\s\S]*?\n\}\n/, ''),
    }),
  },
  {
    name: 'router: состав отбора не инвалидируется по updated_at',
    expect: M_ROUTER_KEYS,
    mutate: (s) => ({
      ...s,
      router: s.router.replace(" || changes['updated_at'] !== undefined", ''),
    }),
  },
  {
    name: 'router: состав отбора не инвалидируется по created_at',
    expect: M_ROUTER_KEYS,
    mutate: (s) => ({
      ...s,
      router: s.router.replace("changes['created_at'] !== undefined || ", ''),
    }),
  },
  {
    name: 'applier: мысль без штампов дат',
    expect: M_APPLIER,
    mutate: (s) => ({
      ...s,
      applier: s.applier.replace(
        'const t = { ...current, ...dateChangeStamps(event.data.changes), ...event.data.changes };',
        'const t = { ...current };',
      ),
    }),
  },
  {
    name: 'applier: связь без штампов дат',
    expect: M_APPLIER,
    mutate: (s) => ({
      ...s,
      applier: s.applier.replace(
        'const l = { ...current, ...dateChangeStamps(event.data.changes), ...event.data.changes };',
        'const l = { ...current };',
      ),
    }),
  },
  {
    name: 'timelapseLive: ветка thought.updated не найдена',
    expect: 'timelapseLive: ветка thought.updated не найдена',
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace("case 'thought.updated':", "case 'thought.renamed':"),
    }),
  },
  {
    name: 'timelapseLive: ветка link.updated не найдена',
    expect: 'timelapseLive: ветка link.updated не найдена',
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace("case 'link.updated':", "case 'link.renamed':"),
    }),
  },
  {
    name: 'timelapseLive: thought.updated без created_at',
    expect: M_TIMELAPSE_DATES('thought.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        "  case 'thought.updated': {\n    const manualCreated = changes.created_at !== undefined;",
        "  case 'thought.updated': {\n    const manualCreated = false;",
      ),
    }),
  },
  {
    name: 'timelapseLive: thought.updated без updated_at',
    expect: M_TIMELAPSE_DATES('thought.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        "  case 'thought.updated': {\n    const manualCreated = changes.created_at !== undefined;\n    const manualUpdated = changes.updated_at !== undefined;",
        "  case 'thought.updated': {\n    const manualCreated = changes.created_at !== undefined;\n    const manualUpdated = false;",
      ),
    }),
  },
  {
    name: 'timelapseLive: link.updated без created_at',
    expect: M_TIMELAPSE_DATES('link.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        "  case 'link.updated': {\n    const manualCreated = changes.created_at !== undefined;",
        "  case 'link.updated': {\n    const manualCreated = false;",
      ),
    }),
  },
  {
    name: 'timelapseLive: link.updated без updated_at',
    expect: M_TIMELAPSE_DATES('link.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        "  case 'link.updated': {\n    const manualCreated = changes.created_at !== undefined;\n    const manualUpdated = changes.updated_at !== undefined;",
        "  case 'link.updated': {\n    const manualCreated = changes.created_at !== undefined;\n    const manualUpdated = false;",
      ),
    }),
  },
  {
    name: 'timelapseLive: thought.updated ресинк без manualCreated',
    expect: M_TIMELAPSE_RESYNC('thought.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        'const resync = changes.parent_id !== undefined || manualCreated || manualUpdated;',
        'const resync = changes.parent_id !== undefined || manualUpdated;',
      ),
    }),
  },
  {
    name: 'timelapseLive: thought.updated ресинк без manualUpdated',
    expect: M_TIMELAPSE_RESYNC('thought.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        'const resync = changes.parent_id !== undefined || manualCreated || manualUpdated;',
        'const resync = changes.parent_id !== undefined || manualCreated;',
      ),
    }),
  },
  {
    name: 'timelapseLive: link.updated ресинк без manualCreated',
    expect: M_TIMELAPSE_RESYNC('link.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        'const resync = changes.source_id !== undefined || manualCreated || manualUpdated;',
        'const resync = changes.source_id !== undefined || manualUpdated;',
      ),
    }),
  },
  {
    name: 'timelapseLive: link.updated ресинк без manualUpdated',
    expect: M_TIMELAPSE_RESYNC('link.updated'),
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        'const resync = changes.source_id !== undefined || manualCreated || manualUpdated;',
        'const resync = changes.source_id !== undefined || manualCreated;',
      ),
    }),
  },

  // --- 5. Общие типы, история, маршруты, сервисы, контракты ---
  {
    name: 'shared: DTO мысли без created_at',
    expect: 'shared: ThoughtUpdateInput без created_at/updated_at',
    mutate: (s) => ({
      ...s,
      sharedThought: s.sharedThought.replace('  created_at?: string;\n', ''),
    }),
  },
  {
    name: 'shared: DTO мысли без updated_at',
    expect: 'shared: ThoughtUpdateInput без created_at/updated_at',
    mutate: (s) => ({
      ...s,
      sharedThought: s.sharedThought.replace('  updated_at?: string;\n', ''),
    }),
  },
  {
    name: 'shared: DTO связи без created_at',
    expect: 'shared: LinkUpdateInput без created_at/updated_at',
    mutate: (s) => ({
      ...s,
      sharedLink: s.sharedLink.replace('created_at?: string;', 'created_at?: number;'),
    }),
  },
  {
    name: 'shared: DTO связи без updated_at',
    expect: 'shared: LinkUpdateInput без created_at/updated_at',
    mutate: (s) => ({
      ...s,
      sharedLink: s.sharedLink.replace('updated_at?: string;', 'updated_at?: number;'),
    }),
  },
  {
    name: 'history-date: нет resolveMetadataDate',
    expect: M_HISTORY_DATE,
    mutate: (s) => ({
      ...s,
      historyDate: s.historyDate.replace(
        'export function resolveMetadataDate(',
        'function internalMetadataDate(',
      ),
    }),
  },
  {
    name: 'history-date: нет resolveMetadataDates',
    expect: M_HISTORY_DATE,
    mutate: (s) => ({
      ...s,
      historyDate: s.historyDate.replace(
        'export function resolveMetadataDates(',
        'function internalMetadataDates(',
      ),
    }),
  },
  {
    name: 'history-date: нет валидатора порядка дат',
    expect: M_HISTORY_DATE,
    mutate: (s) => ({
      ...s,
      historyDate: s.historyDate.replace('export function assertMetadataDatesOrder', 'function helper'),
    }),
  },
  {
    name: 'routes/thoughts: дата создания обходит resolveMetadataDate',
    expect: 'routes/thoughts: даты не проходят resolveMetadataDate',
    mutate: (s) => ({
      ...s,
      thoughtRoute: s.thoughtRoute.replace(
        "resolveMetadataDate(out.created_at, 'created_at')",
        'out.created_at',
      ),
    }),
  },
  {
    name: 'routes/thoughts: дата изменения обходит resolveMetadataDate',
    expect: 'routes/thoughts: даты не проходят resolveMetadataDate',
    mutate: (s) => ({
      ...s,
      thoughtRoute: s.thoughtRoute.replace(
        "resolveMetadataDate(out.updated_at, 'updated_at')",
        'out.updated_at',
      ),
    }),
  },
  {
    name: 'routes/links: дата создания обходит resolveMetadataDate',
    expect: 'routes/links: даты не проходят resolveMetadataDate',
    mutate: (s) => ({
      ...s,
      linkRoute: s.linkRoute.replace(
        "resolveMetadataDate(input.created_at, 'created_at')",
        'input.created_at',
      ),
    }),
  },
  {
    name: 'routes/links: дата изменения обходит resolveMetadataDate',
    expect: 'routes/links: даты не проходят resolveMetadataDate',
    mutate: (s) => ({
      ...s,
      linkRoute: s.linkRoute.replace(
        "resolveMetadataDate(input.updated_at, 'updated_at')",
        'input.updated_at',
      ),
    }),
  },
  {
    name: 'thought-service: нет resolveMetadataDates',
    expect: 'thought-service: ручные даты не валидируются/не применяются',
    mutate: (s) => ({
      ...s,
      thoughtService: s.thoughtService.replace('resolveMetadataDates(changes)', '{}'),
    }),
  },
  {
    name: 'thought-service: нет проверки порядка дат',
    expect: 'thought-service: ручные даты не валидируются/не применяются',
    mutate: (s) => ({
      ...s,
      thoughtService: s.thoughtService.replace(
        'assertMetadataDatesOrder(metadataDates, current.created_at);',
        '',
      ),
    }),
  },
  {
    name: 'link-service: нет ручных дат',
    expect: 'link-service: ручные даты не валидируются/не применяются',
    mutate: (s) => ({
      ...s,
      linkService: s.linkService.replace('resolveMetadataDates(changes)', '{}'),
    }),
  },
  {
    name: 'link-service: нет проверки порядка дат',
    expect: 'link-service: ручные даты не валидируются/не применяются',
    mutate: (s) => ({
      ...s,
      linkService: s.linkService.replace(
        'assertMetadataDatesOrder(metadataDates, current.created_at);',
        '',
      ),
    }),
  },
  {
    name: 'contracts: z.object без created_at',
    expect: M_CONTRACTS_Z,
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        'created_at: z.string().optional(),',
        'created_at: z.number().optional(),',
      ),
    }),
  },
  {
    name: 'contracts: z.object без updated_at',
    expect: M_CONTRACTS_Z,
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        'updated_at: z.string().optional(),',
        'updated_at: z.number().optional(),',
      ),
    }),
  },
  {
    name: 'contracts: z.object связи без дат',
    expect: M_CONTRACTS_Z,
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        'created_at: z.string().optional(),\nupdated_at: z.string().optional(),\n',
        '',
      ),
    }),
  },
  {
    name: 'contracts: карта мысли не прокидывает created_at',
    expect: 'contracts: карта RestThoughtUpdateBody не прокидывает даты',
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        "created_at: { from: { kind: 'body' } },",
        "created_at: { from: { kind: 'query' } },",
      ),
    }),
  },
  {
    name: 'contracts: карта мысли не прокидывает updated_at',
    expect: 'contracts: карта RestThoughtUpdateBody не прокидывает даты',
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        "updated_at: { from: { kind: 'body' } },",
        "updated_at: { from: { kind: 'query' } },",
      ),
    }),
  },
  {
    name: 'contracts: карта связи не прокидывает created_at',
    expect: 'contracts: карта RestLinkPatch не прокидывает даты',
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        "created_at: { from: { kind: 'body' }, t: z.string().optional() },",
        '',
      ),
    }),
  },
  {
    name: 'contracts: карта связи не прокидывает updated_at',
    expect: 'contracts: карта RestLinkPatch не прокидывает даты',
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        "updated_at: { from: { kind: 'body' }, t: z.string().optional() },",
        '',
      ),
    }),
  },
];

const SELF_CHECK_BASELINE: readonly string[] = [
  'metadata: createMetadataBlock не найден',
  'metadata: дата не через datetime-local',
  'metadata: поле даты без шага 1с',
  'metadata: двойной клик без условия editableDates',
  'metadata: двойной клик не слушает dblclick',
  'metadata: нет клиентской проверки будущего',
  'metadata: нет клиентской проверки порядка дат',
  'metadata: Enter/Escape без binding сохранения',
  'metadata: Enter/Escape без binding отмены',
  'metadata: локальный keydown-перехват',
  'metadata: buildMetadataBlock не найден',
  'metadata: диалоговый buildMetadataBlock включает правку',
  'metadata: buildMetadataRows не найден',
  'metadata: диалоговый buildMetadataRows включает правку',
  'metadataTab: saveEditorMetadataDates не импортируется из editor',
  'metadataTab: правка не включена',
  'metadataTab: блок без onSaveDate',
  'metadataTab: дата не раскладывается в created_at/updated_at',
  'editor: applyRealtimeToEditorTarget не найден',
  'editor: live-обновление без дат связи',
  'editor: saveEditorMetadataDates не найдена',
  'editor: saveEditorMetadataDates идёт мимо saveThought',
  'editor: saveEditorMetadataDates идёт мимо saveLink',
  'router: patch не найдена',
  'router: патч кэша без штампов дат',
  'router: патч кэша без ...stamps',
  'router: thoughtUpdateKeys не найдена',
  'router: состав отбора не инвалидируется по updated_at',
  'router: состав отбора не инвалидируется по created_at',
  'applier: мысль без штампов дат',
  'applier: связь без штампов дат',
  'timelapseLive: ветка thought.updated не найдена',
  'timelapseLive: ветка link.updated не найдена',
  'timelapseLive: thought.updated без created_at',
  'timelapseLive: thought.updated без updated_at',
  'timelapseLive: link.updated без created_at',
  'timelapseLive: link.updated без updated_at',
  'timelapseLive: thought.updated ресинк без manualCreated',
  'timelapseLive: thought.updated ресинк без manualUpdated',
  'timelapseLive: link.updated ресинк без manualCreated',
  'timelapseLive: link.updated ресинк без manualUpdated',
  'shared: DTO мысли без created_at',
  'shared: DTO мысли без updated_at',
  'shared: DTO связи без created_at',
  'shared: DTO связи без updated_at',
  'history-date: нет resolveMetadataDate',
  'history-date: нет resolveMetadataDates',
  'history-date: нет валидатора порядка дат',
  'routes/thoughts: дата создания обходит resolveMetadataDate',
  'routes/thoughts: дата изменения обходит resolveMetadataDate',
  'routes/links: дата создания обходит resolveMetadataDate',
  'routes/links: дата изменения обходит resolveMetadataDate',
  'thought-service: нет resolveMetadataDates',
  'thought-service: нет проверки порядка дат',
  'link-service: нет ручных дат',
  'link-service: нет проверки порядка дат',
  'contracts: z.object без created_at',
  'contracts: z.object без updated_at',
  'contracts: z.object связи без дат',
  'contracts: карта мысли не прокидывает created_at',
  'contracts: карта мысли не прокидывает updated_at',
  'contracts: карта связи не прокидывает created_at',
  'contracts: карта связи не прокидывает updated_at',
];

describe('сторож: ручная правка дат метаданных (волна 24б, a1b2ea26)', () => {
  it('исходники репозитория исполняют правило без нарушений', () => {
    const violations = metadataDatesEditViolations(realSources());
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('самопроверка: чистый образец проходит без нарушений', () => {
    const violations = metadataDatesEditViolations(cleanSources());
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('самопроверка: каждая поломка образца краснит свой детектор', () => {
    for (const probe of SELF_CHECK_CASES) {
      const found = metadataDatesEditViolations(probe.mutate(cleanSources()));
      assert.deepEqual(
        found,
        [probe.expect],
        `кейс «${probe.name}» не покраснел ожидаемым «${probe.expect}»: ${found.join(' | ') || 'пусто'}`,
      );
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.deepEqual(
      SELF_CHECK_BASELINE,
      SELF_CHECK_CASES.map((probe) => probe.name),
      'линия SELF_CHECK_BASELINE разошлась с таблицей кейсов',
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
const SELF_SOURCE_SKELETON_HASH = 'a9d84f2035e10184';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'исходники репозитория исполняют правило без нарушений', hash: 'e2362b9cc856282f' },
  { name: 'самопроверка: чистый образец проходит без нарушений', hash: '0afa3114e4f4cec9' },
  { name: 'самопроверка: каждая поломка образца краснит свой детектор', hash: 'a9b76e9bb9715415' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'aca6303e3e0f3189' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-metadata-dates-edit.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
