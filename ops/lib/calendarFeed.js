import {
  durationMinutesFor,
  hongKongDateKey,
  isExamDayArrangementType,
  lessonTypes,
} from './domain.js';

export const LESSON_CALENDAR = Object.freeze({
  id: 'lessons',
  name: 'PassPlus 導師堂',
  colorHex: '#166534',
  colorCss: 'green',
  colorLabelZh: '綠色',
  filename: 'passplus-lessons.ics',
  pathSuffix: '',
});

export const EXAM_CALENDAR = Object.freeze({
  id: 'exams',
  name: 'PassPlus 考試',
  colorHex: '#0A84FF',
  colorCss: 'blue',
  colorLabelZh: '藍色',
  filename: 'passplus-exams.ics',
  pathSuffix: '/exams',
});

export const CALENDAR_FEEDS = Object.freeze({
  lessons: LESSON_CALENDAR,
  exams: EXAM_CALENDAR,
});

/** Existing subscription URL serves this calendar (green lessons). */
export const CALENDAR_NAME = LESSON_CALENDAR.name;
export const CALENDAR_COLOR_HEX = LESSON_CALENDAR.colorHex;
export const CALENDAR_COLOR_CSS = LESSON_CALENDAR.colorCss;
export const CALENDAR_COLOR_LABEL_ZH = LESSON_CALENDAR.colorLabelZh;
export const CALENDAR_PROD_ID = '-//PassPlus Motorcycle HK//OPS Calendar//ZH-HANT';
export const MARKER_DURATION_MINUTES = 30;

const DRAFT_LESSON_STATUSES = new Set(['requested', 'draft', 'pending_approval']);
const EXCLUDED_LESSON_STATUSES = new Set(['cancelled', 'no_show', 'completed']);
const EXCLUDED_EXAM_STATUSES = new Set(['cancelled', 'passed', 'failed']);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isDraftLessonStatus(status) {
  return DRAFT_LESSON_STATUSES.has(status);
}

function studentName(data, studentId) {
  return data.students.find((student) => student.id === studentId)?.name?.trim() || '未命名學員';
}

function locationLabel(data, locationId) {
  return data.locations.find((location) => location.id === locationId)?.labelZh || '';
}

const INSTRUCTOR_KIND_TYPES = new Set([
  'instructor',
  'grand_opening_special',
  'package_instructor',
  'instructor_500',
  'instructor_800',
]);
const PRACTICE_KIND_TYPES = new Set(['self_practice', 'package_self_practice', 'self_practice_250']);
const EXAM_DAY_KIND_TYPES = new Set(['exam_rental', 'package_exam_rental']);

const LESSON_KIND_LABEL = Object.freeze({
  instructor: '導師堂',
  grand_opening_special: '導師堂',
  package_instructor: '導師堂',
  instructor_500: '導師堂',
  instructor_800: '導師堂',
  self_practice: '考試技巧練習',
  package_self_practice: '考試技巧練習',
  self_practice_250: '考試技巧練習',
  exam_rental: '考試當日車輛安排',
  package_exam_rental: '考試當日車輛安排',
  mock_test: '模擬考試堂',
  consultation: '考牌諮詢',
});

const LESSON_TITLE_TRAILER = Object.freeze({
  grand_opening_special: '新張特別',
  package_instructor: '套餐',
  package_self_practice: '套餐',
  package_exam_rental: '套餐',
  instructor_500: '$500 內部',
  instructor_800: '$800 內部',
  self_practice_250: '$250 內部',
});

function lessonKindLabel(lessonType) {
  if (LESSON_KIND_LABEL[lessonType]) return LESSON_KIND_LABEL[lessonType];
  if (INSTRUCTOR_KIND_TYPES.has(lessonType)) return '導師堂';
  if (PRACTICE_KIND_TYPES.has(lessonType)) return '考試技巧練習';
  if (EXAM_DAY_KIND_TYPES.has(lessonType)) return '考試當日車輛安排';
  const raw = lessonTypes[lessonType]?.labelZh ?? String(lessonType ?? '課堂');
  return raw.replace(/\s*\$[\d,]+.*$/, '').replace(/\s*（套餐）$/, '').trim() || '課堂';
}

function withDetail(name, detail) {
  return detail ? `${name}（${detail}）` : name;
}

export function calendarLessonTitle({ lessonType, studentName, draft = false }) {
  const kind = lessonKindLabel(lessonType);
  const who = `${draft ? '【草稿】' : ''}${studentName || '未命名學員'}`;
  return `PassPlus ${kind} · ${withDetail(who, LESSON_TITLE_TRAILER[lessonType] ?? '')}`;
}

export function calendarExamTitle({ studentName, part = '' }) {
  const who = studentName || '未命名學員';
  const examPart = String(part ?? '').trim();
  return `PassPlus 考試 · ${withDetail(who, examPart)}`;
}

export function calendarFeedIdForLessonType(lessonType) {
  return isExamDayArrangementType(lessonType) ? EXAM_CALENDAR.id : LESSON_CALENDAR.id;
}

export function parseCalendarPath(pathname) {
  const path = String(pathname ?? '');
  const exams = path.match(/^\/calendar\/([^/]+)\/exams(?:\.ics)?$/i);
  if (exams) {
    return { token: decodeURIComponent(exams[1]), feedId: EXAM_CALENDAR.id };
  }
  const lessons = path.match(/^\/calendar\/([^/]+)$/);
  if (!lessons) return null;
  let token = decodeURIComponent(lessons[1]);
  if (token.toLowerCase().endsWith('.ics')) token = token.slice(0, -4);
  return { token, feedId: LESSON_CALENDAR.id };
}

function lessonDurationMinutes(lesson) {
  try {
    const typed = durationMinutesFor(lesson.lessonType);
    if (typed === 0) return MARKER_DURATION_MINUTES;
    return typed;
  } catch {
    const stored = Number(lesson.durationMinutes);
    if (Number.isFinite(stored) && stored > 0) return stored;
    return MARKER_DURATION_MINUTES;
  }
}

function parseInstant(value) {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? new Date(time) : null;
}

export function startOfHongKongDay(value = new Date()) {
  return new Date(`${hongKongDateKey(value)}T00:00:00+08:00`);
}

function hongKongParts(value) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Hong_Kong',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(value))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value])
  );
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function icsDateTime(value) {
  const parts = hongKongParts(value);
  return `${parts.year}${parts.month}${parts.day}T${parts.hour}${parts.minute}${parts.second}`;
}

function icsDate(dateKey) {
  return dateKey.replaceAll('-', '');
}

function icsUtcStamp(value = new Date()) {
  const date = new Date(value);
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`;
}

function escapeText(value) {
  return String(value ?? '')
    .replaceAll('\\', '\\\\')
    .replaceAll('\r\n', '\n')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '')
    .replaceAll(',', '\\,')
    .replaceAll(';', '\\;');
}

function foldIcsLine(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const chunks = [];
  let offset = 0;
  let limit = 75;
  while (offset < bytes.length) {
    let end = Math.min(offset + limit, bytes.length);
    if (end < bytes.length) {
      while (end > offset && (bytes[end] & 0xc0) === 0x80) end -= 1;
    }
    chunks.push(bytes.subarray(offset, end).toString('utf8'));
    offset = end;
    limit = 74;
  }
  return chunks.map((chunk, index) => (index === 0 ? chunk : ` ${chunk}`)).join('\r\n');
}

function icsLines(lines) {
  return `${lines.filter((line) => line != null).map(foldIcsLine).join('\r\n')}\r\n`;
}

function sequenceFrom(record) {
  const stamp = parseInstant(record.updatedAt || record.createdAt);
  if (!stamp) return 0;
  return Math.max(0, Math.floor(stamp.getTime() / 1000) - 1_700_000_000);
}

function formatPreviewTime(value) {
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function formatPreviewDate(value) {
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date(value));
}

function formatPreviewDateKey(dateKey) {
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'UTC',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date(`${dateKey}T12:00:00Z`));
}

function lessonNotes(lesson) {
  return String(lesson?.customerNotes ?? lesson?.notes ?? '').trim();
}

function examSchedule(exam) {
  const raw = String(exam.scheduledDate ?? '').trim();
  if (DATE_ONLY.test(raw)) {
    return { allDay: true, dateKey: raw, start: new Date(`${raw}T00:00:00+08:00`) };
  }
  const start = parseInstant(raw);
  if (!start) return null;
  return { allDay: false, start };
}

export function listUpcomingCalendarItems(data, now = new Date()) {
  const dayStart = startOfHongKongDay(now);
  const todayKey = hongKongDateKey(now);
  const items = [];

  for (const lesson of data.lessons ?? []) {
    if (EXCLUDED_LESSON_STATUSES.has(lesson.status)) continue;
    const start = parseInstant(lesson.scheduledStart);
    if (!start) continue;
    const end = new Date(start.getTime() + lessonDurationMinutes(lesson) * 60_000);
    if (end.getTime() < dayStart.getTime()) continue;
    const draft = isDraftLessonStatus(lesson.status);
    const title = calendarLessonTitle({
      lessonType: lesson.lessonType,
      studentName: studentName(data, lesson.studentId),
      draft,
    });
    const location = locationLabel(data, lesson.locationId);
    items.push({
      kind: 'lesson',
      feed: calendarFeedIdForLessonType(lesson.lessonType),
      lessonType: lesson.lessonType,
      id: lesson.id,
      uid: `lesson-${lesson.id}@passplusmotorcyclehk.com`,
      title,
      location,
      start,
      end,
      allDay: false,
      draft,
      status: lesson.status,
      notes: lessonNotes(lesson),
      updatedAt: lesson.updatedAt || lesson.createdAt || now.toISOString(),
      createdAt: lesson.createdAt || now.toISOString(),
      previewWhen: `${formatPreviewDate(start)} ${formatPreviewTime(start)}–${formatPreviewTime(end)}`,
    });
  }

  for (const exam of data.exams ?? []) {
    if (EXCLUDED_EXAM_STATUSES.has(exam.status)) continue;
    const schedule = examSchedule(exam);
    if (!schedule) continue;
    if (schedule.allDay) {
      if (schedule.dateKey < todayKey) continue;
    } else if (schedule.start.getTime() < dayStart.getTime()) {
      continue;
    }
    const title = calendarExamTitle({
      studentName: studentName(data, exam.studentId),
      part: exam.part,
    });
    const end = schedule.allDay
      ? new Date(schedule.start.getTime() + 24 * 60 * 60_000)
      : new Date(schedule.start.getTime() + MARKER_DURATION_MINUTES * 60_000);
    items.push({
      kind: 'exam',
      feed: EXAM_CALENDAR.id,
      id: exam.id,
      uid: `exam-${exam.id}@passplusmotorcyclehk.com`,
      title,
      location: '',
      start: schedule.start,
      end,
      allDay: schedule.allDay,
      dateKey: schedule.dateKey,
      draft: false,
      status: exam.status,
      notes: String(exam.notes ?? '').trim(),
      updatedAt: exam.updatedAt || exam.createdAt || now.toISOString(),
      createdAt: exam.createdAt || now.toISOString(),
      previewWhen: schedule.allDay
        ? `${formatPreviewDateKey(schedule.dateKey)} 全日`
        : `${formatPreviewDate(schedule.start)} ${formatPreviewTime(schedule.start)}`,
    });
  }

  return items.sort((a, b) => a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title, 'zh-Hant'));
}

function vevent(item) {
  const lines = [
    'BEGIN:VEVENT',
    `UID:${item.uid}`,
    `DTSTAMP:${icsUtcStamp(item.updatedAt)}`,
    `CREATED:${icsUtcStamp(item.createdAt)}`,
    `LAST-MODIFIED:${icsUtcStamp(item.updatedAt)}`,
    `SEQUENCE:${sequenceFrom(item)}`,
    `SUMMARY:${escapeText(item.title)}`,
    item.allDay ? `DTSTART;VALUE=DATE:${icsDate(hongKongDateKey(item.start))}` : `DTSTART;TZID=Asia/Hong_Kong:${icsDateTime(item.start)}`,
    item.allDay ? `DTEND;VALUE=DATE:${icsDate(hongKongDateKey(item.end))}` : `DTEND;TZID=Asia/Hong_Kong:${icsDateTime(item.end)}`,
    `STATUS:${item.draft ? 'TENTATIVE' : 'CONFIRMED'}`,
    'TRANSP:OPAQUE',
    `CATEGORIES:${item.kind === 'exam' ? '考試' : item.draft ? '草稿' : '課堂'}`,
  ];
  if (item.location) lines.push(`LOCATION:${escapeText(item.location)}`);
  const description = [
    item.kind === 'exam' ? '考試' : item.draft ? '待批准草稿（尚未確認上日曆）' : '課堂',
    item.location,
    item.notes,
  ]
    .filter(Boolean)
    .join('\n');
  if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
  lines.push('END:VEVENT');
  return lines;
}

export function itemsForCalendarFeed(data, feedId = LESSON_CALENDAR.id, now = new Date()) {
  return listUpcomingCalendarItems(data, now).filter((item) => item.feed === feedId);
}

export function buildCalendarFeed(data, now = new Date(), feedId = LESSON_CALENDAR.id) {
  const calendar = CALENDAR_FEEDS[feedId] ?? LESSON_CALENDAR;
  const items = itemsForCalendarFeed(data, calendar.id, now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${CALENDAR_PROD_ID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `NAME:${calendar.name}`,
    `X-WR-CALNAME:${calendar.name}`,
    `X-WR-CALDESC:${calendar.id === 'exams' ? 'PassPlus 考試同考試當日車輛安排（藍色）' : 'PassPlus 導師堂及其他課堂（綠色）'}`,
    'X-WR-TIMEZONE:Asia/Hong_Kong',
    `COLOR:${calendar.colorCss}`,
    `X-APPLE-CALENDAR-COLOR:${calendar.colorHex}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Hong_Kong',
    'X-LIC-LOCATION:Asia/Hong_Kong',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:HKT',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];
  for (const item of items) lines.push(...vevent(item));
  lines.push('END:VCALENDAR');
  return icsLines(lines);
}

export function calendarFeedConfigured(calendarToken, adminToken = '') {
  if (!calendarToken) return { ok: false, reason: 'missing' };
  if (adminToken && calendarToken === adminToken) return { ok: false, reason: 'reused_admin_token' };
  return { ok: true, reason: null };
}

function feedUrls(base, calendarToken, calendar) {
  if (!base || !calendarToken) return { httpsUrl: '', webcalUrl: '' };
  const httpsUrl = `${base}/calendar/${encodeURIComponent(calendarToken)}${calendar.pathSuffix}.ics`;
  return { httpsUrl, webcalUrl: httpsUrl.replace(/^https?:/i, 'webcal:') };
}

function subscriptionFeed(calendar, urls) {
  return {
    id: calendar.id,
    calendarName: calendar.name,
    suggestedColor: {
      hex: calendar.colorHex,
      css: calendar.colorCss,
      labelZh: calendar.colorLabelZh,
    },
    httpsUrl: urls.httpsUrl,
    webcalUrl: urls.webcalUrl,
    existingSubscription: calendar.id === LESSON_CALENDAR.id,
  };
}

export function buildCalendarSubscription({ calendarToken, adminToken, origin }) {
  const configured = calendarFeedConfigured(calendarToken, adminToken);
  const base = String(origin ?? '').replace(/\/$/, '');
  const token = configured.ok ? calendarToken : '';
  const lessons = subscriptionFeed(LESSON_CALENDAR, feedUrls(base, token, LESSON_CALENDAR));
  const exams = subscriptionFeed(EXAM_CALENDAR, feedUrls(base, token, EXAM_CALENDAR));
  return {
    configured: configured.ok,
    reason: configured.reason,
    calendarName: lessons.calendarName,
    suggestedColor: lessons.suggestedColor,
    httpsUrl: lessons.httpsUrl,
    webcalUrl: lessons.webcalUrl,
    lessons,
    exams,
    groupingNoteZh:
      '綠色「PassPlus 導師堂」：導師堂、考試技巧練習、模擬考試堂、考牌諮詢、套餐／內部課堂、未批准課堂草稿。藍色「PassPlus 考試」：考試紀錄，同考試當日車輛安排。iPhone 一條訂閱得一個顏色，所以要兩條日曆。',
    iphoneHonoursFeedColor:
      'iPhone 通常忽略 feed 顏色，要自己揀：導師堂日曆揀綠色，考試日曆揀藍色。單堂顏色唔得。',
  };
}

export function requestOrigin(req, configuredOrigin = '') {
  const configured = String(configuredOrigin ?? '').trim().replace(/\/$/, '');
  if (configured) return configured;
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim();
  const proto = forwardedProto || 'http';
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
    .split(',')[0]
    .trim();
  if (!host) return '';
  return `${proto}://${host}`;
}
