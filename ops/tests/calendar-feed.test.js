import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'os';
import { JsonStore } from '../lib/store.js';
import { createConfirmedLesson } from '../lib/agents.js';
import {
  CALENDAR_COLOR_HEX,
  CALENDAR_NAME,
  EXAM_CALENDAR,
  LESSON_CALENDAR,
  buildCalendarFeed,
  buildCalendarSubscription,
  calendarExamTitle,
  calendarFeedIdForLessonType,
  calendarLessonTitle,
  itemsForCalendarFeed,
  listUpcomingCalendarItems,
  parseCalendarPath,
} from '../lib/calendarFeed.js';
import { createOpsServer } from '../server.js';

const NOW = new Date('2030-01-01T04:00:00.000Z');
const CALENDAR_TOKEN = 'calendar-secret-for-tests-not-admin';
const ADMIN_TOKEN = 'test-secret';

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'passplus-ops-cal-'));
  const store = await new JsonStore(path.join(directory, 'ops.json')).init();
  const now = new Date().toISOString();
  await store.transact('test', 'seed', (data) => {
    data.students.push({
      id: 'student-1',
      name: '陳同學',
      whatsapp: '85260000000',
      preferredLanguage: 'zh-Hant',
      licensingStage: 'part_c_booked',
      purchasedLessons: 4,
      usedLessons: 0,
      createdAt: now,
      updatedAt: now,
    });
    data.students.push({
      id: 'student-2',
      name: '李同學',
      whatsapp: '85260000002',
      preferredLanguage: 'zh-Hant',
      licensingStage: 'learner',
      purchasedLessons: 2,
      usedLessons: 0,
      createdAt: now,
      updatedAt: now,
    });
    const instructor = createConfirmedLesson(data, {
      studentId: 'student-1',
      lessonType: 'instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-02T01:00:00.000Z',
    });
    data.lessons.push(instructor.lesson);
    const practice = createConfirmedLesson(data, {
      studentId: 'student-2',
      lessonType: 'self_practice',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-02T06:00:00.000Z',
    });
    data.lessons.push(practice.lesson);
    const mock = createConfirmedLesson(data, {
      studentId: 'student-2',
      lessonType: 'mock_test',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-10T01:00:00.000Z',
    });
    data.lessons.push(mock.lesson);
    const consult = createConfirmedLesson(data, {
      studentId: 'student-1',
      lessonType: 'consultation',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-11T02:00:00.000Z',
    });
    data.lessons.push(consult.lesson);
    data.lessons.push({
      id: 'package-exam-day-1',
      studentId: 'student-2',
      lessonType: 'package_exam_rental',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-12T00:00:00.000Z',
      durationMinutes: 30,
      status: 'confirmed',
      createdAt: now,
      updatedAt: now,
    });
    const examDay = createConfirmedLesson(data, {
      studentId: 'student-1',
      lessonType: 'exam_rental',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-03T00:00:00.000Z',
      notes: '丙部',
    });
    data.lessons.push(examDay.lesson);
    const cancelled = createConfirmedLesson(data, {
      studentId: 'student-2',
      lessonType: 'mock_test',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-04T01:00:00.000Z',
    });
    cancelled.lesson.status = 'cancelled';
    data.lessons.push(cancelled.lesson);
    data.lessons.push({
      id: 'draft-lesson-1',
      studentId: 'student-2',
      lessonType: 'instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-06T02:00:00.000Z',
      durationMinutes: 110,
      status: 'pending_approval',
      createdAt: now,
      updatedAt: now,
    });
    data.exams.push({
      id: 'exam-1',
      studentId: 'student-1',
      part: '丙部',
      scheduledDate: '2030-01-05',
      status: 'booked',
      createdAt: now,
      updatedAt: now,
    });
    data.exams.push({
      id: 'exam-cancelled',
      studentId: 'student-2',
      part: '乙部',
      scheduledDate: '2030-01-07',
      status: 'cancelled',
      createdAt: now,
      updatedAt: now,
    });
    return { entityType: 'student', entityId: 'student-1' };
  });
  return { directory, store };
}

async function listen(store, extra = {}) {
  const server = await createOpsServer({
    store,
    adminToken: ADMIN_TOKEN,
    calendarToken: CALENDAR_TOKEN,
    publicOrigin: 'https://ops.example.test',
    ...extra,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    server,
    base: `http://127.0.0.1:${address.port}`,
    headers: {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    },
  };
}

function summaries(ics) {
  return [...ics.matchAll(/^SUMMARY:(.*)$/gm)].map((match) => match[1].replaceAll('\\,', ','));
}

test('upcoming feed includes calendar lessons and exams, marks drafts, skips cancelled', async (t) => {
  const { directory, store } = await fixture();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const items = listUpcomingCalendarItems(store.snapshot(), NOW);
  const titles = items.map((item) => item.title);
  assert.ok(titles.includes('PassPlus 導師堂 · 陳同學'));
  assert.ok(titles.includes('PassPlus 考試技巧練習 · 李同學'));
  assert.ok(titles.includes('PassPlus 考試當日車輛安排 · 陳同學'));
  assert.ok(titles.includes('PassPlus 考試當日車輛安排 · 李同學（套餐）'));
  assert.ok(titles.includes('PassPlus 導師堂 · 【草稿】李同學'));
  assert.ok(titles.includes('PassPlus 考試 · 陳同學（丙部）'));
  assert.ok(titles.includes('PassPlus 模擬考試堂 · 李同學'));
  assert.ok(titles.includes('PassPlus 考牌諮詢 · 陳同學'));
  assert.equal(titles.filter((title) => title.includes('模擬考試堂')).length, 1);
  assert.equal(titles.some((title) => title.includes('乙部')), false);
  assert.ok(titles.every((title) => title.startsWith('PassPlus ')));
  assert.equal(titles.some((title) => title.startsWith('【草稿】')), false);
  assert.doesNotMatch(titles.join('\n'), /租車|自行|自練/);
});

test('phone calendar titles put PassPlus and the kind first', () => {
  assert.equal(calendarLessonTitle({ lessonType: 'instructor', studentName: '陳同學' }), 'PassPlus 導師堂 · 陳同學');
  assert.equal(calendarExamTitle({ studentName: '陳同學', part: '丙部' }), 'PassPlus 考試 · 陳同學（丙部）');
  assert.equal(calendarExamTitle({ studentName: '陳同學' }), 'PassPlus 考試 · 陳同學');
  assert.equal(
    calendarLessonTitle({ lessonType: 'self_practice', studentName: '李同學' }),
    'PassPlus 考試技巧練習 · 李同學'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'exam_rental', studentName: '王同學' }),
    'PassPlus 考試當日車輛安排 · 王同學'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'mock_test', studentName: '陳同學' }),
    'PassPlus 模擬考試堂 · 陳同學'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'consultation', studentName: '陳同學' }),
    'PassPlus 考牌諮詢 · 陳同學'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'instructor', studentName: '李同學', draft: true }),
    'PassPlus 導師堂 · 【草稿】李同學'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'package_instructor', studentName: '陳同學' }),
    'PassPlus 導師堂 · 陳同學（套餐）'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'instructor_500', studentName: '陳同學' }),
    'PassPlus 導師堂 · 陳同學（$500 內部）'
  );
  assert.equal(
    calendarLessonTitle({ lessonType: 'grand_opening_special', studentName: '陳同學' }),
    'PassPlus 導師堂 · 陳同學（新張特別）'
  );
  assert.doesNotMatch(calendarLessonTitle({ lessonType: 'package_instructor', studentName: '陳同學' }), /^PassPlus .*\$0/);
  assert.ok(!calendarLessonTitle({ lessonType: 'instructor', studentName: '李同學', draft: true }).startsWith('【草稿】'));
});

test('ICS splits into a green lessons calendar and a blue exam calendar', async (t) => {
  const { directory, store } = await fixture();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  const lessonsIcs = buildCalendarFeed(data, NOW, 'lessons');
  const examsIcs = buildCalendarFeed(data, NOW, 'exams');
  const defaultIcs = buildCalendarFeed(data, NOW);

  assert.equal(CALENDAR_NAME, 'PassPlus 導師堂');
  assert.equal(LESSON_CALENDAR.colorCss, 'green');
  assert.equal(EXAM_CALENDAR.colorCss, 'blue');
  assert.equal(calendarFeedIdForLessonType('instructor'), 'lessons');
  assert.equal(calendarFeedIdForLessonType('self_practice'), 'lessons');
  assert.equal(calendarFeedIdForLessonType('mock_test'), 'lessons');
  assert.equal(calendarFeedIdForLessonType('consultation'), 'lessons');
  assert.equal(calendarFeedIdForLessonType('package_instructor'), 'lessons');
  assert.equal(calendarFeedIdForLessonType('exam_rental'), 'exams');
  assert.equal(calendarFeedIdForLessonType('package_exam_rental'), 'exams');

  assert.equal(defaultIcs, lessonsIcs);
  assert.match(lessonsIcs, /^BEGIN:VCALENDAR\r\n/);
  assert.match(lessonsIcs, /\r\nEND:VCALENDAR\r\n$/);
  assert.match(lessonsIcs, new RegExp(`X-WR-CALNAME:${LESSON_CALENDAR.name}`));
  assert.match(lessonsIcs, new RegExp(`^NAME:${LESSON_CALENDAR.name}$`, 'm'));
  assert.match(lessonsIcs, new RegExp(`X-APPLE-CALENDAR-COLOR:${CALENDAR_COLOR_HEX}`));
  assert.match(lessonsIcs, /^COLOR:green$/m);
  assert.match(lessonsIcs, /TZID:Asia\/Hong_Kong/);
  assert.match(lessonsIcs, /DTSTART;TZID=Asia\/Hong_Kong:20300102T090000/);
  assert.match(lessonsIcs, /DTEND;TZID=Asia\/Hong_Kong:20300102T105000/);
  assert.match(lessonsIcs, /DTSTART;TZID=Asia\/Hong_Kong:20300102T140000/);
  assert.match(lessonsIcs, /STATUS:TENTATIVE/);
  assert.match(lessonsIcs, /SUMMARY:PassPlus 導師堂 · 【草稿】李同學/);
  assert.match(lessonsIcs, /SUMMARY:PassPlus 導師堂 · 陳同學/);
  assert.match(lessonsIcs, /SUMMARY:PassPlus 考試技巧練習 · 李同學/);
  assert.match(lessonsIcs, /SUMMARY:PassPlus 模擬考試堂 · 李同學/);
  assert.match(lessonsIcs, /SUMMARY:PassPlus 考牌諮詢 · 陳同學/);
  assert.doesNotMatch(lessonsIcs, /考試當日車輛安排/);
  assert.doesNotMatch(lessonsIcs, /SUMMARY:PassPlus 考試 ·/);
  assert.doesNotMatch(lessonsIcs, /DTSTART;TZID=Asia\/Hong_Kong:20300103T080000/);
  assert.doesNotMatch(lessonsIcs, /DTSTART;VALUE=DATE:20300105/);
  assert.ok(summaries(lessonsIcs).every((title) => title.startsWith('PassPlus ')));
  assert.equal(summaries(lessonsIcs).some((title) => title.startsWith('【草稿】')), false);
  assert.doesNotMatch(lessonsIcs, /租車|自行|自練/);

  assert.match(examsIcs, new RegExp(`X-WR-CALNAME:${EXAM_CALENDAR.name}`));
  assert.match(examsIcs, new RegExp(`^NAME:${EXAM_CALENDAR.name}$`, 'm'));
  assert.match(examsIcs, new RegExp(`X-APPLE-CALENDAR-COLOR:${EXAM_CALENDAR.colorHex}`));
  assert.match(examsIcs, /^COLOR:blue$/m);
  assert.match(examsIcs, /SUMMARY:PassPlus 考試 · 陳同學（丙部）/);
  assert.match(examsIcs, /SUMMARY:PassPlus 考試當日車輛安排 · 陳同學/);
  assert.match(examsIcs, /SUMMARY:PassPlus 考試當日車輛安排 · 李同學（套餐）/);
  assert.match(examsIcs, /DTSTART;TZID=Asia\/Hong_Kong:20300103T080000/);
  assert.match(examsIcs, /DTSTART;VALUE=DATE:20300105/);
  assert.doesNotMatch(examsIcs, /SUMMARY:PassPlus 導師堂/);
  assert.doesNotMatch(examsIcs, /考試技巧練習/);
  assert.doesNotMatch(examsIcs, /模擬考試堂/);
  assert.doesNotMatch(examsIcs, /考牌諮詢/);

  const lessonUids = itemsForCalendarFeed(data, 'lessons', NOW).map((item) => item.uid);
  const examUids = itemsForCalendarFeed(data, 'exams', NOW).map((item) => item.uid);
  assert.equal(lessonUids.some((uid) => examUids.includes(uid)), false);
  assert.equal(listUpcomingCalendarItems(data, NOW).length, lessonUids.length + examUids.length);
});

test('subscription URL uses the calendar secret, never the admin token', () => {
  const reused = buildCalendarSubscription({
    calendarToken: ADMIN_TOKEN,
    adminToken: ADMIN_TOKEN,
    origin: 'https://ops.example.test',
  });
  assert.equal(reused.configured, false);
  assert.equal(reused.httpsUrl, '');

  const ready = buildCalendarSubscription({
    calendarToken: CALENDAR_TOKEN,
    adminToken: ADMIN_TOKEN,
    origin: 'https://ops.example.test',
  });
  assert.equal(ready.configured, true);
  assert.equal(ready.calendarName, 'PassPlus 導師堂');
  assert.equal(ready.httpsUrl, `https://ops.example.test/calendar/${CALENDAR_TOKEN}.ics`);
  assert.equal(ready.webcalUrl, `webcal://ops.example.test/calendar/${CALENDAR_TOKEN}.ics`);
  assert.equal(ready.lessons.httpsUrl, ready.httpsUrl);
  assert.equal(ready.lessons.existingSubscription, true);
  assert.equal(ready.lessons.calendarName, 'PassPlus 導師堂');
  assert.equal(ready.exams.calendarName, 'PassPlus 考試');
  assert.equal(ready.exams.httpsUrl, `https://ops.example.test/calendar/${CALENDAR_TOKEN}/exams.ics`);
  assert.equal(ready.exams.existingSubscription, false);
  assert.equal(ready.httpsUrl.includes(ADMIN_TOKEN), false);
  assert.equal(ready.exams.httpsUrl.includes(ADMIN_TOKEN), false);
  assert.equal(parseCalendarPath(`/calendar/${CALENDAR_TOKEN}.ics`).feedId, 'lessons');
  assert.equal(parseCalendarPath(`/calendar/${CALENDAR_TOKEN}/exams.ics`).feedId, 'exams');
});

test('ICS HTTP feed rejects a missing or wrong secret and does not accept the admin token', async (t) => {
  const { directory, store } = await fixture();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const missing = await fetch(`${base}/calendar/.ics`);
  assert.equal(missing.status, 401);

  const wrong = await fetch(`${base}/calendar/wrong-secret.ics`);
  assert.equal(wrong.status, 401);

  const asAdmin = await fetch(`${base}/calendar/${ADMIN_TOKEN}.ics`);
  assert.equal(asAdmin.status, 401);

  const noAuthNeeded = await fetch(`${base}/calendar/${CALENDAR_TOKEN}.ics`);
  assert.equal(noAuthNeeded.status, 200);
  assert.match(noAuthNeeded.headers.get('content-type'), /text\/calendar/);
  const ics = await noAuthNeeded.text();
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /X-WR-CALNAME:PassPlus 導師堂/);
  assert.match(ics, /PassPlus 導師堂 · 陳同學/);
  assert.doesNotMatch(ics, /考試當日車輛安排/);
  assert.doesNotMatch(ics, /SUMMARY:PassPlus 考試 ·/);
  assert.doesNotMatch(ics, new RegExp(ADMIN_TOKEN));

  const examsWrong = await fetch(`${base}/calendar/wrong-secret/exams.ics`);
  assert.equal(examsWrong.status, 401);
  const examsAsAdmin = await fetch(`${base}/calendar/${ADMIN_TOKEN}/exams.ics`);
  assert.equal(examsAsAdmin.status, 401);
  const examsFeed = await fetch(`${base}/calendar/${CALENDAR_TOKEN}/exams.ics`);
  assert.equal(examsFeed.status, 200);
  const examsIcs = await examsFeed.text();
  assert.match(examsIcs, /X-WR-CALNAME:PassPlus 考試/);
  assert.match(examsIcs, /PassPlus 考試 · 陳同學（丙部）/);
  assert.match(examsIcs, /考試當日車輛安排/);
  assert.doesNotMatch(examsIcs, /SUMMARY:PassPlus 導師堂/);
  assert.doesNotMatch(examsIcs, new RegExp(ADMIN_TOKEN));

  const gated = await fetch(`${base}/api/calendar-subscription`);
  assert.equal(gated.status, 401);
  const info = await fetch(`${base}/api/calendar-subscription`, { headers });
  assert.equal(info.status, 200);
  const payload = await info.json();
  assert.equal(payload.calendarName, 'PassPlus 導師堂');
  assert.equal(payload.httpsUrl, payload.lessons.httpsUrl);
  assert.equal(payload.httpsUrl.includes(CALENDAR_TOKEN), true);
  assert.equal(payload.exams.httpsUrl.endsWith(`/calendar/${CALENDAR_TOKEN}/exams.ics`), true);
  assert.equal(payload.httpsUrl.includes(ADMIN_TOKEN), false);
});

test('feed updates when a lesson is added, moved, or cancelled', async (t) => {
  const { directory, store } = await fixture();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const created = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'grand_opening_special',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-08T04:00:00.000Z',
    }),
  });
  assert.equal(created.status, 201);
  const lesson = (await created.json()).lesson;
  let ics = await (await fetch(`${base}/calendar/${CALENDAR_TOKEN}.ics`)).text();
  assert.match(ics, /PassPlus 導師堂 · 陳同學（新張特別）/);
  assert.match(ics, /DTSTART;TZID=Asia\/Hong_Kong:20300108T120000/);
  assert.match(ics, new RegExp(`UID:lesson-${lesson.id}@passplusmotorcyclehk.com`));

  const moved = await fetch(`${base}/api/lessons/${lesson.id}/reschedule`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ scheduledStart: '2030-01-08T06:30:00.000Z' }),
  });
  assert.equal(moved.status, 200);
  ics = await (await fetch(`${base}/calendar/${CALENDAR_TOKEN}.ics`)).text();
  assert.match(ics, /DTSTART;TZID=Asia\/Hong_Kong:20300108T143000/);
  assert.doesNotMatch(ics, /DTSTART;TZID=Asia\/Hong_Kong:20300108T120000/);
  assert.match(ics, new RegExp(`UID:lesson-${lesson.id}@passplusmotorcyclehk.com`));

  const cancelled = await fetch(`${base}/api/lessons/${lesson.id}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ status: 'cancelled', reason: '改期後取消' }),
  });
  assert.equal(cancelled.status, 200);
  ics = await (await fetch(`${base}/calendar/${CALENDAR_TOKEN}.ics`)).text();
  assert.doesNotMatch(ics, /新張特別/);
  assert.doesNotMatch(ics, new RegExp(`UID:lesson-${lesson.id}@passplusmotorcyclehk.com`));
});

test('adding an exam appears on the exam calendar only', async (t) => {
  const { directory, store } = await fixture();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const created = await fetch(`${base}/api/exams`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-2',
      part: '丙部',
      scheduledDate: '2030-01-09T01:30:00.000Z',
      status: 'planned',
    }),
  });
  assert.equal(created.status, 201);
  const lessonsIcs = await (await fetch(`${base}/calendar/${CALENDAR_TOKEN}.ics`)).text();
  const examsIcs = await (await fetch(`${base}/calendar/${CALENDAR_TOKEN}/exams.ics`)).text();
  assert.doesNotMatch(lessonsIcs, /PassPlus 考試 · 李同學（丙部）/);
  assert.match(examsIcs, /PassPlus 考試 · 李同學（丙部）/);
  assert.match(examsIcs, /DTSTART;TZID=Asia\/Hong_Kong:20300109T093000/);
});
