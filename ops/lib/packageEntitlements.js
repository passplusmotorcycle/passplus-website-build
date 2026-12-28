import {
  hasBoughtPackage,
  hasLessonTypeSplit,
  lessonTypes,
  packageEntitlementId,
  remainingLessonsByType,
} from './domain.js';

const USED_FIELDS = Object.freeze({
  instructor: 'usedInstructorLessons',
  practice: 'usedPracticeLessons',
  examRental: 'usedExamRentals',
});

function usedCount(student, field) {
  const value = student?.[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function assertPackageLessonAllowed(student, lessonType) {
  const entitlement = packageEntitlementId(lessonType);
  if (!entitlement) return;

  if (!hasBoughtPackage(student) || !hasLessonTypeSplit(student)) {
    throw new Error(
      '只有已買套餐並已分開導師堂／考試技巧練習堂數嘅學員，先可以用套餐 $0 課堂。'
    );
  }

  const remaining = remainingLessonsByType(student)[entitlement];
  const label = lessonTypes[lessonType]?.labelZh ?? lessonType;
  if (!(remaining > 0)) {
    throw new Error(`呢位學員已經冇剩餘可扣項目，唔可以再揀「${label}」。`);
  }
}

function findStudent(data, studentId) {
  const student = data.students.find((item) => item.id === studentId);
  if (!student) throw new Error('Student not found');
  return student;
}

function adjustUsed(student, entitlement, delta) {
  const field = USED_FIELDS[entitlement];
  student[field] = Math.max(0, usedCount(student, field) + delta);
  student.updatedAt = new Date().toISOString();
}

/**
 * Deduct one remaining entitlement when a $0 package item first lands on the calendar.
 * Existing lessons without packageEntitlementDeducted are never deducted.
 */
export function deductPackageEntitlement(data, lesson) {
  const entitlement = packageEntitlementId(lesson?.lessonType);
  if (!entitlement || lesson.packageEntitlementDeducted) return false;

  const student = findStudent(data, lesson.studentId);
  assertPackageLessonAllowed(student, lesson.lessonType);
  adjustUsed(student, entitlement, 1);
  lesson.packageEntitlementDeducted = true;
  return true;
}

/**
 * Return one entitlement for a lesson that was previously deducted.
 * Lessons that were never deducted (including old calendar items) do not change remaining.
 */
export function refundPackageEntitlement(data, lesson) {
  if (!lesson?.packageEntitlementDeducted) return false;
  const entitlement = packageEntitlementId(lesson.lessonType);
  lesson.packageEntitlementDeducted = false;
  if (!entitlement) return false;

  const student = findStudent(data, lesson.studentId);
  adjustUsed(student, entitlement, -1);
  return true;
}

export function applyPackageEntitlementOnCancel(data, lesson, keepPackageCount) {
  if (keepPackageCount) return false;
  return refundPackageEntitlement(data, lesson);
}
