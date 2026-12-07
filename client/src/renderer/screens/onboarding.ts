/**
 * Onboarding screen (H2, 08-ui-spec.md §12, 09-scenarios.md A4):
 *
 *  - welcome text;
 *  - list of previously saved server profiles (click → connect;
 *    per-row delete button with confirmation → `server.removeProfile`,
 *    defect e28df893);
 *  - "new connection" form: label (optional), server URL, API-key →
 *    `server.addProfile` (key is encrypted in the main process via
 *    `safeStorage`, the renderer never stores it);
 *  - understandable errors (bad key / unreachable server / version mismatch).
 */

import { restoreSession, takeBootConnectFailure } from '../app.js';
import { t } from '../lib/i18n.js';
import { confirmDialog } from '../lib/dialog.js';
import { div, el, span } from '../lib/dom.js';
import { describeConnectFailure } from '../lib/connect-failure.js';
import { errorLine } from '../lib/ui/messages.js';
import { etn } from '../lib/etn.js';
import { serverLabelOf, store } from '../state.js';
import { uiButton } from '../lib/ui/button.js';
import { createListNav } from '../lib/ui/list.js';
import { fieldInput } from '../lib/ui/field.js';
import { fieldRow } from '../lib/ui/field.js';

/** Профиль подключения в том виде, в каком его отдаёт main-процесс. */
type SavedProfile = Awaited<ReturnType<typeof etn.server.listProfiles>>[number];

/**
 * Builds the onboarding screen. The profile list loads asynchronously; form
 * submission validates locally, then delegates to `server.addProfile`.
 */
export function buildOnboarding(): HTMLElement {
  const root = div('screen screen-onboarding');
  const card = div('card onboarding-card');

  card.append(el('h1', 'onboarding-title', 'ETN'));
  card.append(
    el(
      'p',
      'onboarding-sub',
      t('onboarding.selfHostedGraphThoughtsPodklyuchitesSvoemu'),
    ),
  );

  // --- saved profiles -------------------------------------------------------
  const profilesBox = div('profiles');
  const profilesTitle = el('h2', 'profiles-title', t('onboarding.sohranennyeServery'));
  profilesTitle.hidden = true;
  const profileList = div('profile-list');
  // Таб-вход один: фокус на корне списка, каретка — `is-current` на строке
  // (стандарт b6b2821d, требование cfcafe9c).
  profileList.tabIndex = 0;
  const connectError = el('p', 'onboarding-error');
  connectError.hidden = true;
  profilesBox.append(profilesTitle, profileList, connectError);
  card.append(profilesBox);

  /** Сохранённые профили и их строки — для общего ядра навигации. */
  let profiles: SavedProfile[] = [];
  const profileRowById = new Map<string, HTMLElement>();
  const profilesNav = createListNav<SavedProfile>(profileList, {
    entries: () => profiles,
    tokenOf: (p) => p.id,
    elementOf: (p) => profileRowById.get(p.id) ?? null,
    applyHighlight: (p) => {
      const currentId = p?.id ?? profiles[0]?.id ?? null;
      for (const [id, row] of profileRowById) {
        row.classList.toggle('is-current', id === currentId);
      }
    },
    onActivate: (p) => void connectProfile(p),
    onClick: (target) => {
      const row = target.closest?.('.profile-item') as HTMLElement | null;
      const p = profiles.find((candidate) => profileRowById.get(candidate.id) === row);
      if (p !== undefined) profilesNav.setCurrent(p);
    },
  });

  // --- new connection form ---------------------------------------------------
  const formTitle = el('h2', 'form-title', t('onboarding.novoePodklyuchenie'));
  const form = div('form-stack');

  const labelInput = fieldInput();
  labelInput.type = 'text';
  labelInput.placeholder = t('onboarding.moyServerOptional');
  const labelField = fieldRow({ label: t('activity.name.title'), control: labelInput });

  const urlInput = fieldInput();
  urlInput.type = 'text';
  urlInput.placeholder = 'http://localhost:3000';
  urlInput.spellcheck = false;
  const urlField = fieldRow({ label: t('onboarding.label.adresServer'), control: urlInput });

  const keyInput = fieldInput();
  keyInput.type = 'password';
  keyInput.placeholder = 'etn_…';
  keyInput.spellcheck = false;
  const keyField = fieldRow({ label: 'API-key', control: keyInput });

  const submitRow = div('form-row');
  const submit = uiButton({
    label: t('onboarding.label.podklyuchitsya'),
    role: 'primary',
    size: 'm',
    onClick: () => void submitForm(),
  });
  const formError = errorLine();
  submitRow.append(submit, formError);
  form.append(labelField, urlField, keyField, submitRow);
  card.append(formTitle, form);

  root.append(card);

  // Автоматическое подключение при запуске могло не удаться (ошибка 390e9746):
  // показываем причину у списка сохранённых серверов — иначе экран молча
  // предлагал повтор, не объясняя, что случилось с активным сервером.
  const bootFailure = takeBootConnectFailure();
  if (bootFailure !== null) {
    connectError.textContent = bootFailure;
    connectError.hidden = false;
  }

  /** Connects a saved profile; on success restores the saved session (bug
   *  be430215): a previously used server reopens its last tab instead of
   *  offering a network re-pick. A first-time connect has no saved tabs and
   *  still lands on the network list. */
  async function connectProfile(profile: {
    id: string;
    label: string;
    baseUrl: string;
  }): Promise<void> {
    connectError.hidden = true;
    submit.disabled = true;
    try {
      // The status tooltip names the server (de34b35b, GUI review); the row
      // already carries label/baseUrl, no extra IPC needed.
      const serverLabel = serverLabelOf(profile);
      const me = await etn.server.connect(profile.id);
      store.update({ profileId: profile.id, serverLabel, me });
      await restoreSession();
    } catch (err) {
      // Причина отказа, а не «затычка» (ошибка 390e9746): адрес сохранённого
      // сервера + то, что реально известно об отказе (соединение отклонено,
      // таймаут, отклонённый ключ…).
      connectError.textContent = describeConnectFailure(err, {
        label: profile.label,
        baseUrl: profile.baseUrl,
      });
      connectError.hidden = false;
    } finally {
      submit.disabled = false;
    }
  }

  /** Renders the saved-profile list (async, guarded against screen switches). */
  async function loadProfiles(): Promise<void> {
    profiles = await etn.server.listProfiles();
    if (!root.isConnected) return;
    // Defect e28df893: always start from a clean list — repeated calls (after
    // add/delete) must not leave stale rows behind.
    profileRowById.clear();
    profileList.replaceChildren();
    for (const p of profiles) {
      const item = div('profile-item' + (p.isActive ? ' active' : ''));
      const info = div('profile-info');
      info.append(span(p.label, 'profile-label'), span(p.baseUrl, 'profile-url'));
      const removeBtn = uiButton({
        label: t('actions.delete'),
        role: 'danger',
        size: 's',
        onClick: () => void removeSavedProfile(p),
      });
      // The whole row also acts as a "connect" affordance; the delete button
      // must not bubble the click or it would both delete and connect at once.
      removeBtn.addEventListener('click', (ev) => ev.stopPropagation());
      item.append(info, removeBtn);
      item.addEventListener('click', () => {
        void connectProfile(p);
      });
      profileRowById.set(p.id, item);
      profileList.append(item);
    }
    profilesNav.refresh();
    profilesTitle.hidden = profileList.childElementCount === 0;
  }

  /** Deletes a saved profile after explicit confirmation (defect e28df893). */
  async function removeSavedProfile(p: {
    id: string;
    label: string;
    baseUrl: string;
    isActive: boolean;
  }): Promise<void> {
    const isCurrent = store.state.profileId === p.id;
    const msg = isCurrent
      ? t('onboarding.deleteServerAktivnoePodklyuchenieWillRazorvano', [p.label, p.baseUrl])
      : t('onboarding.deleteServerLokalnyeDannyeThisProfilya', [p.label, p.baseUrl]);
    const ok = await confirmDialog(t('onboarding.deleteSohranennyyServer'), msg, true);
    if (!ok) return;
    // Main disconnects first if the profile is active, then sweeps the row
    // and every per-profile table (ui_state, drafts, tabs, focus_history,
    // visit_history, structures_history) in one transaction.
    await etn.server.removeProfile(p.id);
    if (isCurrent) {
      // Main has already torn down clients; just drop the stale store state
      // and refresh the list. We are already on the onboarding screen, so
      // there is no need (and no point) to call `showScreen('onboarding')` —
      // that would tear down `root` mid-function and orphan the rest of this
      // code path.
      store.update({ profileId: null, serverLabel: null, me: null });
    }
    await loadProfiles();
  }

  /** Submits the new-connection form. */
  async function submitForm(): Promise<void> {
    formError.textContent = '';
    const baseUrl = urlInput.value.trim();
    const apiKey = keyInput.value.trim();
    if (!/^https?:\/\//i.test(baseUrl)) {
      formError.textContent = t('onboarding.enterAdresServerNaprimerHttpLocalhost');
      return;
    }
    if (apiKey === '') {
      formError.textContent = t('onboarding.enterApiKey');
      return;
    }
    submit.disabled = true;
    try {
      const me = await etn.server.addProfile({
        label: labelInput.value.trim() || baseUrl,
        baseUrl,
        apiKey,
      });
      const profiles = await etn.server.listProfiles();
      const active = profiles.find((p) => p.isActive);
      store.update({
        profileId: active?.id ?? null,
        serverLabel: serverLabelOf(active ?? { label: labelInput.value, baseUrl }),
        me,
      });
      // New profile → no saved tabs → `restoreSession` shows the network
      // list, same as before (H3 first-connect flow).
      await restoreSession();
    } catch (err) {
      // Форма уже прошла локальную валидацию (пустой/некорректный адрес сюда не
      // доходит) — значит, отказ получен от сервера или транспорта: показываем
      // адрес и фактическую причину (ошибка 390e9746).
      formError.textContent = describeConnectFailure(err, {
        label: labelInput.value.trim(),
        baseUrl,
      });
    } finally {
      submit.disabled = false;
    }
  }

  /** Предзаполнение нового подключения от установщика (ошибка 0f8dd0f3, п.6
   *  860def0d): после установки сервера кнопка «Запустить клиент» передаёт
   *  `--connect-url/--connect-name`, и форма обязана открыться с готовыми
   *  названием и адресом — пользователю остаётся ввести API-ключ. Заполняем
   *  только пустые поля: начатый пользователем ввод важнее. */
  async function loadConnectPrefill(): Promise<void> {
    const prefill = await etn.server.connectPrefill();
    if (prefill === null || !root.isConnected) return;
    if (labelInput.value === '') labelInput.value = prefill.name;
    if (urlInput.value === '') urlInput.value = prefill.url;
  }

  void loadProfiles();
  void loadConnectPrefill();
  return root;
}
