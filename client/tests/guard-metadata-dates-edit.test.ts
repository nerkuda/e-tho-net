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
 * `SELF_CHECK_CASES` даёт по одному «должно краснить» на каждое правило
 * (мутация чистого образца), а `SELF_CHECK_BASELINE` держит имена кейсов
 * двусторонне (снятый кейс и кейс вне линии — красный). Чистый образец обязан
 * проходить без нарушений. Якоря самопроверки — блок
 * `self-source-anchors` + `selfSourceAnchorSuite`.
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

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'metadata: дата не через datetime-local',
    expect: 'metadata:',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace("type: 'datetime-local'", "type: 'date'"),
    }),
  },
  {
    name: 'metadata: двойной клик без условия editableDates',
    expect: 'metadata:',
    mutate: (s) => ({ ...s, metadata: s.metadata.replace('if (datesEditable) {', 'if (true) {') }),
  },
  {
    name: 'metadata: локальный keydown-перехват',
    expect: 'metadata:',
    mutate: (s) => ({
      ...s,
      metadata: `${s.metadata}\nnode.addEventListener('keydown', () => {});\n`,
    }),
  },
  {
    name: 'metadata: диалоговый buildMetadataBlock включает правку',
    expect: 'metadata:',
    mutate: (s) => ({
      ...s,
      metadata: s.metadata.replace(
        'return createMetadataBlock(fields).root;',
        'return createMetadataBlock(fields, { editableDates: true }).root;',
      ),
    }),
  },
  {
    name: 'metadata: нет клиентской проверки будущего',
    expect: 'metadata:',
    mutate: (s) => ({ ...s, metadata: s.metadata.replace('nextMs > Date.now()', 'false') }),
  },
  {
    name: 'metadataTab: правка не включена',
    expect: 'metadataTab:',
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace('editableDates: true', 'editableDates: false'),
    }),
  },
  {
    name: 'metadataTab: нет сохранения через saveEditorMetadataDates',
    expect: 'metadataTab:',
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace('saveEditorMetadataDates', 'otherSave'),
    }),
  },
  {
    name: 'metadataTab: дата не раскладывается в created_at/updated_at',
    expect: 'metadataTab:',
    mutate: (s) => ({
      ...s,
      metadataTab: s.metadataTab.replace(
        "field === 'created_at' ? { created_at: iso } : { updated_at: iso }",
        '{}',
      ),
    }),
  },
  {
    name: 'editor: live-обновление без дат связи',
    expect: 'editor:',
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace('...dateChangeStamps(evt.data.changes), ', ''),
    }),
  },
  {
    name: 'editor: saveEditorMetadataDates идёт мимо saveThought/saveLink',
    expect: 'editor:',
    mutate: (s) => ({
      ...s,
      editor: s.editor.replace('return saveThought(patch);', 'return false;'),
    }),
  },
  {
    name: 'router: патч кэша без штампов дат',
    expect: 'router:',
    mutate: (s) => ({ ...s, router: s.router.replace('dateChangeStamps(base)', '{}') }),
  },
  {
    name: 'router: состав отбора не инвалидируется по датам',
    expect: 'router:',
    mutate: (s) => ({
      ...s,
      router: s.router.replace(" || changes['updated_at'] !== undefined", ''),
    }),
  },
  {
    name: 'applier: связь без штампов дат',
    expect: 'applier:',
    mutate: (s) => ({
      ...s,
      applier: s.applier.replace('const l = { ...current, ...dateChangeStamps(event.data.changes), ...event.data.changes };', 'const l = { ...current };'),
    }),
  },
  {
    name: 'timelapseLive: мысль без ресинка по датам',
    expect: 'timelapseLive:',
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        'const resync = changes.parent_id !== undefined || manualCreated || manualUpdated;',
        'const resync = changes.parent_id !== undefined;',
      ),
    }),
  },
  {
    name: 'timelapseLive: связь не обрабатывает ручной created_at',
    expect: 'timelapseLive:',
    mutate: (s) => ({
      ...s,
      timelapseLive: s.timelapseLive.replace(
        "  case 'link.updated': {\n    const manualCreated = changes.created_at !== undefined;",
        "  case 'link.updated': {\n    const manualCreated = false;",
      ),
    }),
  },
  {
    name: 'shared: DTO мысли без дат',
    expect: 'shared:',
    mutate: (s) => ({
      ...s,
      sharedThought: s.sharedThought.replace('  updated_at?: string;\n', ''),
    }),
  },
  {
    name: 'history-date: нет валидатора порядка дат',
    expect: 'history-date:',
    mutate: (s) => ({
      ...s,
      historyDate: s.historyDate.replace('export function assertMetadataDatesOrder', 'function helper'),
    }),
  },
  {
    name: 'routes/thoughts: дата обходит resolveMetadataDate',
    expect: 'routes/thoughts:',
    mutate: (s) => ({
      ...s,
      thoughtRoute: s.thoughtRoute.replace("resolveMetadataDate(out.updated_at, 'updated_at')", 'out.updated_at'),
    }),
  },
  {
    name: 'routes/links: дата обходит resolveMetadataDate',
    expect: 'routes/links:',
    mutate: (s) => ({
      ...s,
      linkRoute: s.linkRoute.replace("resolveMetadataDate(input.created_at, 'created_at')", 'input.created_at'),
    }),
  },
  {
    name: 'thought-service: нет проверки порядка дат',
    expect: 'thought-service:',
    mutate: (s) => ({
      ...s,
      thoughtService: s.thoughtService.replace('assertMetadataDatesOrder(metadataDates, current.created_at);', ''),
    }),
  },
  {
    name: 'link-service: нет ручных дат',
    expect: 'link-service:',
    mutate: (s) => ({
      ...s,
      linkService: s.linkService.replace('resolveMetadataDates(changes)', '{}'),
    }),
  },
  {
    name: 'contracts: z.object связи без дат',
    expect: 'contracts:',
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace('created_at: z.string().optional(),\nupdated_at: z.string().optional(),\n', ''),
    }),
  },
  {
    name: 'contracts: карта связи не прокидывает даты',
    expect: 'contracts:',
    mutate: (s) => ({
      ...s,
      contracts: s.contracts.replace(
        "created_at: { from: { kind: 'body' }, t: z.string().optional() },",
        '',
      ),
    }),
  },
];

const SELF_CHECK_BASELINE: readonly string[] = [
  'metadata: дата не через datetime-local',
  'metadata: двойной клик без условия editableDates',
  'metadata: локальный keydown-перехват',
  'metadata: диалоговый buildMetadataBlock включает правку',
  'metadata: нет клиентской проверки будущего',
  'metadataTab: правка не включена',
  'metadataTab: нет сохранения через saveEditorMetadataDates',
  'metadataTab: дата не раскладывается в created_at/updated_at',
  'editor: live-обновление без дат связи',
  'editor: saveEditorMetadataDates идёт мимо saveThought/saveLink',
  'router: патч кэша без штампов дат',
  'router: состав отбора не инвалидируется по датам',
  'applier: связь без штампов дат',
  'timelapseLive: мысль без ресинка по датам',
  'timelapseLive: связь не обрабатывает ручной created_at',
  'shared: DTO мысли без дат',
  'history-date: нет валидатора порядка дат',
  'routes/thoughts: дата обходит resolveMetadataDate',
  'routes/links: дата обходит resolveMetadataDate',
  'thought-service: нет проверки порядка дат',
  'link-service: нет ручных дат',
  'contracts: z.object связи без дат',
  'contracts: карта связи не прокидывает даты',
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
      assert.ok(
        found.some((line) => line.startsWith(probe.expect)),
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
const SELF_SOURCE_SKELETON_HASH = '5c6bd45cf3ae1527';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'исходники репозитория исполняют правило без нарушений', hash: 'e2362b9cc856282f' },
  { name: 'самопроверка: чистый образец проходит без нарушений', hash: '0afa3114e4f4cec9' },
  { name: 'самопроверка: каждая поломка образца краснит свой детектор', hash: '1d3ab9f763573e4d' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'aca6303e3e0f3189' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-metadata-dates-edit.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
