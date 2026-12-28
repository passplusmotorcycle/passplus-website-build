import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { JsonStore } from '../lib/store.js';
import {
  approveWorkflow,
  createConfirmedLesson,
  deleteLesson,
  draftSchedulingProposal,
  rejectWorkflow,
  rescheduleConfirmedLesson,
} from '../lib/agents.js';
import { buildAccountingReport, lessonAmountHkd } from '../lib/accounting.js';
import { createOpsServer } from '../server.js';
import {
  lessonTypes,
  remainingLessonsByType,
} from '../lib/domain.js';

async function baseStore() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'passplus-ops-package-'));
  const store = await new JsonStore(path.join(directory, 'ops.json')).init();
  const now = new Date().toISOString();
  await store.transact('test', 'student.create', (data) => {
    data.students.push({
      id: 'student-1',
      name: '陳同學',
      whatsapp: '85260000000',
      preferredLanguage: 'zh-Hant',
      licensingStage: 'part_c_booked',
      purchasedLessons: 7,
      usedLessons: 0,
      boughtPackage: true,
      purchasedInstructorLessons: 4,
      usedInstructorLessons: 0,
      purchasedPracticeLessons: 3,
      usedPracticeLessons: 0,
      createdAt: now,
      updatedAt: now,
    });
    data.students.push({
      id: 'student-payg',
      name: '散買同學',
      whatsapp: '85260000001',
      preferredLanguage: 'zh-Hant',
      licensingStage: 'learner',
      purchasedLessons: 0,
      usedLessons: 0,
      createdAt: now,
      updatedAt: now,
    });
    return { entityType: 'student', entityId: 'student-1' };
  });
  return { directory, store };
}

async function listen(store) {
  const server = await createOpsServer({ store, adminToken: 'test-secret' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const headers = {
    Authorization: 'Bearer test-secret',
    'Content-Type': 'application/json',
  };
  return { server, base, headers };
}

function remaining(store, studentId = 'student-1') {
  return remainingLessonsByType(store.find('students', studentId));
}

test('package $0 types are labelled for Tony and are not new revenue', () => {
  assert.equal(lessonTypes.package_instructor.labelZh, '導師堂 $0（套餐）');
  assert.equal(lessonTypes.package_self_practice.labelZh, '考試技巧練習 $0（套餐）');
  assert.equal(lessonTypes.package_exam_rental.labelZh, '考試當日車輛安排 $0（套餐）');
  assert.equal(lessonTypes.package_instructor.priceHkd, 0);
  assert.equal(lessonTypes.package_self_practice.priceHkd, 0);
  assert.equal(lessonTypes.package_exam_rental.priceHkd, 0);
  assert.equal(lessonTypes.package_instructor.packageEntitlement, 'instructor');
  assert.equal(lessonTypes.package_self_practice.packageEntitlement, 'practice');
  assert.equal(lessonTypes.package_exam_rental.packageEntitlement, 'examRental');
  assert.equal(lessonTypes.package_exam_rental.durationMinutes, 0);
  assert.doesNotMatch(lessonTypes.package_self_practice.labelZh, /自練|自行/);
  assert.doesNotMatch(lessonTypes.package_self_practice.labelEn, /self[- ]?practice/i);
});

test('direct confirmed $0 package lesson deducts that type immediately', async (t) => {
  const { directory, store } = await baseStore();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  const result = createConfirmedLesson(data, {
    studentId: 'student-1',
    lessonType: 'package_instructor',
    locationId: 'tin_kwong_road',
    scheduledStart: '2030-01-03T04:00:00.000Z',
  });
  data.lessons.push(result.lesson);

  assert.equal(result.lesson.status, 'confirmed');
  assert.equal(result.lesson.priceSnapshot.amountHkd, 0);
  assert.equal(result.lesson.packageEntitlementDeducted, true);
  const student = data.students.find((item) => item.id === 'student-1');
  assert.equal(student.usedInstructorLessons, 1);
  assert.equal(student.usedPracticeLessons, 0);
  assert.deepEqual(remainingLessonsByType(student), {
    package: true,
    split: true,
    instructor: 3,
    practice: 3,
    examRental: 1,
  });
  assert.equal(lessonAmountHkd(result.lesson), 0);
  const report = buildAccountingReport(data, { now: new Date('2030-01-03T05:00:00.000Z') });
  assert.equal(report.byLessonType.package_instructor.bookedHkd, 0);
  assert.equal(report.byLessonType.package_instructor.bookedCount, 1);
  assert.match(report.note, /唔當新收入/);
});

test('draft does not deduct until approval; rejection does not deduct', async (t) => {
  const { directory, store } = await baseStore();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  const drafted = draftSchedulingProposal(data, {
    studentId: 'student-1',
    lessonType: 'package_self_practice',
    locationId: 'tin_kwong_road',
    preferredStart: '2030-01-02T01:00:00.000Z',
    notes: '',
  });
  data.lessons.push(drafted.lesson);
  data.workflowTasks.push(drafted.workflow);

  assert.equal(drafted.lesson.status, 'pending_approval');
  assert.equal(drafted.lesson.packageEntitlementDeducted, undefined);
  assert.equal(data.students[0].usedPracticeLessons, 0);

  const rejectedData = structuredClone(data);
  rejectWorkflow(rejectedData, drafted.workflow.id, '時段唔得', 'owner');
  assert.equal(rejectedData.lessons[0].status, 'draft');
  assert.equal(rejectedData.students[0].usedPracticeLessons, 0);
  assert.equal(remainingLessonsByType(rejectedData.students[0]).practice, 3);

  const approved = approveWorkflow(
    data,
    drafted.workflow.id,
    { selectedSlot: drafted.workflow.proposedSlots[0] },
    'owner'
  );
  assert.equal(approved.lesson.status, 'approved');
  assert.equal(approved.lesson.packageEntitlementDeducted, true);
  assert.equal(data.students[0].usedPracticeLessons, 1);
  assert.equal(remainingLessonsByType(data.students[0]).practice, 2);
  assert.equal(remainingLessonsByType(data.students[0]).instructor, 4);
});

test('rescheduling a deducted package lesson does not deduct again', async (t) => {
  const { directory, store } = await baseStore();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  const created = createConfirmedLesson(data, {
    studentId: 'student-1',
    lessonType: 'package_instructor',
    locationId: 'tin_kwong_road',
    scheduledStart: '2030-01-03T04:00:00.000Z',
  });
  data.lessons.push(created.lesson);
  assert.equal(data.students[0].usedInstructorLessons, 1);

  rescheduleConfirmedLesson(data, created.lesson.id, {
    scheduledStart: '2030-01-04T04:00:00.000Z',
  });
  assert.equal(data.students[0].usedInstructorLessons, 1);
  assert.equal(created.lesson.packageEntitlementDeducted, true);
  assert.equal(remainingLessonsByType(data.students[0]).instructor, 3);
});

test('cancel refunds unless marked 照計; no-show keeps the count', async (t) => {
  const { directory, store } = await baseStore();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const refunded = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-03T04:00:00.000Z',
    }),
  });
  assert.equal(refunded.status, 201);
  const refundedLesson = (await refunded.json()).lesson;
  assert.equal(remaining(store).instructor, 3);

  const cancelled = await fetch(`${base}/api/lessons/${refundedLesson.id}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ status: 'cancelled', reason: '客人改期' }),
  });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).packageEntitlementDeducted, false);
  assert.equal(remaining(store).instructor, 4);

  const kept = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-05T04:00:00.000Z',
    }),
  });
  const keptLesson = (await kept.json()).lesson;
  assert.equal(remaining(store).instructor, 3);

  const keepCount = await fetch(`${base}/api/lessons/${keptLesson.id}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      status: 'cancelled',
      reason: '臨時取消都要計',
      keepPackageCount: true,
    }),
  });
  assert.equal(keepCount.status, 200);
  assert.equal((await keepCount.json()).packageEntitlementDeducted, true);
  assert.equal(remaining(store).instructor, 3);

  const noShowCreated = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_self_practice',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-06T04:00:00.000Z',
    }),
  });
  const noShowLesson = (await noShowCreated.json()).lesson;
  assert.equal(remaining(store).practice, 2);

  const noShow = await fetch(`${base}/api/lessons/${noShowLesson.id}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ status: 'no_show' }),
  });
  assert.equal(noShow.status, 200);
  assert.equal(remaining(store).practice, 2);
});

test('deleting a deducted package item returns the entitlement', async (t) => {
  const { directory, store } = await baseStore();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  const created = createConfirmedLesson(data, {
    studentId: 'student-1',
    lessonType: 'package_self_practice',
    locationId: 'tin_kwong_road',
    scheduledStart: '2030-01-03T04:00:00.000Z',
  });
  data.lessons.push(created.lesson);
  assert.equal(data.students[0].usedPracticeLessons, 1);

  const deleted = deleteLesson(data, created.lesson.id);
  assert.equal(deleted.packageEntitlementRefunded, true);
  assert.equal(data.lessons.length, 0);
  assert.equal(data.students[0].usedPracticeLessons, 0);
  assert.equal(remainingLessonsByType(data.students[0]).practice, 3);
});

test('exhausted $0 type is blocked on the server; other types remain available', async (t) => {
  const { directory, store } = await baseStore();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  for (let index = 0; index < 4; index += 1) {
    const created = await fetch(`${base}/api/lessons/confirmed`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        studentId: 'student-1',
        lessonType: 'package_instructor',
        locationId: 'tin_kwong_road',
        scheduledStart: `2030-01-0${index + 3}T04:00:00.000Z`,
      }),
    });
    assert.equal(created.status, 201, await created.text());
  }
  assert.equal(remaining(store).instructor, 0);
  assert.equal(remaining(store).practice, 3);

  const blocked = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-10T04:00:00.000Z',
    }),
  });
  assert.equal(blocked.status, 422);
  assert.match((await blocked.json()).error, /導師堂 \$0（套餐）/);

  const practice = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_self_practice',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-11T04:00:00.000Z',
    }),
  });
  assert.equal(practice.status, 201);
  assert.equal(remaining(store).practice, 2);

  const paid = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-12T04:00:00.000Z',
    }),
  });
  assert.equal(paid.status, 201);
  assert.equal(remaining(store).instructor, 0);
});

test('non-package students cannot use $0 package types', async (t) => {
  const { directory, store } = await baseStore();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const blocked = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-payg',
      lessonType: 'package_instructor',
      locationId: 'tin_kwong_road',
      scheduledStart: '2030-01-03T04:00:00.000Z',
    }),
  });
  assert.equal(blocked.status, 422);
  assert.match((await blocked.json()).error, /已買套餐/);

  const draft = await fetch(`${base}/api/agent/operations/draft-schedule`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-payg',
      lessonType: 'package_exam_rental',
      locationId: 'so_kon_po',
      preferredStart: '2030-01-02T01:00:00.000Z',
    }),
  });
  assert.equal(draft.status, 422);

  const paid = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-payg',
      lessonType: 'exam_rental',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-03T01:00:00.000Z',
    }),
  });
  assert.equal(paid.status, 201);
});

test('exam-day package tracking defaults to 1 and does not invent extras', async (t) => {
  const { directory, store } = await baseStore();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const before = store.find('students', 'student-1');
  assert.equal(before.purchasedExamRentals, undefined);
  assert.equal(before.usedExamRentals, undefined);
  assert.equal(remaining(store).examRental, 1);

  const listed = await fetch(`${base}/api/bootstrap`, {
    headers: { Authorization: 'Bearer test-secret' },
  });
  const payload = await listed.json();
  const packageStudent = payload.students.find((item) => item.id === 'student-1');
  assert.equal(packageStudent.remainingExamRentals, 1);
  assert.equal(packageStudent.purchasedExamRentals, undefined);
  assert.ok(payload.lessonTypes.package_exam_rental);
  assert.equal(payload.lessonTypes.package_exam_rental.priceHkd, 0);

  const created = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_exam_rental',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-03T01:00:00.000Z',
    }),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.lesson.durationMinutes, 0);
  assert.equal(createdBody.lesson.priceSnapshot.amountHkd, 0);
  assert.equal(remaining(store).examRental, 0);
  assert.equal(store.find('students', 'student-1').usedExamRentals, 1);
  assert.equal(store.find('students', 'student-1').purchasedExamRentals, undefined);

  const blocked = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'package_exam_rental',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-10T01:00:00.000Z',
    }),
  });
  assert.equal(blocked.status, 422);
});

test('deleting an uncounted old exam-day item does not inflate remaining', async (t) => {
  const { directory, store } = await baseStore();
  const { server, base, headers } = await listen(store);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const oldRental = await fetch(`${base}/api/lessons/confirmed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId: 'student-1',
      lessonType: 'exam_rental',
      locationId: 'so_kon_po',
      scheduledStart: '2030-01-03T01:00:00.000Z',
    }),
  });
  assert.equal(oldRental.status, 201);
  const oldLesson = (await oldRental.json()).lesson;
  assert.equal(oldLesson.packageEntitlementDeducted, undefined);
  assert.equal(remaining(store).examRental, 1);
  assert.equal(store.find('students', 'student-1').usedExamRentals, undefined);

  const deleted = await fetch(`${base}/api/lessons/${oldLesson.id}/delete`, {
    method: 'POST',
    headers,
  });
  assert.equal(deleted.status, 200);
  const deletedBody = await deleted.json();
  assert.equal(deletedBody.packageEntitlementRefunded, false);
  assert.equal(remaining(store).examRental, 1);
  assert.equal(store.find('students', 'student-1').usedExamRentals, undefined);
  assert.equal(store.find('students', 'student-1').purchasedExamRentals, undefined);
});

test('consultation and paid lessons do not deduct package remaining', async (t) => {
  const { directory, store } = await baseStore();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  const consultation = createConfirmedLesson(data, {
    studentId: 'student-1',
    lessonType: 'consultation',
    locationId: 'tin_kwong_road',
    scheduledStart: '2030-01-03T04:00:00.000Z',
  });
  data.lessons.push(consultation.lesson);
  const paidPractice = createConfirmedLesson(data, {
    studentId: 'student-1',
    lessonType: 'self_practice',
    locationId: 'tin_kwong_road',
    scheduledStart: '2030-01-04T04:00:00.000Z',
  });
  data.lessons.push(paidPractice.lesson);

  assert.equal(consultation.lesson.packageEntitlementDeducted, undefined);
  assert.equal(data.students[0].usedInstructorLessons, 0);
  assert.equal(data.students[0].usedPracticeLessons, 0);
  assert.equal(remainingLessonsByType(data.students[0]).instructor, 4);
  assert.equal(remainingLessonsByType(data.students[0]).practice, 3);
});

test('approving a second package draft fails when remaining is exhausted', async (t) => {
  const { directory, store } = await baseStore();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = store.snapshot();
  data.students[0].purchasedExamRentals = 1;
  data.students[0].usedExamRentals = 0;

  const first = draftSchedulingProposal(data, {
    studentId: 'student-1',
    lessonType: 'package_exam_rental',
    locationId: 'so_kon_po',
    preferredStart: '2030-01-02T01:00:00.000Z',
    notes: '',
  });
  data.lessons.push(first.lesson);
  data.workflowTasks.push(first.workflow);
  const second = draftSchedulingProposal(data, {
    studentId: 'student-1',
    lessonType: 'package_exam_rental',
    locationId: 'so_kon_po',
    preferredStart: '2030-01-12T01:00:00.000Z',
    notes: '',
  });
  data.lessons.push(second.lesson);
  data.workflowTasks.push(second.workflow);
  assert.equal(data.students[0].usedExamRentals, 0);

  approveWorkflow(data, first.workflow.id, { selectedSlot: first.workflow.proposedSlots[0] }, 'owner');
  assert.equal(data.students[0].usedExamRentals, 1);

  assert.throws(
    () =>
      approveWorkflow(data, second.workflow.id, { selectedSlot: second.workflow.proposedSlots[0] }, 'owner'),
    /考試當日車輛安排 \$0（套餐）/
  );
  assert.equal(data.workflowTasks[1].status, 'pending_approval');
  assert.equal(data.students[0].usedExamRentals, 1);
});
