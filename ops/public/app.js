const TOKEN_KEY = 'ops-admin-token';
const TOKEN_SAVED_AT_KEY = 'ops-admin-token-saved-at';
const TOKEN_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const DATED_ALERTS_COLLAPSE_KEY = 'ops-dated-alerts-collapsed';
const NARROW_VIEWPORT = '(max-width: 760px)';

function readStoredToken() {
  const localToken = localStorage.getItem(TOKEN_KEY);
  if (localToken) {
    const savedAt = Number(localStorage.getItem(TOKEN_SAVED_AT_KEY) || 0);
    if (savedAt && Date.now() - savedAt > TOKEN_MAX_AGE_MS) {
      clearStoredToken();
      return '';
    }
    return localToken;
  }
  const sessionToken = sessionStorage.getItem(TOKEN_KEY);
  if (sessionToken) {
    persistToken(sessionToken);
    sessionStorage.removeItem(TOKEN_KEY);
    return sessionToken;
  }
  return '';
}

function persistToken(token) {
  if (!token) {
    clearStoredToken();
    return;
  }
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(TOKEN_SAVED_AT_KEY, String(Date.now()));
  sessionStorage.removeItem(TOKEN_KEY);
}

function clearStoredToken() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_SAVED_AT_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
}

const state = {
  data: null,
  token: readStoredToken(),
  calendarYear: null,
  calendarMonth: null,
  selectedDate: null,
  calendarSubscription: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function headers() {
  return {
    'Content-Type': 'application/json',
    ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
    'X-Ops-Actor': 'dashboard-admin',
  };
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...headers(), ...options.headers } });
  const payload = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      clearStoredToken();
      state.token = '';
      state.data = null;
      renderSession();
    }
    throw new Error(payload.error || `Request failed: ${response.status}`);
  }
  return payload;
}

function notice(message, error = false) {
  const element = $('[data-notice]');
  element.textContent = message;
  element.hidden = false;
  element.classList.toggle('is-error', error);
  window.setTimeout(() => {
    element.hidden = true;
  }, 5000);
}

function formatDate(value) {
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function hongKongDateParts(value = new Date()) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Hong_Kong',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(value))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value])
  );
}

function dateKey(value = new Date()) {
  const parts = hongKongDateParts(value);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function keyForDay(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatTime(value) {
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function lessonEndTime(start, durationMinutes) {
  const minutes = Number(durationMinutes);
  const duration = Number.isFinite(minutes) && minutes > 0 ? minutes : 110;
  return new Date(new Date(start).getTime() + duration * 60 * 1000);
}

function formatTimeRange(start, durationMinutes) {
  return `${formatTime(start)}–${formatTime(lessonEndTime(start, durationMinutes))}`;
}

function formatCalendarDate(key, options = {}) {
  const [year, month, day] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'UTC',
    year: options.short ? undefined : 'numeric',
    month: options.short ? 'short' : 'long',
    day: 'numeric',
    weekday: options.weekday === false ? undefined : 'short',
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

function lessonsForDate(key) {
  return (state.data?.lessons ?? [])
    .filter((lesson) => dateKey(lesson.scheduledStart) === key)
    .sort((a, b) => new Date(a.scheduledStart) - new Date(b.scheduledStart));
}

function hasLessonEndTime(lesson) {
  const type = state.data?.lessonTypes?.[lesson.lessonType];
  if (type && 'durationMinutes' in type) return Number(type.durationMinutes) > 0;
  return Number(lesson.durationMinutes) > 0;
}

function lessonNotes(lesson) {
  return String(lesson?.customerNotes ?? lesson?.notes ?? '').trim();
}

function activeNotices() {
  return (state.data?.operationalNotices ?? []).filter((notice) => notice.active !== false);
}

function noticesForLocation(locationId) {
  if (!locationId) return [];
  return activeNotices().filter(
    (notice) => !notice.locationIds?.length || notice.locationIds.includes(locationId)
  );
}

function noticeLocationLabels(notice) {
  return (notice.locationIds ?? [])
    .map((id) => state.data?.locations?.find((location) => location.id === id)?.labelZh ?? id)
    .join('、');
}

function safeHttpUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    return '';
  }
  return '';
}

function externalLink(url, label) {
  const href = safeHttpUrl(url);
  if (!href) return text(label);
  return `<a href="${text(href)}" target="_blank" rel="noopener noreferrer">${text(label)}</a>`;
}

function isPlaybook(notice) {
  return notice?.kind === 'playbook';
}

function noticesForLessons(lessons) {
  const locationIds = [...new Set((lessons ?? []).map((lesson) => lesson.locationId).filter(Boolean))];
  const seen = new Map();
  for (const locationId of locationIds) {
    for (const notice of noticesForLocation(locationId)) {
      seen.set(notice.id, notice);
    }
  }
  return [...seen.values()];
}

function activeDatedAlerts() {
  return (state.data?.datedRouteAlerts ?? []).filter((alert) => alert.active !== false);
}

function datedAlertsForDate(dateKey) {
  return activeDatedAlerts()
    .filter((alert) => alert.date === dateKey)
    .sort((a, b) => String(a.kind).localeCompare(String(b.kind)) || String(a.id).localeCompare(String(b.id)));
}

function datedAlertsForLocationDate(locationId, dateKey) {
  return datedAlertsForDate(dateKey).filter(
    (alert) => !alert.locationIds?.length || alert.locationIds.includes(locationId)
  );
}

function datedAlertFlagLabel(alert) {
  return alert.shortLabelZh || (alert.kind === 'stadium_closure' ? '大球場封路' : '賽馬日學牌');
}

function datedAlertKindLabel(kind) {
  return kind === 'stadium_closure' ? '大球場封路／學牌' : '跑馬地賽馬日學牌';
}

function datedAlertSessionLabel(session) {
  if (session === 'night') return '夜';
  if (session === 'day') return '日';
  return '全日';
}

function locationNoticeMarkup(locationId, options = {}) {
  const notices = noticesForLocation(locationId);
  const dated = options.dateKey ? datedAlertsForLocationDate(locationId, options.dateKey) : [];
  if (!notices.length && !dated.length) return '';
  const compact = options.compact;
  const inner = `${dated
    .map((alert) =>
      compact
        ? `<p class="is-dated"><strong>${text(datedAlertFlagLabel(alert))}</strong> ${text(alert.titleZh)}</p>`
        : `<p class="is-dated"><strong>${text(alert.titleZh)}</strong> ${text(alert.bodyZh)}</p>`
    )
    .join('')}${notices
    .map((notice) =>
      compact
        ? `<p><strong>${text(notice.titleZh)}</strong></p>`
        : isPlaybook(notice)
          ? `<p><strong>${text(notice.titleZh)}</strong> ${text(notice.cadence?.[0]?.labelZh ?? notice.bodyZh)}</p>`
          : `<p><strong>${text(notice.titleZh)}</strong> ${text(notice.bodyZh)}</p>`
    )
    .join('')}`;
  if (options.wrap === false) return inner;
  return `<aside class="${compact ? 'lesson-route-alerts' : 'location-notices'}" aria-label="地點注意事項">
    ${inner}
  </aside>`;
}

function calendarNoticesPanel(notices, options = {}) {
  if (!notices.length) return '';
  const restrictions = notices.filter((notice) => !isPlaybook(notice));
  const playbook = notices.find(isPlaybook);
  const scope = playbook?.scope
    ? `只提醒：${text((playbook.scope.includeZh ?? []).join('；'))}。唔提醒：${text(
        (playbook.scope.excludeZh ?? []).join('；')
      )}`
    : '只提醒封路阻路線／學牌禁行。普通改道唔入。';
  const items = [
    ...restrictions.map((notice) => {
      const extra = notice.checkWhenZh ? ` — ${text(notice.checkWhenZh)}` : '';
      return `<li><strong>${text(notice.titleZh)}</strong>${extra}</li>`;
    }),
    playbook
      ? `<li><strong>${text(playbook.titleZh)}</strong> — ${text(
          playbook.cadence?.[0]?.labelZh ?? playbook.bodyZh
        )}</li>`
      : '',
  ].filter(Boolean);
  return `<aside class="calendar-day-notices ${options.tone === 'dark' ? 'is-on-navy' : ''}" aria-label="掃桿埔注意事項">
    <p class="calendar-day-notices-kicker">掃桿埔課堂日曆注意</p>
    <p class="calendar-day-notices-scope">${scope}</p>
    <ul>${items.join('')}</ul>
  </aside>`;
}

function datedAlertsPanel(alerts, options = {}) {
  if (!alerts.length) return '';
  const items = alerts
    .map((alert) => {
      const source = alert.sourceUrl
        ? ` ${externalLink(alert.sourceUrl, alert.sourceLabelZh || '運輸署通告')}`
        : '';
      return `<li><strong>${text(alert.titleZh)}</strong> — ${text(alert.bodyZh)}${source}</li>`;
    })
    .join('');
  return `<aside class="calendar-day-notices is-dated ${options.tone === 'dark' ? 'is-on-navy' : ''}" aria-label="當日賽馬日或封路">
    <p class="calendar-day-notices-kicker">當日有日期提醒</p>
    <p class="calendar-day-notices-scope">只跟學牌禁行，同有 TD 通告嘅大球場封路／學牌。普通改道同火警演習唔入。</p>
    <ul>${items}</ul>
  </aside>`;
}

function renderDayNoticeSlot(selector, dateKey, lessons, options = {}) {
  const slot = $(selector);
  if (!slot) return;
  const dated = datedAlertsForDate(dateKey);
  const notices = noticesForLessons(lessons);
  slot.innerHTML = `${datedAlertsPanel(dated, options)}${calendarNoticesPanel(notices, options)}`;
  slot.hidden = !dated.length && !notices.length;
}

function canModifyLesson(lesson) {
  return !['completed', 'cancelled', 'no_show', 'pending_approval'].includes(lesson.status);
}

function toDateTimeLocalValue(iso) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function lessonActionButtons(lesson) {
  const modify = canModifyLesson(lesson);
  return `<div class="lesson-actions" data-lesson-actions="${lesson.id}">
    ${modify ? `<button type="button" class="secondary" data-reschedule-toggle>改時間</button>
    <button type="button" class="danger" data-cancel-lesson>取消</button>
    <button type="button" class="secondary" data-no-show-lesson>缺席</button>` : ''}
    <button type="button" class="danger" data-delete-lesson>刪除</button>
    ${modify ? `<form class="reschedule-form" data-reschedule-form hidden>
      <label class="reschedule-label">
        新上課時間
        <input type="datetime-local" name="scheduledStart" value="${toDateTimeLocalValue(lesson.scheduledStart)}" required />
      </label>
      <div class="actions">
        <button type="submit">儲存新時間</button>
        <button type="button" class="secondary" data-cancel-reschedule>返回</button>
      </div>
    </form>` : ''}
  </div>`;
}

function calendarLessonCard(lesson) {
  const student = state.data.students.find((item) => item.id === lesson.studentId);
  const location = state.data.locations.find((item) => item.id === lesson.locationId);
  const type = state.data.lessonTypes[lesson.lessonType];
  const notes = lessonNotes(lesson);
  const showEnd = hasLessonEndTime(lesson);
  return `<article class="calendar-lesson ${lesson.status === 'cancelled' ? 'is-cancelled' : ''} ${showEnd ? '' : 'is-start-only'}" data-lesson-card="${lesson.id}">
    <time datetime="${text(lesson.scheduledStart)}" class="${showEnd ? '' : 'is-start-only'}">
      <span class="lesson-time-start">${formatTime(lesson.scheduledStart)}</span>
      ${showEnd ? `<span class="lesson-time-end">${formatTime(lessonEndTime(lesson.scheduledStart, lesson.durationMinutes))}</span>` : ''}
    </time>
    <div>
      <strong>${text(student?.name ?? '未命名學員')} · ${text(type?.labelZh ?? lesson.lessonType)}</strong>
      <p>${text(location?.labelZh ?? '')} · ${text(lesson.status)}</p>
      ${locationNoticeMarkup(lesson.locationId, { compact: true, dateKey: dateKey(lesson.scheduledStart) })}
      <div class="lesson-notes-block">
        ${notes ? `<p class="lesson-notes">${text(notes)}</p>` : `<p class="lesson-notes is-empty">未有備註</p>`}
        <button type="button" class="secondary notes-edit" data-edit-notes>編輯備註</button>
        <form class="notes-form" data-notes-form hidden>
          <textarea name="notes" rows="3" placeholder="例如：考試時間、帶走車匙、特別注意">${text(notes)}</textarea>
          <div class="actions">
            <button type="submit">儲存備註</button>
            <button type="button" class="secondary" data-cancel-notes>取消</button>
          </div>
        </form>
      </div>
      ${lessonActionButtons(lesson)}
    </div>
  </article>`;
}

function renderCalendar() {
  if (!state.data || state.calendarYear == null || state.calendarMonth == null) return;
  const year = state.calendarYear;
  const month = state.calendarMonth;
  const today = dateKey();
  const monthDate = new Date(Date.UTC(year, month, 1, 12));
  $('[data-calendar-title]').textContent = new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
  }).format(monthDate);

  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells = [];
  for (let index = 0; index < firstWeekday; index += 1) {
    cells.push('<div class="calendar-day is-empty" aria-hidden="true"></div>');
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = keyForDay(year, month, day);
    const lessons = lessonsForDate(key);
    const dayNotices = noticesForLessons(lessons);
    const dayDated = datedAlertsForDate(key);
    const hasRouteNotices = dayNotices.length > 0;
    const hasRace = dayDated.some((alert) => alert.kind === 'race_day');
    const hasStadium = dayDated.some((alert) => alert.kind === 'stadium_closure');
    const hasDated = dayDated.length > 0;
    const flags = [
      hasRace ? `<span class="calendar-flag is-race">${text(dayDated.find((alert) => alert.kind === 'race_day').shortLabelZh || '賽馬日學牌')}</span>` : '',
      hasStadium ? `<span class="calendar-flag is-stadium">${text(dayDated.find((alert) => alert.kind === 'stadium_closure').shortLabelZh || '大球場封路')}</span>` : '',
      hasRouteNotices && !hasDated ? '<span class="calendar-route-flag">掃桿埔注意</span>' : '',
    ].filter(Boolean).join('');
    const extraLabel = [
      hasRace ? '跑馬地賽馬日學牌禁行' : '',
      hasStadium ? '大球場封路或學牌' : '',
      hasRouteNotices && !hasDated ? '掃桿埔注意：封路／學牌禁行' : '',
    ].filter(Boolean).join('，');
    const preview = lessons
      .slice(0, 2)
      .map((lesson) => {
        const type = state.data.lessonTypes[lesson.lessonType];
        const when = hasLessonEndTime(lesson)
          ? formatTimeRange(lesson.scheduledStart, lesson.durationMinutes)
          : formatTime(lesson.scheduledStart);
        return `<span class="calendar-event">${when} ${text(type?.labelZh ?? '')}</span>`;
      })
      .join('');
    cells.push(`<button
      type="button"
      class="calendar-day ${key === today ? 'is-today' : ''} ${key === state.selectedDate ? 'is-selected' : ''} ${
        hasDated ? 'has-dated-alerts' : hasRouteNotices ? 'has-route-notices' : ''
      } ${hasRace ? 'is-race-day' : ''} ${hasStadium ? 'is-stadium-day' : ''}"
      data-calendar-date="${key}"
      aria-label="${formatCalendarDate(key)}，${lessons.length}堂課${extraLabel ? `，${extraLabel}` : ''}"
    >
      <span class="calendar-day-number">${day}</span>
      <span class="calendar-event-count">${lessons.length ? `${lessons.length}堂` : ''}</span>
      ${flags ? `<span class="calendar-alert-flags">${flags}</span>` : ''}
      <span class="calendar-events">${preview}</span>
    </button>`);
  }
  $('[data-calendar-grid]').innerHTML = cells.join('');

  $$('[data-calendar-date]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedDate = button.dataset.calendarDate;
      renderCalendar();
    });
  });

  const standingRoot = $('[data-calendar-standing-notices]');
  if (standingRoot) {
    const standing = noticesForLocation('so_kon_po');
    standingRoot.innerHTML = calendarNoticesPanel(standing);
    standingRoot.hidden = !standing.length;
  }

  const todayLessons = lessonsForDate(today);
  $('[data-today-date]').textContent = formatCalendarDate(today);
  renderDayNoticeSlot('[data-today-day-notices]', today, todayLessons, { tone: 'dark' });
  $('[data-today-lessons]').innerHTML = todayLessons.length
    ? todayLessons.map(calendarLessonCard).join('')
    : '<div class="empty">今日未有課堂</div>';

  const selectedLessons = lessonsForDate(state.selectedDate);
  $('[data-selected-date]').textContent = formatCalendarDate(state.selectedDate);
  $('[data-selected-count]').textContent = `${selectedLessons.length} 堂`;
  renderDayNoticeSlot('[data-selected-day-notices]', state.selectedDate, selectedLessons);
  $('[data-selected-lessons]').innerHTML = selectedLessons.length
    ? selectedLessons.map(calendarLessonCard).join('')
    : '<div class="empty">當日未有課堂</div>';

  bindLessonNoteEditors(document);
  bindLessonActions(document);
}

function text(value) {
  const span = document.createElement('span');
  span.textContent = String(value ?? '');
  return span.innerHTML;
}

function renderStats() {
  const { totals, pilotWindow } = state.data.metrics;
  const items = [
    ['學員', totals.students],
    ['待批准', totals.pendingApprovals],
    ['14 日新課堂', pilotWindow.lessonsCreated],
    ['平均批准時間', pilotWindow.averageApprovalMinutes == null ? '未有數據' : `${pilotWindow.averageApprovalMinutes} 分鐘`],
  ];
  $('[data-stats]').innerHTML = items
    .map(([label, value]) => `<article class="stat"><span>${label}</span><strong>${value}</strong></article>`)
    .join('');
}

function remainingForEntitlement(student, entitlement) {
  if (entitlement === 'instructor') return student?.remainingInstructorLessons;
  if (entitlement === 'practice') return student?.remainingPracticeLessons;
  if (entitlement === 'examRental') return student?.remainingExamRentals;
  return null;
}

function canUsePackageLessonType(student, type) {
  if (!type?.packageEntitlement) return true;
  if (!hasBoughtPackage(student) || !hasLessonTypeSplit(student)) return false;
  return remainingForEntitlement(student, type.packageEntitlement) > 0;
}

function lessonTypeOptionsForStudent(student) {
  return Object.entries(state.data?.lessonTypes ?? {})
    .filter(([, item]) => canUsePackageLessonType(student, item))
    .map(([id, item]) => `<option value="${id}">${text(item.labelZh)} · HK$${item.priceHkd}</option>`)
    .join('');
}

function packageRemainingMarkup(student) {
  if (!student) return { html: '', empty: true };
  if (!hasBoughtPackage(student)) {
    return { html: '未買套餐，唔顯示套餐 $0 課堂。', empty: true };
  }
  if (!hasLessonTypeSplit(student)) {
    return {
      html: '已買套餐，尚未分開導師堂／考試技巧練習，唔可以用套餐 $0 課堂。',
      empty: true,
    };
  }
  const rows = [
    ['導師堂', student.remainingInstructorLessons, '堂'],
    ['考試技巧練習', student.remainingPracticeLessons, '堂'],
    ['考試當日車輛安排', student.remainingExamRentals, '次'],
  ];
  const items = rows
    .map(([label, remaining, unit]) => {
      if (remaining == null) return `<li>未有已購${text(label)}</li>`;
      return `<li>剩餘${text(label)} <strong>${remaining}</strong> ${unit}</li>`;
    })
    .join('');
  return { html: `<p>套餐剩餘</p><ul>${items}</ul>`, empty: false };
}

function restoreSelectValue(select, previous) {
  if ([...select.options].some((option) => option.value === previous)) {
    select.value = previous;
  }
}

function updateLessonFormForStudent(form) {
  const studentId = form.elements.studentId?.value;
  const student = state.data?.students?.find((item) => item.id === studentId) ?? null;
  const typeSelect = form.querySelector('[data-lesson-type]');
  if (typeSelect) {
    const previous = typeSelect.value;
    typeSelect.innerHTML = lessonTypeOptionsForStudent(student);
    restoreSelectValue(typeSelect, previous);
  }
  const hint = form.querySelector('[data-package-remaining]');
  if (hint) {
    const { html, empty } = packageRemainingMarkup(student);
    hint.innerHTML = html;
    hint.hidden = !student;
    hint.classList.toggle('is-empty', empty);
  }
}

function renderSelects() {
  const students = state.data.students;
  const studentOptions = students.length
    ? students.map((student) => `<option value="${student.id}">${text(student.name)}</option>`).join('')
    : '<option value="">請先新增學員</option>';
  const locationOptions = state.data.locations
    .filter((location) => location.active)
    .map((location) => `<option value="${location.id}">${text(location.labelZh)}</option>`)
    .join('');

  $$('[data-student-select]').forEach((select) => {
    const previous = select.value;
    select.innerHTML = studentOptions;
    restoreSelectValue(select, previous);
  });
  $$('[data-direct-lesson-form], [data-schedule-form]').forEach(updateLessonFormForStudent);
  $$('[data-location]').forEach((select) => {
    const previous = select.value;
    select.innerHTML = locationOptions;
    restoreSelectValue(select, previous);
  });
  renderLocationNoticeHints();
}

function bindLessonFormPackageHints() {
  $$('[data-direct-lesson-form], [data-schedule-form]').forEach((form) => {
    if (form.dataset.packageBound === 'true') return;
    form.dataset.packageBound = 'true';
    form.elements.studentId?.addEventListener('change', () => updateLessonFormForStudent(form));
  });
}

function formScheduleDateKey(form) {
  const input = form?.querySelector('input[name="scheduledStart"], input[name="preferredStart"]');
  const value = input?.value;
  if (!value) return '';
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return String(value).slice(0, 10);
  return dateKey(parsed);
}

function renderLocationNoticeHints() {
  $$('[data-location]').forEach((select) => {
    const form = select.closest('form') ?? select.parentElement;
    const hint =
      select.parentElement?.querySelector('[data-location-notices]') ??
      form?.querySelector('[data-location-notices]');
    if (!hint) return;
    const dateKeyValue = formScheduleDateKey(form);
    hint.innerHTML = locationNoticeMarkup(select.value, { dateKey: dateKeyValue, wrap: false });
    hint.hidden = !hint.innerHTML;
    if (!select.dataset.noticeBound) {
      select.dataset.noticeBound = 'true';
      select.addEventListener('change', renderLocationNoticeHints);
      form
        ?.querySelectorAll('input[name="scheduledStart"], input[name="preferredStart"]')
        .forEach((input) => input.addEventListener('change', renderLocationNoticeHints));
    }
  });
}

function isNarrowViewport() {
  return window.matchMedia(NARROW_VIEWPORT).matches;
}

function readDatedAlertsCollapsed() {
  const saved = localStorage.getItem(DATED_ALERTS_COLLAPSE_KEY);
  if (saved === '1') return true;
  if (saved === '0') return false;
  return isNarrowViewport();
}

function persistDatedAlertsCollapsed(collapsed) {
  localStorage.setItem(DATED_ALERTS_COLLAPSE_KEY, collapsed ? '1' : '0');
}

function applyDatedAlertsCollapsed(collapsed) {
  const block = $('[data-dated-alerts-block]');
  const toggle = $('[data-dated-alerts-toggle]');
  if (!block || !toggle) return;
  block.classList.toggle('is-collapsed', collapsed);
  block.classList.toggle('is-expanded', !collapsed);
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.textContent = collapsed ? '展開' : '收起';
}

function bindDatedAlertsCollapse() {
  const toggle = $('[data-dated-alerts-toggle]');
  if (!toggle || toggle.dataset.bound === 'true') return;
  toggle.dataset.bound = 'true';
  applyDatedAlertsCollapsed(readDatedAlertsCollapsed());
  toggle.addEventListener('click', () => {
    const nextCollapsed = !$('[data-dated-alerts-block]')?.classList.contains('is-collapsed');
    persistDatedAlertsCollapsed(nextCollapsed);
    applyDatedAlertsCollapsed(nextCollapsed);
  });
}

function updateDatedAlertSummary(count) {
  const summary = $('[data-dated-alert-summary]');
  if (!summary) return;
  summary.textContent = count
    ? `已有 ${count} 個日期提醒 · 收起後仍然會喺課堂日曆標示`
    : '未有日期提醒 · 可展開加入';
}

function renderOpsAlerts() {
  const root = $('[data-ops-alerts]');
  const list = $('[data-ops-alert-list]');
  const datedList = $('[data-dated-alert-list]');
  if (!root || !list) return;
  const notices = activeNotices();
  const dated = [...activeDatedAlerts()].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
  root.hidden = !notices.length && !dated.length;
  list.innerHTML = notices.map(operationalNoticeCard).join('');
  bindNoticeEditors(list);
  updateDatedAlertSummary(dated.length);
  if (datedList) {
    datedList.innerHTML = dated.length
      ? dated.map(datedAlertCard).join('')
      : '<div class="empty">未有日期提醒。課堂日曆唔會標賽馬日／封路，直至你加入。</div>';
    bindDatedAlertEditors(datedList);
  }
}

function checkLinesMarkup(notice) {
  const parts = [];
  if (notice.checkHowZh) {
    parts.push(`<p><strong>點查：</strong>${text(notice.checkHowZh)}</p>`);
    if (notice.checkHowEn) parts.push(`<p class="ops-alert-en">${text(notice.checkHowEn)}</p>`);
  }
  if (notice.checkWhenZh) {
    parts.push(`<p><strong>幾時查：</strong>${text(notice.checkWhenZh)}</p>`);
    if (notice.checkWhenEn) parts.push(`<p class="ops-alert-en">${text(notice.checkWhenEn)}</p>`);
  }
  return parts.join('');
}

function playbookDetailsMarkup(notice) {
  if (!isPlaybook(notice)) return checkLinesMarkup(notice);
  const scope = notice.scope
    ? `<p class="ops-scope"><strong>只提醒：</strong>${text((notice.scope.includeZh ?? []).join('；'))}。<strong>唔提醒：</strong>${text(
        (notice.scope.excludeZh ?? []).join('；')
      )}</p>`
    : '';
  const sources = (notice.sources ?? [])
    .map((source) => `<li>${externalLink(source.url, source.labelZh)}</li>`)
    .join('');
  const cadence = (notice.cadence ?? [])
    .map((item) => `<li>${text(item.labelZh)}</li>`)
    .join('');
  const example = notice.example
    ? `<div class="ops-playbook-example">
        <p><strong>${text(notice.example.titleZh)}</strong></p>
        <p>${text(notice.example.bodyZh)}</p>
        <p class="ops-alert-en">${text(notice.example.titleEn)}</p>
        <p class="ops-alert-en">${text(notice.example.bodyEn)}</p>
        <p>${(notice.example.links ?? [])
          .map((link) => externalLink(link.url, link.labelZh))
          .join(' · ')}</p>
      </div>`
    : '';
  return `${scope}
    ${checkLinesMarkup(notice)}
    ${sources ? `<h4>點查</h4><ul class="ops-playbook-list">${sources}</ul>` : ''}
    ${cadence ? `<h4>幾時查</h4><ul class="ops-playbook-list">${cadence}</ul>` : ''}
    ${example}`;
}

function operationalNoticeCard(notice) {
  const locations = noticeLocationLabels(notice);
  return `<article class="ops-alert ${isPlaybook(notice) ? 'is-playbook' : ''}" data-notice-card="${text(notice.id)}">
    <div class="ops-alert-head">
      <div>
        <h3>${text(notice.titleZh)}</h3>
        <p class="ops-alert-locations">${text(locations || '全線適用')}</p>
      </div>
      <button type="button" class="secondary" data-edit-notice>編輯</button>
    </div>
    <p>${text(notice.bodyZh)}</p>
    <p class="ops-alert-en">${text(notice.titleEn)}</p>
    <p class="ops-alert-en">${text(notice.bodyEn)}</p>
    ${playbookDetailsMarkup(notice)}
    <form class="ops-alert-form" data-notice-form hidden>
      <label>標題（中）<input name="titleZh" value="${text(notice.titleZh)}" required /></label>
      <label>標題（英）<input name="titleEn" value="${text(notice.titleEn)}" /></label>
      <label>內容（中）<textarea name="bodyZh" rows="3" required>${text(notice.bodyZh)}</textarea></label>
      <label>內容（英）<textarea name="bodyEn" rows="3">${text(notice.bodyEn)}</textarea></label>
      <label>點查（中）<textarea name="checkHowZh" rows="2">${text(notice.checkHowZh ?? '')}</textarea></label>
      <label>點查（英）<textarea name="checkHowEn" rows="2">${text(notice.checkHowEn ?? '')}</textarea></label>
      <label>幾時查（中）<textarea name="checkWhenZh" rows="2">${text(notice.checkWhenZh ?? '')}</textarea></label>
      <label>幾時查（英）<textarea name="checkWhenEn" rows="2">${text(notice.checkWhenEn ?? '')}</textarea></label>
      <div class="actions">
        <button type="submit">儲存注意事項</button>
        <button type="button" class="secondary" data-cancel-notice>返回</button>
      </div>
    </form>
  </article>`;
}

async function saveOperationalNotice(noticeId, input) {
  await api(`/api/operational-notices/${noticeId}`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  notice('注意事項已更新。');
  await load();
}

function datedAlertCard(alert) {
  const locations = noticeLocationLabels(alert);
  const source = alert.sourceUrl
    ? `<p>${externalLink(alert.sourceUrl, alert.sourceLabelZh || alert.sourceUrl)}</p>`
    : '';
  return `<article class="ops-alert is-dated ${alert.kind === 'stadium_closure' ? 'is-stadium' : 'is-race'}" data-dated-alert-card="${text(alert.id)}">
    <div class="ops-alert-head">
      <div>
        <h3>${text(alert.titleZh)}</h3>
        <p class="ops-alert-locations">${text(alert.date)} · ${text(datedAlertKindLabel(alert.kind))} · ${text(
          datedAlertSessionLabel(alert.session)
        )} · ${text(locations || '全線適用')}</p>
      </div>
      <button type="button" class="secondary" data-edit-dated-alert>編輯</button>
    </div>
    <p>${text(alert.bodyZh)}</p>
    <p class="ops-alert-en">${text(alert.titleEn)}</p>
    <p class="ops-alert-en">${text(alert.bodyEn)}</p>
    ${source}
    <form class="ops-alert-form" data-dated-alert-form hidden>
      <label>日期（香港）<input name="date" type="date" value="${text(alert.date)}" required /></label>
      <label>
        類型
        <select name="kind">
          <option value="race_day" ${alert.kind === 'race_day' ? 'selected' : ''}>跑馬地賽馬日（學牌禁行）</option>
          <option value="stadium_closure" ${alert.kind === 'stadium_closure' ? 'selected' : ''}>大球場封路／學牌（須有 TD 通告）</option>
        </select>
      </label>
      <label>
        日／夜
        <select name="session">
          <option value="night" ${alert.session === 'night' ? 'selected' : ''}>夜</option>
          <option value="day" ${alert.session === 'day' ? 'selected' : ''}>日</option>
          <option value="all" ${alert.session === 'all' ? 'selected' : ''}>全日</option>
        </select>
      </label>
      <label>標題（中）<input name="titleZh" value="${text(alert.titleZh)}" required /></label>
      <label>標題（英）<input name="titleEn" value="${text(alert.titleEn ?? '')}" /></label>
      <label>內容（中）<textarea name="bodyZh" rows="3" required>${text(alert.bodyZh)}</textarea></label>
      <label>內容（英）<textarea name="bodyEn" rows="2">${text(alert.bodyEn ?? '')}</textarea></label>
      <label>來源連結<input name="sourceUrl" type="url" value="${text(alert.sourceUrl ?? '')}" /></label>
      <label>短標（日曆格）<input name="shortLabelZh" value="${text(alert.shortLabelZh ?? '')}" /></label>
      <label class="inline-check"><input type="checkbox" name="active" ${alert.active !== false ? 'checked' : ''} /> 顯示喺日曆</label>
      <div class="actions">
        <button type="submit">儲存日期提醒</button>
        <button type="button" class="secondary" data-cancel-dated-alert>返回</button>
      </div>
    </form>
  </article>`;
}

async function saveDatedAlert(alertId, input) {
  await api(`/api/dated-route-alerts/${alertId}`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  notice('日期提醒已更新。');
  await load();
}

function bindDatedAlertEditors(root = document) {
  $$('[data-dated-alert-card]', root).forEach((card) => {
    const alertId = card.dataset.datedAlertCard;
    const editButton = $('[data-edit-dated-alert]', card);
    const form = $('[data-dated-alert-form]', card);
    const cancelButton = $('[data-cancel-dated-alert]', card);
    if (!editButton || !form) return;
    editButton.addEventListener('click', () => {
      form.hidden = false;
      editButton.hidden = true;
      form.elements.titleZh.focus();
    });
    cancelButton?.addEventListener('click', () => {
      form.hidden = true;
      editButton.hidden = false;
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = Object.fromEntries(new FormData(form));
      input.active = Boolean(form.elements.active?.checked);
      try {
        await saveDatedAlert(alertId, input);
      } catch (error) {
        notice(error.message, true);
      }
    });
  });
}

function bindNoticeEditors(root = document) {
  $$('[data-notice-card]', root).forEach((card) => {
    const noticeId = card.dataset.noticeCard;
    const editButton = $('[data-edit-notice]', card);
    const form = $('[data-notice-form]', card);
    const cancelButton = $('[data-cancel-notice]', card);
    if (!editButton || !form) return;
    editButton.addEventListener('click', () => {
      form.hidden = false;
      editButton.hidden = true;
      form.elements.titleZh.focus();
    });
    cancelButton?.addEventListener('click', () => {
      form.hidden = true;
      editButton.hidden = false;
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = Object.fromEntries(new FormData(form));
      try {
        await saveOperationalNotice(noticeId, input);
      } catch (error) {
        notice(error.message, true);
      }
    });
  });
}

function licensingStageLabel(stage) {
  return (
    {
      beginner: '完全新手',
      passed_mct: '已通過強制試',
      learner: '已有學牌',
      part_c_booked: '已排丙部',
      licensed: '已有牌照',
    }[stage] ?? stage
  );
}

function languageLabel(language) {
  return language === 'en' ? 'English' : '繁體中文';
}

function remainingFromCounts(purchased, used) {
  const purchasedCount = Number(purchased);
  if (!Number.isInteger(purchasedCount) || purchasedCount <= 0) return null;
  const usedCount = Number(used);
  if (!Number.isInteger(usedCount) || usedCount < 0) return purchasedCount;
  return Math.max(0, purchasedCount - usedCount);
}

function hasBoughtPackage(student) {
  return student?.boughtPackage === true || student?.hasBoughtPackage === true;
}

function hasLessonTypeSplit(student) {
  if (student?.hasLessonTypeSplit === true) return true;
  if (student?.hasLessonTypeSplit === false) return false;
  const instructor = Number(student?.purchasedInstructorLessons);
  const practice = Number(student?.purchasedPracticeLessons);
  return Number.isInteger(instructor) && instructor >= 0 && Number.isInteger(practice) && practice >= 0;
}

function remainingTypeRow(label, remaining, purchased, used, unit = '堂') {
  if (remaining == null) {
    return `<p class="student-remaining is-empty">未有已購${text(label)}，不顯示剩餘${text(unit)}</p>
      <p class="student-counts">${text(label)} 已購 ${purchased ?? 0}／已用 ${used ?? 0}</p>`;
  }
  return `<p class="student-remaining">剩餘${text(label)} <strong>${remaining}</strong> ${text(unit)}</p>
      <p class="student-counts">${text(label)} 已購 ${purchased ?? 0}／已用 ${used ?? 0}</p>`;
}

function studentRemainingMarkup(student) {
  if (!hasBoughtPackage(student)) {
    return '<p class="student-package-flag is-no">未買套餐</p>';
  }

  const badge = '<p class="student-package-flag is-yes">已買套餐</p>';
  if (hasLessonTypeSplit(student)) {
    const instructorRemaining =
      student.remainingInstructorLessons === undefined
        ? remainingFromCounts(student.purchasedInstructorLessons, student.usedInstructorLessons)
        : student.remainingInstructorLessons;
    const practiceRemaining =
      student.remainingPracticeLessons === undefined
        ? remainingFromCounts(student.purchasedPracticeLessons, student.usedPracticeLessons)
        : student.remainingPracticeLessons;
    const examRemaining =
      student.remainingExamRentals === undefined
        ? remainingFromCounts(student.purchasedExamRentals ?? 1, student.usedExamRentals)
        : student.remainingExamRentals;
    return `${badge}${remainingTypeRow(
      '導師堂',
      instructorRemaining,
      student.purchasedInstructorLessons,
      student.usedInstructorLessons
    )}${remainingTypeRow(
      '考試技巧練習',
      practiceRemaining,
      student.purchasedPracticeLessons,
      student.usedPracticeLessons
    )}${remainingTypeRow(
      '考試當日車輛安排',
      examRemaining,
      student.purchasedExamRentals ?? 1,
      student.usedExamRentals ?? 0,
      '次'
    )}`;
  }

  return `${badge}<p class="student-remaining is-empty">已買套餐，尚未分開導師堂／考試技巧練習</p>`;
}

function remainingPreviewText(label, remaining, unit = '堂') {
  if (remaining == null) return `未有已購${label}，不顯示剩餘${unit}`;
  return `剩餘${label} ${remaining} ${unit}`;
}

function optionalFormCount(value) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  return Number(value);
}

function studentCard(student) {
  return `<article class="student-card" data-student-card="${text(student.id)}" tabindex="0">
    <div class="student-card-body">
      <h3>${text(student.name)}</h3>
      <p>WhatsApp ${text(student.whatsapp || '未有號碼')}</p>
      <p>${text(licensingStageLabel(student.licensingStage))} · ${text(languageLabel(student.preferredLanguage))}</p>
      ${studentRemainingMarkup(student)}
    </div>
    <button type="button" class="secondary" data-edit-student>編輯</button>
  </article>`;
}

function closeStudentEditor() {
  const listView = $('[data-student-list-view]');
  const editView = $('[data-student-edit-view]');
  if (listView) listView.hidden = false;
  if (editView) editView.hidden = true;
  $('[data-student-edit-form]')?.reset();
}

async function openStudentEditor(studentId) {
  const student = await api(`/api/students/${encodeURIComponent(studentId)}`);
  const form = $('[data-student-edit-form]');
  if (!form) return;
  form.elements.id.value = student.id;
  form.elements.name.value = student.name ?? '';
  form.elements.whatsapp.value = student.whatsapp ?? '';
  form.elements.preferredLanguage.value = student.preferredLanguage === 'en' ? 'en' : 'zh-Hant';
  form.elements.licensingStage.value = student.licensingStage ?? 'beginner';
  form.elements.boughtPackage.checked = student.boughtPackage === true;
  form.elements.purchasedInstructorLessons.value = student.purchasedInstructorLessons ?? '';
  form.elements.usedInstructorLessons.value = student.usedInstructorLessons ?? '';
  form.elements.purchasedPracticeLessons.value = student.purchasedPracticeLessons ?? '';
  form.elements.usedPracticeLessons.value = student.usedPracticeLessons ?? '';
  form.elements.purchasedExamRentals.value = student.purchasedExamRentals ?? '';
  form.elements.usedExamRentals.value = student.usedExamRentals ?? '';
  form.elements.purchasedLessons.value = student.purchasedLessons ?? 0;
  form.elements.usedLessons.value = student.usedLessons ?? 0;
  updateStudentRemainingPreview();
  $('[data-student-edit-heading]').textContent = `編輯學員 · ${student.name}`;
  $('[data-student-list-view]').hidden = true;
  $('[data-student-edit-view]').hidden = false;
  form.elements.name.focus();
  $('[data-student-edit-view]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function saveStudent(input) {
  const studentId = input.id;
  const instructorPurchased = optionalFormCount(input.purchasedInstructorLessons);
  const practicePurchased = optionalFormCount(input.purchasedPracticeLessons);
  if ((instructorPurchased == null) !== (practicePurchased == null)) {
    throw new Error('請同時填寫導師堂同考試技巧練習已購堂數');
  }
  const payload = {
    name: input.name,
    whatsapp: input.whatsapp,
    preferredLanguage: input.preferredLanguage,
    licensingStage: input.licensingStage,
    boughtPackage: $('[data-student-edit-form]')?.elements.boughtPackage?.checked === true,
    purchasedLessons: Number(input.purchasedLessons),
    usedLessons: Number(input.usedLessons),
  };
  if (instructorPurchased != null && practicePurchased != null) {
    payload.purchasedInstructorLessons = instructorPurchased;
    payload.purchasedPracticeLessons = practicePurchased;
    payload.usedInstructorLessons = optionalFormCount(input.usedInstructorLessons) ?? 0;
    payload.usedPracticeLessons = optionalFormCount(input.usedPracticeLessons) ?? 0;
  }
  const examPurchased = optionalFormCount(input.purchasedExamRentals);
  const examUsed = optionalFormCount(input.usedExamRentals);
  if (examPurchased != null) {
    payload.purchasedExamRentals = examPurchased;
    payload.usedExamRentals = examUsed ?? 0;
  } else if (examUsed != null) {
    payload.usedExamRentals = examUsed;
  }
  await api(`/api/students/${encodeURIComponent(studentId)}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  notice('學員資料已更新。');
  closeStudentEditor();
  await load();
}

function setRemainingPreview(selector, text, isEmpty) {
  const preview = $(selector);
  if (!preview) return;
  preview.textContent = text;
  preview.classList.toggle('is-empty', isEmpty);
}

function updateStudentRemainingPreview() {
  const form = $('[data-student-edit-form]');
  if (!form) return;
  const boughtPackage = form.elements.boughtPackage?.checked === true;
  const instructorPurchased = optionalFormCount(form.elements.purchasedInstructorLessons.value);
  const practicePurchased = optionalFormCount(form.elements.purchasedPracticeLessons.value);
  const splitReady = boughtPackage && instructorPurchased != null && practicePurchased != null;
  const instructorRemaining = splitReady
    ? remainingFromCounts(instructorPurchased, optionalFormCount(form.elements.usedInstructorLessons.value) ?? 0)
    : null;
  const practiceRemaining = splitReady
    ? remainingFromCounts(practicePurchased, optionalFormCount(form.elements.usedPracticeLessons.value) ?? 0)
    : null;
  const examPurchased = optionalFormCount(form.elements.purchasedExamRentals.value);
  const examRemaining = splitReady
    ? remainingFromCounts(
        examPurchased ?? 1,
        optionalFormCount(form.elements.usedExamRentals.value) ?? 0
      )
    : null;
  const combinedRemaining = remainingFromCounts(
    form.elements.purchasedLessons.value,
    form.elements.usedLessons.value
  );

  if (!boughtPackage) {
    setRemainingPreview('[data-instructor-remaining-preview]', '未買套餐，不顯示套餐剩餘堂數', true);
    setRemainingPreview('[data-practice-remaining-preview]', '未買套餐，不顯示套餐剩餘堂數', true);
    setRemainingPreview('[data-exam-rental-remaining-preview]', '未買套餐，不顯示套餐剩餘次數', true);
  } else if (!splitReady) {
    setRemainingPreview(
      '[data-instructor-remaining-preview]',
      '已買套餐，尚未分開導師堂／考試技巧練習',
      true
    );
    setRemainingPreview(
      '[data-practice-remaining-preview]',
      '已買套餐，尚未分開導師堂／考試技巧練習',
      true
    );
    setRemainingPreview(
      '[data-exam-rental-remaining-preview]',
      '已買套餐，尚未分開導師堂／考試技巧練習',
      true
    );
  } else {
    setRemainingPreview(
      '[data-instructor-remaining-preview]',
      remainingPreviewText('導師堂', instructorRemaining),
      instructorRemaining == null
    );
    setRemainingPreview(
      '[data-practice-remaining-preview]',
      remainingPreviewText('考試技巧練習', practiceRemaining),
      practiceRemaining == null
    );
    setRemainingPreview(
      '[data-exam-rental-remaining-preview]',
      remainingPreviewText('考試當日車輛安排', examRemaining, '次'),
      examRemaining == null
    );
  }
  setRemainingPreview(
    '[data-combined-remaining-preview]',
    combinedRemaining == null ? '未有合併已購課堂，不顯示剩餘堂數' : `合併剩餘 ${combinedRemaining} 堂`,
    combinedRemaining == null
  );
}

function bindStudentEditor() {
  const form = $('[data-student-edit-form]');
  if (!form || form.dataset.bound === 'true') return;
  form.dataset.bound = 'true';
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await saveStudent(Object.fromEntries(new FormData(form)));
    } catch (error) {
      notice(error.message, true);
    }
  });
  form.elements.boughtPackage?.addEventListener('change', updateStudentRemainingPreview);
  [
    'purchasedInstructorLessons',
    'usedInstructorLessons',
    'purchasedPracticeLessons',
    'usedPracticeLessons',
    'purchasedExamRentals',
    'usedExamRentals',
    'purchasedLessons',
    'usedLessons',
  ].forEach((name) => {
    form.elements[name]?.addEventListener('input', updateStudentRemainingPreview);
  });
  $('[data-student-edit-back]')?.addEventListener('click', closeStudentEditor);
  $('[data-student-edit-cancel]')?.addEventListener('click', closeStudentEditor);
}

function bindStudentCards(root = document) {
  $$('[data-student-card]', root).forEach((card) => {
    const studentId = card.dataset.studentCard;
    const open = (event) => {
      event.preventDefault();
      openStudentEditor(studentId).catch((error) => notice(error.message, true));
    };
    $('[data-edit-student]', card)?.addEventListener('click', (event) => {
      event.stopPropagation();
      open(event);
    });
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open(event);
      }
    });
  });
}

function renderStudents() {
  const list = $('[data-students]');
  list.innerHTML = state.data.students.length
    ? state.data.students.map(studentCard).join('')
    : '<div class="empty">未有學員</div>';
  bindStudentCards(list);

  $('[data-lessons]').innerHTML = state.data.lessons.length
    ? state.data.lessons
        .sort((a, b) => new Date(a.scheduledStart) - new Date(b.scheduledStart))
        .map((lesson) => {
          const student = state.data.students.find((item) => item.id === lesson.studentId);
          const location = state.data.locations.find((item) => item.id === lesson.locationId);
          const type = state.data.lessonTypes[lesson.lessonType];
          const notes = lessonNotes(lesson);
          return `<article class="card" data-lesson-card="${lesson.id}">
            <span class="status">${text(lesson.status)}</span>
            <h3>${text(student?.name)} · ${text(type?.labelZh)}</h3>
            <p>${formatDate(lesson.scheduledStart)}</p>
            <p><strong>地點：${text(location?.labelZh || '未設定')}</strong></p>
            ${locationNoticeMarkup(lesson.locationId, { compact: true, dateKey: dateKey(lesson.scheduledStart) })}
            <div class="lesson-notes-block">
              ${notes ? `<p class="lesson-notes">${text(notes)}</p>` : `<p class="lesson-notes is-empty">未有備註</p>`}
              <button type="button" class="secondary notes-edit" data-edit-notes>編輯備註</button>
              <form class="notes-form" data-notes-form hidden>
                <textarea name="notes" rows="3" placeholder="例如：考試時間、帶走車匙、特別注意">${text(notes)}</textarea>
                <div class="actions">
                  <button type="submit">儲存備註</button>
                  <button type="button" class="secondary" data-cancel-notes>取消</button>
                </div>
              </form>
            </div>
            <div class="actions" data-lesson-actions="${lesson.id}">
              ${canModifyLesson(lesson) ? `<button type="button" class="secondary" data-reschedule-toggle>改時間</button>` : ''}
              <button type="button" class="secondary" data-reschedule-draft>改期草稿</button>
              <button type="button" class="secondary" data-weather>天氣通知草稿</button>
              <button type="button" data-confirm>標記已確認</button>
              <button type="button" data-complete>標記已完成</button>
              ${canModifyLesson(lesson) ? `<button type="button" class="secondary" data-no-show-lesson>標記缺席</button>` : ''}
              ${canModifyLesson(lesson) ? `<button type="button" class="danger" data-cancel-lesson>取消</button>` : ''}
              <button type="button" class="danger" data-delete-lesson>刪除</button>
            </div>
            ${canModifyLesson(lesson)
              ? `<form class="reschedule-form card-reschedule-form" data-reschedule-form hidden>
              <label class="reschedule-label">
                新上課時間
                <input type="datetime-local" name="scheduledStart" value="${toDateTimeLocalValue(lesson.scheduledStart)}" required />
              </label>
              <div class="actions">
                <button type="submit">儲存新時間</button>
                <button type="button" class="secondary" data-cancel-reschedule>返回</button>
              </div>
            </form>`
              : ''}
          </article>`;
        })
        .join('')
    : '<div class="empty">未建立課堂</div>';

  bindLessonNoteEditors($('[data-lessons]'));

  $$('[data-lesson-actions]').forEach((actions) => {
    const lessonId = actions.dataset.lessonActions;
    $('[data-reschedule-draft]', actions)?.addEventListener('click', () => draftReschedule(lessonId));
    $('[data-weather]', actions)?.addEventListener('click', () => draftNotice(lessonId, 'weather'));
    $('[data-confirm]', actions)?.addEventListener('click', () => updateLessonStatus(lessonId, 'confirmed'));
    $('[data-complete]', actions)?.addEventListener('click', () => updateLessonStatus(lessonId, 'completed'));
  });
}

async function draftReschedule(lessonId) {
  const preferredStart = window.prompt('輸入最早可行時間，例如 2026-08-10T09:00');
  if (!preferredStart) return;
  const parsed = new Date(preferredStart);
  if (!Number.isFinite(parsed.getTime())) return notice('日期格式不正確。', true);
  try {
    await api('/api/agent/operations/draft-reschedule', {
      method: 'POST',
      body: JSON.stringify({ lessonId, preferredStart: parsed.toISOString(), notes: '' }),
    });
    notice('已建立改期草稿，原有時段未被更改。');
    await load();
    $('[data-tab="approvals"]').click();
  } catch (error) {
    notice(error.message, true);
  }
}

async function draftNotice(lessonId, noticeType) {
  const notes = window.prompt('請輸入供真人審核嘅通知內容');
  if (!notes) return;
  try {
    await api('/api/agent/operations/draft-notice', {
      method: 'POST',
      body: JSON.stringify({ lessonId, noticeType, notes }),
    });
    notice('已建立高風險通知草稿，課堂安排未被更改。');
    await load();
    $('[data-tab="approvals"]').click();
  } catch (error) {
    notice(error.message, true);
  }
}

async function updateLessonStatus(lessonId, status) {
  const lesson = state.data?.lessons?.find((item) => item.id === lessonId);
  const reason = status === 'cancelled' ? window.prompt('取消原因（必填）') : '';
  if (status === 'cancelled' && !reason) return;
  const payload = { status, reason };
  if (status === 'cancelled' && lesson?.packageEntitlementDeducted) {
    const refund = window.confirm(
      '呢堂已扣套餐剩餘。要退返 1 堂／次嗎？\n\n確定＝退返\n取消＝照計，唔退返'
    );
    payload.keepPackageCount = !refund;
  }
  try {
    await api(`/api/lessons/${lessonId}/status`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    notice(
      status === 'cancelled'
        ? payload.keepPackageCount
          ? '課堂已取消，套餐堂數照計、唔退返。'
          : '課堂已取消。'
        : status === 'no_show'
          ? '課堂已標記為缺席，套餐堂數照計。'
          : `課堂已標記為 ${status}。`
    );
    await load();
  } catch (error) {
    notice(error.message, true);
  }
}

async function deleteScheduledLesson(lessonId) {
  const lesson = state.data?.lessons?.find((item) => item.id === lessonId);
  const deducted = Boolean(lesson?.packageEntitlementDeducted);
  const confirmed = window.confirm(
    deducted ? '確定刪除呢個課堂？已扣嘅套餐會退返 1 堂／次。' : '確定刪除呢個課堂？'
  );
  if (!confirmed) return;
  try {
    await api(`/api/lessons/${lessonId}/delete`, { method: 'POST' });
    notice(deducted ? '課堂已刪除，套餐剩餘已退返。' : '課堂已刪除。');
    await load();
  } catch (error) {
    notice(error.message, true);
  }
}

async function rescheduleLesson(lessonId, scheduledStart) {
  const parsed = new Date(scheduledStart);
  if (!Number.isFinite(parsed.getTime())) throw new Error('上課時間不正確。');
  await api(`/api/lessons/${lessonId}/reschedule`, {
    method: 'POST',
    body: JSON.stringify({ scheduledStart: parsed.toISOString() }),
  });
  notice('課堂時間已更新。');
  await load();
}

function bindRescheduleToggle(card, lessonId) {
  if (!card) return;
  const toggle = $('[data-reschedule-toggle]', card);
  const form = $('[data-reschedule-form]', card);
  const cancelButton = $('[data-cancel-reschedule]', card);
  if (!toggle || !form) return;

  toggle.addEventListener('click', () => {
    form.hidden = false;
    toggle.hidden = true;
    form.elements.scheduledStart.focus();
  });
  cancelButton?.addEventListener('click', () => {
    form.hidden = true;
    toggle.hidden = false;
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await rescheduleLesson(lessonId, form.elements.scheduledStart.value);
    } catch (error) {
      notice(error.message, true);
    }
  });
}

function bindLessonActions(root = document) {
  $$('[data-lesson-card]', root).forEach((card) => {
    const lessonId = card.dataset.lessonCard;
    $('[data-cancel-lesson]', card)?.addEventListener('click', () => updateLessonStatus(lessonId, 'cancelled'));
    $('[data-no-show-lesson]', card)?.addEventListener('click', () => updateLessonStatus(lessonId, 'no_show'));
    $('[data-delete-lesson]', card)?.addEventListener('click', () => deleteScheduledLesson(lessonId));
    bindRescheduleToggle(card, lessonId);
  });
}

async function saveLessonNotes(lessonId, notes) {
  await api(`/api/lessons/${lessonId}/notes`, {
    method: 'POST',
    body: JSON.stringify({ notes }),
  });
  notice('備註已更新。');
  await load();
}

function bindLessonNoteEditors(root = document) {
  $$('[data-lesson-card]', root).forEach((card) => {
    const lessonId = card.dataset.lessonCard;
    const editButton = $('[data-edit-notes]', card);
    const form = $('[data-notes-form]', card);
    const cancelButton = $('[data-cancel-notes]', card);
    if (!editButton || !form) return;

    editButton.addEventListener('click', () => {
      form.hidden = false;
      editButton.hidden = true;
      form.elements.notes.focus();
    });
    cancelButton?.addEventListener('click', () => {
      form.hidden = true;
      editButton.hidden = false;
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await saveLessonNotes(lessonId, form.elements.notes.value);
      } catch (error) {
        notice(error.message, true);
      }
    });
  });
}

function renderWorkflows() {
  const root = $('[data-workflows]');
  root.replaceChildren();
  const allWorkflows = [...state.data.workflows].sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
  );
  const pendingWorkflows = allWorkflows.filter(
    (workflow) => workflow.status === 'pending_approval'
  );
  const recentDecided = allWorkflows
    .filter((workflow) => workflow.status === 'approved' || workflow.status === 'rejected')
    .slice(0, 5);

  $('[data-pending-count]').textContent = String(pendingWorkflows.length);

  if (!pendingWorkflows.length) {
    root.innerHTML = '<div class="empty">目前沒有待批准事項</div>';
  }

  for (const workflow of pendingWorkflows) {
    root.append(createWorkflowCard(workflow, true));
  }

  if (recentDecided.length) {
    const heading = document.createElement('div');
    heading.className = 'section-heading';
    heading.innerHTML = '<h3>最近已處理</h3><span class="footnote">不會計入上方待批准數目</span>';
    root.append(heading);
    for (const workflow of recentDecided) {
      root.append(createWorkflowCard(workflow, false));
    }
  }
}

function createWorkflowCard(workflow, isPending) {
  const node = $('[data-workflow-template]').content.cloneNode(true);
  const card = $('.workflow', node);
  const student = state.data.students.find((item) => item.id === workflow.studentId);
  const lesson = state.data.lessons.find((item) => item.id === workflow.entityId);
  const location = state.data.locations.find((item) => item.id === lesson?.locationId);
  const workflowLabels = {
    schedule_lesson: '排堂建議',
    reschedule_lesson: '改期建議',
    lesson_reminder: '課堂提醒',
    weather_notice: '天氣安排',
    late_notice: '遲到安排',
    cancellation_notice: '取消安排',
    vehicle_change_notice: '車輛更改',
  };
  $('[data-workflow-title]', card).textContent =
    `${student?.name ?? '學員'} · ${workflowLabels[workflow.type] ?? workflow.type}`;
  $('[data-created]', card).textContent = formatDate(workflow.createdAt);
  $('.status', card).textContent =
    workflow.status === 'pending_approval'
      ? '待批准'
      : workflow.status === 'approved'
        ? '已批准・待人手發送'
        : '已拒絕';
  const locationLine = $('[data-workflow-location]', card);
  if (locationLine) {
    locationLine.textContent = location
      ? `地點：${location.labelZh}`
      : '地點：未有課堂地點資料';
    const existing = locationLine.nextElementSibling;
    if (existing?.classList.contains('lesson-route-alerts')) existing.remove();
    const markup = locationNoticeMarkup(lesson?.locationId, {
      compact: true,
      dateKey: lesson?.scheduledStart ? dateKey(lesson.scheduledStart) : '',
    });
    if (markup) locationLine.insertAdjacentHTML('afterend', markup);
  }
  const select = $('[data-slot]', card);
  select.innerHTML = (workflow.proposedSlots || [])
    .map(
      (slot) =>
        `<option value="${slot}" ${slot === workflow.selectedSlot ? 'selected' : ''}>${formatDate(slot)}</option>`
    )
    .join('');
  select.parentElement.hidden = !(workflow.proposedSlots || []).length;
  const draft = $('[data-draft]', card);
  draft.value = workflow.draftContent;
  const escalation = $('[data-escalation]', card);
  if (workflow.escalations?.length) {
    escalation.hidden = false;
    escalation.textContent = `需要真人額外確認：${workflow.escalations.join('、')}`;
  }

  $('[data-approve]', card).hidden = !isPending;
  $('[data-reject]', card).hidden = !isPending;
  select.disabled = !isPending;
  draft.disabled = !isPending;
  $('[data-copy]', card).disabled = workflow.status !== 'approved';

  $('[data-approve]', card).addEventListener('click', async () => {
    try {
      await api(`/api/workflows/${workflow.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          selectedSlot: select.value,
          draftContent: draft.value,
          confirmEscalationReview: workflow.escalations.length
            ? window.confirm('你確認已由真人審核高風險內容？')
            : false,
        }),
      });
      notice('時段已批准；訊息仍未發送。');
      await load();
    } catch (error) {
      notice(error.message, true);
    }
  });
  $('[data-copy]', card).addEventListener('click', async () => {
    await navigator.clipboard.writeText(workflow.draftContent);
    notice('已複製經批准訊息，請由真人在 WhatsApp 發送。');
  });
  $('[data-reject]', card).addEventListener('click', async () => {
    const reason = window.prompt('請輸入拒絕原因');
    if (!reason) return;
    try {
      await api(`/api/workflows/${workflow.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      notice('草稿已拒絕並保留審計記錄。');
      await load();
    } catch (error) {
      notice(error.message, true);
    }
  });
  return node;
}

function formatHkd(value) {
  return `HK$${Math.round(Number(value) || 0).toLocaleString('en-HK')}`;
}

function lessonStatusLabel(status) {
  return (
    {
      requested: '已查詢',
      draft: '草稿',
      pending_approval: '待批准',
      approved: '已批准',
      confirmed: '已確認',
      completed: '已完成',
      cancelled: '已取消',
      no_show: '缺席',
    }[status] ?? status
  );
}

function renderAccounting() {
  const report = state.data.accounting;
  if (!report) return;
  $('[data-accounting-note]').textContent = report.note;
  const monthSelect = $('[data-accounting-month]');
  const current = monthSelect.value;
  monthSelect.innerHTML = ['<option value="">全部月份</option>']
    .concat((report.availableMonths ?? []).map((month) => `<option value="${month}">${month}</option>`))
    .join('');
  if ([...monthSelect.options].some((option) => option.value === current)) {
    monthSelect.value = current;
  }

  const totals = report.totals;
  $('[data-accounting-stats]').innerHTML = [
    ['已實現收入', formatHkd(totals.realizedHkd), `${totals.realizedCount} 堂已完成`],
    ['已預訂金額', formatHkd(totals.bookedHkd), `${totals.bookedCount} 堂未上`],
    ['取消金額', formatHkd(totals.cancelledHkd), `${totals.cancelledCount} 堂`],
    ['缺席金額', formatHkd(totals.noShowHkd), `${totals.noShowCount} 堂`],
  ]
    .map(
      ([label, value, hint]) =>
        `<article class="stat"><span>${label}</span><strong>${value}</strong><span>${hint}</span></article>`
    )
    .join('');

  const typeRows = Object.entries(report.byLessonType)
    .filter(([, bucket]) => bucket.count)
    .map(([type, bucket]) => {
      const label = state.data.lessonTypes[type]?.labelZh ?? type;
      return `<tr>
        <td>${text(label)}</td>
        <td>${bucket.count}</td>
        <td>${formatHkd(bucket.realizedHkd)}</td>
        <td>${formatHkd(bucket.bookedHkd)}</td>
        <td>${formatHkd(bucket.cancelledHkd)}</td>
      </tr>`;
    });
  $('[data-accounting-types]').innerHTML = typeRows.join('') || '<tr><td colspan="5">未有課堂</td></tr>';

  const locationRows = Object.entries(report.byLocation)
    .filter(([, bucket]) => bucket.count)
    .map(([id, bucket]) => {
      const label = state.data.locations.find((location) => location.id === id)?.labelZh ?? id;
      return `<tr>
        <td>${text(label)}</td>
        <td>${bucket.count}</td>
        <td>${formatHkd(bucket.realizedHkd)}</td>
        <td>${formatHkd(bucket.bookedHkd)}</td>
        <td>${formatHkd(bucket.cancelledHkd)}</td>
      </tr>`;
    });
  $('[data-accounting-locations]').innerHTML = locationRows.join('') || '<tr><td colspan="5">未有課堂</td></tr>';

  const monthRows = Object.entries(report.byMonth)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(
      ([month, bucket]) => `<tr>
        <td>${month}</td>
        <td>${bucket.count}</td>
        <td>${formatHkd(bucket.realizedHkd)}</td>
        <td>${formatHkd(bucket.bookedHkd)}</td>
        <td>${formatHkd(bucket.cancelledHkd + bucket.noShowHkd)}</td>
      </tr>`
    );
  $('[data-accounting-months]').innerHTML = monthRows.join('') || '<tr><td colspan="5">未有課堂</td></tr>';

  const payments = report.payments;
  $('[data-accounting-payments]').innerHTML = [
    ['已收款', payments.paid.amountHkd, payments.paid.count],
    ['未收（報價／出單）', payments.outstandingHkd, payments.quoted.count + payments.invoiced.count],
    ['已退款', payments.refunded.amountHkd, payments.refunded.count],
  ]
    .map(
      ([label, amount, count]) =>
        `<article class="stat"><span>${label}</span><strong>${formatHkd(amount)}</strong><span>${count} 筆</span></article>`
    )
    .join('');

  const studentRows = (report.studentLeaderboard ?? []).map((row) => {
    const student = state.data.students.find((item) => item.id === row.studentId);
    return `<tr>
      <td>${text(student?.name ?? '未命名學員')}</td>
      <td>${formatHkd(row.realizedHkd)}</td>
      <td>${formatHkd(row.bookedHkd)}</td>
      <td>${row.count}</td>
    </tr>`;
  });
  $('[data-accounting-students]').innerHTML = studentRows.join('') || '<tr><td colspan="4">未有學員金額</td></tr>';

  const lineRows = (report.lines ?? []).map((line) => {
    const student = state.data.students.find((item) => item.id === line.studentId);
    const type = state.data.lessonTypes[line.lessonType];
    const location = state.data.locations.find((item) => item.id === line.locationId);
    return `<tr>
      <td>${formatDate(line.scheduledStart)}</td>
      <td>${text(student?.name ?? '未命名學員')}</td>
      <td>${text(type?.labelZh ?? line.lessonType)}</td>
      <td>${text(location?.labelZh ?? '')}</td>
      <td>${lessonStatusLabel(line.status)}</td>
      <td>${formatHkd(line.amountHkd)}</td>
    </tr>`;
  });
  $('[data-accounting-lines]').innerHTML = lineRows.join('') || '<tr><td colspan="6">未有課堂明細</td></tr>';
}

function renderBrief() {
  const brief = state.data.dailyBrief;
  const standing = brief.operationalNotices ?? activeNotices();
  const locationHits = brief.locationNotices ?? [];
  const dated = brief.datedRouteAlerts ?? datedAlertsForDate(brief.date);
  const briefNotices = $('[data-brief-notices]');
  if (briefNotices) {
    const datedMarkup = dated
      .map(
        (item) => `<article class="ops-alert is-dated ${item.kind === 'stadium_closure' ? 'is-stadium' : 'is-race'}">
          <h3>${text(item.titleZh)}</h3>
          <p class="ops-alert-locations">${text(item.date)} · ${text(datedAlertKindLabel(item.kind))} · 明日適用</p>
          <p>${text(item.bodyZh)}</p>
          <p class="ops-alert-en">${text(item.bodyEn)}</p>
        </article>`
      )
      .join('');
    const standingMarkup = standing
      .map((item) => {
        const tomorrowHit = locationHits.some((notice) => notice.id === item.id);
        return `<article class="ops-alert ${isPlaybook(item) ? 'is-playbook' : ''}">
          <h3>${text(item.titleZh)}</h3>
          <p class="ops-alert-locations">${text(noticeLocationLabels(item) || '全線適用')}${
            tomorrowHit ? ' · 明日掃桿埔課堂適用' : ''
          }</p>
          <p>${text(item.bodyZh)}</p>
          <p class="ops-alert-en">${text(item.bodyEn)}</p>
          ${playbookDetailsMarkup(item)}
        </article>`;
      })
      .join('');
    briefNotices.innerHTML = datedMarkup || standingMarkup
      ? `${datedMarkup}${standingMarkup}`
      : '<div class="empty">未有常設注意事項</div>';
  }
  const blocks = [
    [
      `課堂 · ${brief.date}`,
      brief.lessons.length
        ? brief.lessons
            .map((lesson) => {
              const location = state.data.locations.find((item) => item.id === lesson.locationId);
              return `<p>${formatDate(lesson.scheduledStart)} · ${text(location?.labelZh ?? '')}</p>
                ${locationNoticeMarkup(lesson.locationId, { compact: true, dateKey: dateKey(lesson.scheduledStart) })}`;
            })
            .join('')
        : '<p>未有課堂</p>',
    ],
    ['考試倒數（14 日）', `<strong>${brief.examAlerts.length}</strong><p>需要跟進</p>`],
    ['付款待辦', `<strong>${brief.paymentAlerts.length}</strong><p>報價／發票未完成</p>`],
  ];
  $('[data-brief]').innerHTML = blocks
    .map(([title, content]) => `<article class="card"><h3>${title}</h3>${content}</article>`)
    .join('');
}

function phoneCalendarReasonMessage(reason) {
  if (reason === 'reused_admin_token') {
    return '請設定獨立嘅 OPS_CALENDAR_TOKEN，唔好同管理員 Token 用同一個。';
  }
  if (reason === 'missing') {
    return '尚未設定 OPS_CALENDAR_TOKEN。設定後先會有訂閱連結；呢個密鑰只用於日曆，唔會用管理員 Token。';
  }
  return '日曆訂閱尚未可用。';
}

function phoneCalendarFeedUrl(sub, feedId) {
  if (feedId === 'exams') return sub?.exams?.httpsUrl || '';
  return sub?.lessons?.httpsUrl || sub?.httpsUrl || '';
}

function renderPhoneCalendar() {
  const lessonsInput = $('[data-phone-calendar-url="lessons"]');
  const examsInput = $('[data-phone-calendar-url="exams"]');
  const status = $('[data-phone-calendar-status]');
  const list = $('[data-phone-preview-list]');
  const dateLabel = $('[data-phone-preview-date]');
  if (!lessonsInput || !examsInput || !status || !list) return;

  const sub = state.calendarSubscription;
  if (!sub) {
    status.className = 'phone-calendar-status is-warn';
    status.textContent = '登入後先顯示訂閱連結。';
    lessonsInput.value = '';
    examsInput.value = '';
    list.innerHTML = '';
    return;
  }

  lessonsInput.value = phoneCalendarFeedUrl(sub, 'lessons');
  examsInput.value = phoneCalendarFeedUrl(sub, 'exams');
  if (sub.configured && lessonsInput.value) {
    status.className = 'phone-calendar-status';
    status.textContent =
      '兩條私人日曆：PassPlus 導師堂（綠）同 PassPlus 考試（藍）。iPhone 多數要自己揀顏色。';
  } else {
    status.className = 'phone-calendar-status is-warn';
    status.textContent = phoneCalendarReasonMessage(sub.reason);
  }

  const events = sub.preview ?? [];
  dateLabel.textContent = '即將課堂及考試';
  list.innerHTML = events.length
    ? events
        .slice(0, 8)
        .map((item) => {
          const examFeed = item.feed === 'exams' || item.kind === 'exam';
          const extra = examFeed ? 'is-exam' : 'is-lesson';
          const calendarName = examFeed ? 'PassPlus 考試 · 藍' : 'PassPlus 導師堂 · 綠';
          const subline = [item.location, item.draft ? '草稿' : '', calendarName].filter(Boolean).join(' · ');
          return `<li class="phone-widget-item ${extra}">
            <span class="phone-widget-dot" aria-hidden="true"></span>
            <span>
              <span class="phone-widget-when">${text(item.when)}</span>
              <span class="phone-widget-title">${text(item.title)}</span>
              ${subline ? `<span class="phone-widget-sub">${text(subline)}</span>` : ''}
            </span>
          </li>`;
        })
        .join('')
    : '<li class="phone-widget-empty">未有即將課堂或考試。確認課堂或考試加入 OPS 之後，呢度同手機日曆會一齊更新。</li>';
}

async function loadPhoneCalendar() {
  state.calendarSubscription = await api('/api/calendar-subscription');
  renderPhoneCalendar();
}

function renderAgents() {
  const labels = {
    operations: '排堂及營運',
    sales: '招生及客服',
    student_success: '學員成功',
    finance: '財務行政',
    compliance: '品質及合規',
  };
  $('[data-agents]').innerHTML = Object.entries(state.data.agents)
    .map(
      ([id, agent]) => `<article class="card">
        <span class="status">${agent.status === 'active' ? '運作中' : '基礎已建立'}</span>
        <h3>${labels[id]}</h3>
        <p>可建立草稿：${agent.mayDraft.join('、') || '沒有'}</p>
        <p>可自動執行：${agent.mayExecute.length ? agent.mayExecute.join('、') : '沒有'}</p>
      </article>`
    )
    .join('');
}

async function load() {
  state.data = await api('/api/bootstrap');
  renderSession();
  renderStats();
  renderOpsAlerts();
  renderSelects();
  renderStudents();
  renderWorkflows();
  renderBrief();
  renderAccounting();
  renderAgents();
  renderCalendar();
  await loadPhoneCalendar();
}

function renderSession() {
  const panel = $('[data-token-panel]');
  const signedIn = $('[data-session]');
  const connected = Boolean(state.token && state.data);
  panel.hidden = connected;
  signedIn.hidden = !connected;
  if (connected) {
    $('[data-session-label]').textContent = '已記住登入 · 約 180 日內唔使再輸入 Token';
  }
}

function activateTab(name) {
  const tab = $(`[data-tab="${name}"]`);
  if (!tab) return;
  $$('[data-tab]').forEach((item) => item.classList.toggle('is-active', item === tab));
  $$('[data-panel]').forEach((panel) =>
    panel.classList.toggle('is-active', panel.dataset.panel === tab.dataset.tab)
  );
}

$$('[data-tab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    activateTab(tab.dataset.tab);
  });
});

$('[data-save-token]').addEventListener('click', async () => {
  state.token = $('[data-token]').value.trim();
  persistToken(state.token);
  try {
    await load();
    notice('已連接並記住登入。下次開啟唔使再輸入 Token。');
  } catch (error) {
    clearStoredToken();
    state.token = '';
    renderSession();
    notice(error.message, true);
  }
});

$('[data-logout]').addEventListener('click', () => {
  clearStoredToken();
  state.token = '';
  state.data = null;
  $('[data-token]').value = '';
  renderSession();
  $('[data-stats]').replaceChildren();
  $('[data-ops-alerts]').hidden = true;
  $('[data-ops-alert-list]').replaceChildren();
  $('[data-dated-alert-list]')?.replaceChildren();
  $('[data-brief-notices]')?.replaceChildren();
  closeStudentEditor();
  $('[data-students]').innerHTML = '';
  $('[data-lessons]').innerHTML = '';
  $('[data-workflows]').replaceChildren();
  $('[data-today-lessons]').innerHTML = '';
  $('[data-selected-lessons]').innerHTML = '';
  $('[data-calendar-standing-notices]').hidden = true;
  $('[data-calendar-standing-notices]').replaceChildren();
  $('[data-today-day-notices]').hidden = true;
  $('[data-today-day-notices]').replaceChildren();
  $('[data-selected-day-notices]').hidden = true;
  $('[data-selected-day-notices]').replaceChildren();
  state.calendarSubscription = null;
  renderPhoneCalendar();
  notice('已登出。下次要再輸入 Token。');
});

$('[data-student-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const input = Object.fromEntries(new FormData(form));
  try {
    await api('/api/students', { method: 'POST', body: JSON.stringify(input) });
    form.reset();
    notice('學員已儲存。');
    await load();
  } catch (error) {
    notice(error.message, true);
  }
});

$('[data-direct-lesson-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const input = Object.fromEntries(new FormData(form));
  if (!input.studentId) return notice('請先新增學員。', true);
  const scheduled = new Date(input.scheduledStart);
  if (!Number.isFinite(scheduled.getTime())) return notice('上課時間不正確。', true);
  input.scheduledStart = scheduled.toISOString();
  try {
    await api('/api/lessons/confirmed', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    form.reset();
    form.elements.scheduledStart.value = defaultDateTimeLocal(0, 12);
    notice('已直接新增確認課堂，並加入日曆。');
    await load();
    $('[data-tab="calendar"]').click();
  } catch (error) {
    notice(error.message, true);
  }
});

$('[data-schedule-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = Object.fromEntries(new FormData(event.currentTarget));
  if (!input.studentId) return notice('請先新增學員。', true);
  input.preferredStart = new Date(input.preferredStart).toISOString();
  try {
    await api('/api/agent/operations/draft-schedule', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    notice('已建立排堂草稿，等待真人批准。');
    await load();
    $('[data-tab="approvals"]').click();
  } catch (error) {
    notice(error.message, true);
  }
});

$('[data-accounting-month]').addEventListener('change', async (event) => {
  try {
    const month = event.currentTarget.value;
    state.data.accounting = await api(
      month ? `/api/reports/accounting?month=${encodeURIComponent(month)}` : '/api/reports/accounting'
    );
    renderAccounting();
  } catch (error) {
    notice(error.message, true);
  }
});

$('[data-payment-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const input = Object.fromEntries(new FormData(form));
  if (!input.studentId) return notice('請先新增學員。', true);
  input.amountHkd = Number(input.amountHkd);
  if (!Number.isFinite(input.amountHkd)) return notice('金額不正確。', true);
  try {
    await api('/api/payments', { method: 'POST', body: JSON.stringify(input) });
    form.reset();
    notice('付款紀錄已儲存。');
    await load();
    $('[data-tab="accounting"]').click();
  } catch (error) {
    notice(error.message, true);
  }
});

$('[data-dated-alert-create]')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const input = Object.fromEntries(new FormData(form));
  input.locationIds = ['so_kon_po'];
  if (input.kind === 'race_day' && !input.shortLabelZh) {
    input.shortLabelZh = input.session === 'day' ? '日賽學牌' : '夜賽學牌';
  }
  if (input.kind === 'stadium_closure' && !input.shortLabelZh) {
    input.shortLabelZh = '大球場封路';
  }
  try {
    await api('/api/dated-route-alerts', { method: 'POST', body: JSON.stringify(input) });
    form.reset();
    notice('已加入日期提醒，日曆會標示嗰日。');
    await load();
  } catch (error) {
    notice(error.message, true);
  }
});

$('[data-refresh]').addEventListener('click', () => load().catch((error) => notice(error.message, true)));
$('[data-calendar-prev]').addEventListener('click', () => {
  state.calendarMonth -= 1;
  if (state.calendarMonth < 0) {
    state.calendarMonth = 11;
    state.calendarYear -= 1;
  }
  state.selectedDate = keyForDay(state.calendarYear, state.calendarMonth, 1);
  renderCalendar();
});
$('[data-calendar-next]').addEventListener('click', () => {
  state.calendarMonth += 1;
  if (state.calendarMonth > 11) {
    state.calendarMonth = 0;
    state.calendarYear += 1;
  }
  state.selectedDate = keyForDay(state.calendarYear, state.calendarMonth, 1);
  renderCalendar();
});
$('[data-calendar-today]').addEventListener('click', () => {
  const parts = hongKongDateParts();
  state.calendarYear = Number(parts.year);
  state.calendarMonth = Number(parts.month) - 1;
  state.selectedDate = dateKey();
  renderCalendar();
});
$('[data-draft-reminders]').addEventListener('click', async () => {
  try {
    const result = await api('/api/agent/operations/draft-reminders', {
      method: 'POST',
      body: '{}',
    });
    notice(`已建立 ${result.created} 個提醒草稿；未有訊息發送。`);
    await load();
    $('[data-tab="approvals"]').click();
  } catch (error) {
    notice(error.message, true);
  }
});
$$('[data-copy-calendar-url]').forEach((button) => {
  button.addEventListener('click', async () => {
    const feedId = button.getAttribute('data-copy-calendar-url') || 'lessons';
    const input = $(`[data-phone-calendar-url="${feedId}"]`);
    const value = input?.value?.trim();
    if (!value) return notice('尚未有訂閱連結。請先設定 OPS_CALENDAR_TOKEN。', true);
    try {
      await navigator.clipboard.writeText(value);
      notice(feedId === 'exams' ? '已複製 PassPlus 考試日曆連結。' : '已複製 PassPlus 導師堂日曆連結。');
    } catch {
      input?.select();
      notice('請手動複製連結。', true);
    }
  });
});

$('[data-token]').value = state.token;
renderSession();
bindDatedAlertsCollapse();
bindStudentEditor();
bindLessonFormPackageHints();

const calendarNow = hongKongDateParts();
state.calendarYear = Number(calendarNow.year);
state.calendarMonth = Number(calendarNow.month) - 1;
state.selectedDate = dateKey();

function defaultDateTimeLocal(daysAhead = 0, hour = 12) {
  const date = new Date(Date.now() + daysAhead * 24 * 60 * 60_000);
  date.setHours(hour, 0, 0, 0);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:00`;
}

$('[name="scheduledStart"]').value = defaultDateTimeLocal(0, 12);
$('[name="preferredStart"]').value = defaultDateTimeLocal(1, 9);

load()
  .then(() => {
    const tab = location.hash.replace(/^#/, '');
    if (tab) activateTab(tab);
  })
  .catch((error) => {
    renderSession();
    notice(error.message, true);
  });
