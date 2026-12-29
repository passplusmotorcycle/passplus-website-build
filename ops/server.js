import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { JsonStore } from './lib/store.js';
import {
  agentRegistry,
  approveWorkflow,
  createConfirmedLesson,
  deleteLesson,
  draftLessonReminders,
  draftOperationalNotice,
  draftRescheduleProposal,
  draftSchedulingProposal,
  rejectWorkflow,
  rescheduleConfirmedLesson,
  updateLessonNotes,
  updateLessonRecordStatus,
} from './lib/agents.js';
import {
  assertEnum,
  DATED_ALERT_KINDS,
  DATED_ALERT_SESSIONS,
  isDateKey,
  licensingStages,
  lessonTypes,
  hasBoughtPackage,
  hasLessonTypeSplit,
  remainingLessons,
  remainingLessonsByType,
  statuses,
  validateRequired,
} from './lib/domain.js';
import { buildAccountingReport } from './lib/accounting.js';
import {
  CALENDAR_FEEDS,
  LESSON_CALENDAR,
  buildCalendarFeed,
  buildCalendarSubscription,
  calendarFeedConfigured,
  listUpcomingCalendarItems,
  parseCalendarPath,
  requestOrigin,
} from './lib/calendarFeed.js';
import { buildDailyBrief, buildPilotMetrics } from './lib/scheduling.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(moduleDir, 'public');

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('Request body is too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function secureEqual(actual, expected) {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function authorized(req, adminToken) {
  if (!adminToken) return true;
  const authorization = req.headers.authorization ?? '';
  return (
    authorization.startsWith('Bearer ') &&
    secureEqual(authorization.slice('Bearer '.length), adminToken)
  );
}

function actor(req) {
  return String(req.headers['x-ops-actor'] || 'human-admin').slice(0, 100);
}

function publicStudent(student) {
  const byType = remainingLessonsByType(student);
  const boughtPackage = hasBoughtPackage(student);
  return {
    ...student,
    phone: student.phone ? `•••• ${student.phone.slice(-4)}` : '',
    whatsapp: student.whatsapp ? `•••• ${student.whatsapp.slice(-4)}` : '',
    boughtPackage,
    remainingLessons: remainingLessons(student),
    hasBoughtPackage: boughtPackage,
    hasLessonTypeSplit: hasLessonTypeSplit(student),
    remainingInstructorLessons: byType.instructor,
    remainingPracticeLessons: byType.practice,
    remainingExamRentals: byType.examRental,
  };
}

const STUDENT_UPDATE_FIELDS = [
  'name',
  'whatsapp',
  'preferredLanguage',
  'licensingStage',
  'boughtPackage',
  'purchasedLessons',
  'usedLessons',
  'purchasedInstructorLessons',
  'usedInstructorLessons',
  'purchasedPracticeLessons',
  'usedPracticeLessons',
  'purchasedExamRentals',
  'usedExamRentals',
];

function parseNonNegativeInteger(value, field) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value.trim())) {
    return Number(value.trim());
  }
  throw new Error(`${field} must be a non-negative integer`);
}

function isCountProvided(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function parseBoolean(value, field) {
  if (value === true || value === 'true' || value === 'on' || value === '1') return true;
  if (value === false || value === 'false' || value === 'off' || value === '0' || value === '') {
    return false;
  }
  throw new Error(`${field} must be true or false`);
}

function applyLessonTypeCounts(student, input) {
  const instructorPurchasedProvided = isCountProvided(input.purchasedInstructorLessons);
  const practicePurchasedProvided = isCountProvided(input.purchasedPracticeLessons);
  if (instructorPurchasedProvided !== practicePurchasedProvided) {
    throw new Error('請同時填寫導師堂同考試技巧練習已購堂數');
  }
  if (!instructorPurchasedProvided) return;

  student.purchasedInstructorLessons = parseNonNegativeInteger(
    input.purchasedInstructorLessons,
    'purchasedInstructorLessons'
  );
  student.purchasedPracticeLessons = parseNonNegativeInteger(
    input.purchasedPracticeLessons,
    'purchasedPracticeLessons'
  );
  student.usedInstructorLessons = isCountProvided(input.usedInstructorLessons)
    ? parseNonNegativeInteger(input.usedInstructorLessons, 'usedInstructorLessons')
    : 0;
  student.usedPracticeLessons = isCountProvided(input.usedPracticeLessons)
    ? parseNonNegativeInteger(input.usedPracticeLessons, 'usedPracticeLessons')
    : 0;
}

function applyExamRentalCounts(student, input) {
  if (isCountProvided(input.purchasedExamRentals)) {
    student.purchasedExamRentals = parseNonNegativeInteger(
      input.purchasedExamRentals,
      'purchasedExamRentals'
    );
    student.usedExamRentals = isCountProvided(input.usedExamRentals)
      ? parseNonNegativeInteger(input.usedExamRentals, 'usedExamRentals')
      : 0;
    return;
  }
  if (isCountProvided(input.usedExamRentals)) {
    student.usedExamRentals = parseNonNegativeInteger(input.usedExamRentals, 'usedExamRentals');
  }
}

function applyStudentUpdate(student, input) {
  if (input.name !== undefined) {
    const name = String(input.name).trim();
    if (!name) throw new Error('Missing required fields: name');
    student.name = name;
  }
  if (input.whatsapp !== undefined) {
    const whatsapp = String(input.whatsapp).trim();
    if (!whatsapp) throw new Error('Missing required fields: whatsapp');
    student.whatsapp = whatsapp;
  }
  if (input.preferredLanguage !== undefined) {
    assertEnum(input.preferredLanguage, ['zh-Hant', 'en'], 'preferredLanguage');
    student.preferredLanguage = input.preferredLanguage;
  }
  if (input.licensingStage !== undefined) {
    assertEnum(input.licensingStage, licensingStages, 'licensingStage');
    student.licensingStage = input.licensingStage;
  }
  if (input.purchasedLessons !== undefined) {
    student.purchasedLessons = parseNonNegativeInteger(input.purchasedLessons, 'purchasedLessons');
  }
  if (input.usedLessons !== undefined) {
    student.usedLessons = parseNonNegativeInteger(input.usedLessons, 'usedLessons');
  }
  if (input.boughtPackage !== undefined) {
    student.boughtPackage = parseBoolean(input.boughtPackage, 'boughtPackage');
  }
  applyLessonTypeCounts(student, input);
  applyExamRentalCounts(student, input);
  student.updatedAt = new Date().toISOString();
  return student;
}

function routeId(pathname, pattern) {
  const match = pathname.match(pattern);
  return match ? decodeURIComponent(match[1]) : null;
}

function calendarPathToken(pathname) {
  return parseCalendarPath(pathname);
}

function createEntity(input, required, extra = {}) {
  validateRequired(input, required);
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    ...extra,
    ...input,
    createdAt: now,
    updatedAt: now,
  };
}

async function serveStatic(pathname, res) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!['index.html', 'app.js', 'styles.css', 'favicon.svg'].includes(file)) return false;
  const mime = file.endsWith('.js')
    ? 'text/javascript; charset=utf-8'
    : file.endsWith('.css')
      ? 'text/css; charset=utf-8'
      : file.endsWith('.svg')
        ? 'image/svg+xml'
      : 'text/html; charset=utf-8';
  const content = await readFile(path.join(publicDir, file));
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(content);
  return true;
}

export async function createOpsServer(options = {}) {
  const store =
    options.store ??
    (await new JsonStore(
      options.dataFile ?? process.env.OPS_DATA_FILE ?? path.join(moduleDir, 'data', 'ops.json')
    ).init());
  const adminToken = options.adminToken ?? process.env.OPS_ADMIN_TOKEN ?? '';
  const calendarToken = options.calendarToken ?? process.env.OPS_CALENDAR_TOKEN ?? '';
  const publicOrigin = options.publicOrigin ?? process.env.OPS_PUBLIC_URL ?? '';

  if (process.env.NODE_ENV === 'production' && !adminToken) {
    throw new Error('OPS_ADMIN_TOKEN is required in production');
  }

  function sendCalendarFeed(req, res, parsed) {
    const configured = calendarFeedConfigured(calendarToken, adminToken);
    const providedToken = parsed?.token ?? '';
    if (!configured.ok || !providedToken || !secureEqual(providedToken, calendarToken)) {
      return json(res, 401, { error: 'Calendar secret required' });
    }
    const calendar = CALENDAR_FEEDS[parsed.feedId] ?? LESSON_CALENDAR;
    const body = buildCalendarFeed(store.snapshot(), new Date(), calendar.id);
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${calendar.filename}"`,
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(body);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      if (pathname === '/health') {
        return json(res, 200, { ok: true, service: 'passplus-ops' });
      }

      const parsedFeed = calendarPathToken(pathname);
      if (parsedFeed && (req.method === 'GET' || req.method === 'HEAD')) {
        return sendCalendarFeed(req, res, parsedFeed);
      }

      if (!pathname.startsWith('/api/')) {
        if (await serveStatic(pathname, res)) return;
        return json(res, 404, { error: 'Not found' });
      }
      if (!authorized(req, adminToken)) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        return json(res, 401, { error: 'Admin token required' });
      }

      if (req.method === 'GET' && pathname === '/api/calendar-subscription') {
        const subscription = buildCalendarSubscription({
          calendarToken,
          adminToken,
          origin: requestOrigin(req, publicOrigin),
        });
        return json(res, 200, {
          ...subscription,
          preview: listUpcomingCalendarItems(store.snapshot()).map((item) => ({
            kind: item.kind,
            feed: item.feed,
            title: item.title,
            when: item.previewWhen,
            location: item.location,
            draft: item.draft,
          })),
        });
      }

      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const data = store.snapshot();
        return json(res, 200, {
          students: data.students.map(publicStudent),
          instructors: data.instructors,
          locations: data.locations,
          operationalNotices: data.operationalNotices ?? [],
          datedRouteAlerts: data.datedRouteAlerts ?? [],
          vehicles: data.vehicles,
          lessons: data.lessons,
          exams: data.exams,
          payments: data.payments,
          workflows: data.workflowTasks,
          lessonTypes,
          agents: agentRegistry,
          metrics: buildPilotMetrics(data),
          accounting: buildAccountingReport(data),
          dailyBrief: buildDailyBrief(data, new Date(Date.now() + 24 * 60 * 60_000)),
          policy: {
            mode: 'draft_only',
            automaticSending: false,
            automaticRefunds: false,
            approvalRequired: true,
          },
        });
      }

      if (req.method === 'POST' && pathname === '/api/students') {
        const input = await body(req);
        assertEnum(input.preferredLanguage ?? 'zh-Hant', ['zh-Hant', 'en'], 'preferredLanguage');
        assertEnum(input.licensingStage ?? 'beginner', licensingStages, 'licensingStage');
        const student = createEntity(input, ['name', 'whatsapp'], {
          preferredLanguage: 'zh-Hant',
          licensingStage: 'beginner',
          purchasedLessons: 0,
          usedLessons: 0,
          attribution: {},
        });
        delete student.boughtPackage;
        const value = await store.transact(actor(req), 'student.create', (data) => {
          data.students.push(student);
          return { entityType: 'student', entityId: student.id, value: publicStudent(student) };
        });
        return json(res, 201, value);
      }

      const studentId = routeId(pathname, /^\/api\/students\/([^/]+)$/);
      if (studentId && req.method === 'GET') {
        const student = store.find('students', studentId);
        if (!student) throw new Error('Student not found');
        return json(res, 200, student);
      }
      if (studentId && req.method === 'POST') {
        const input = await body(req);
        const value = await store.transact(actor(req), 'student.update', (data) => {
          const student = data.students.find((item) => item.id === studentId);
          if (!student) throw new Error('Student not found');
          applyStudentUpdate(student, input);
          return {
            entityType: 'student',
            entityId: student.id,
            value: publicStudent(student),
            metadata: {
              fields: Object.keys(input).filter((field) => STUDENT_UPDATE_FIELDS.includes(field)),
            },
          };
        });
        return json(res, 200, value);
      }

      if (req.method === 'POST' && pathname === '/api/instructors') {
        const input = await body(req);
        const instructor = createEntity(input, ['name'], {
          languages: ['zh-Hant'],
          defaultLocationIds: [],
          active: true,
        });
        const value = await store.transact(actor(req), 'instructor.create', (data) => {
          data.instructors.push(instructor);
          return { entityType: 'instructor', entityId: instructor.id, value: instructor };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/operational-notices') {
        const input = await body(req);
        validateRequired(input, ['titleZh', 'bodyZh']);
        const notice = createEntity(input, ['titleZh', 'bodyZh'], {
          titleEn: input.titleEn ?? '',
          bodyEn: input.bodyEn ?? '',
          locationIds: Array.isArray(input.locationIds) ? input.locationIds : [],
          severity: input.severity ?? 'warning',
          standing: input.standing !== false,
          active: input.active !== false,
        });
        const value = await store.transact(actor(req), 'operationalNotice.create', (data) => {
          if (!Array.isArray(data.operationalNotices)) data.operationalNotices = [];
          for (const locationId of notice.locationIds) {
            if (!data.locations.some((item) => item.id === locationId)) {
              throw new Error('Location not found');
            }
          }
          data.operationalNotices.push(notice);
          return { entityType: 'operationalNotice', entityId: notice.id, value: notice };
        });
        return json(res, 201, value);
      }

      const noticeId = routeId(pathname, /^\/api\/operational-notices\/([^/]+)$/);
      if (req.method === 'POST' && noticeId) {
        const input = await body(req);
        const value = await store.transact(actor(req), 'operationalNotice.update', (data) => {
          const notice = data.operationalNotices?.find((item) => item.id === noticeId);
          if (!notice) throw new Error('Notice not found');
          const locationIds = input.locationIds ?? notice.locationIds;
          if (Array.isArray(locationIds)) {
            for (const locationId of locationIds) {
              if (!data.locations.some((item) => item.id === locationId)) {
                throw new Error('Location not found');
              }
            }
            notice.locationIds = locationIds;
          }
          for (const field of [
            'titleZh',
            'titleEn',
            'bodyZh',
            'bodyEn',
            'severity',
            'checkHowZh',
            'checkHowEn',
            'checkWhenZh',
            'checkWhenEn',
          ]) {
            if (input[field] !== undefined) notice[field] = String(input[field]);
          }
          if (input.active !== undefined) notice.active = Boolean(input.active);
          if (input.standing !== undefined) notice.standing = Boolean(input.standing);
          notice.updatedAt = new Date().toISOString();
          return { entityType: 'operationalNotice', entityId: notice.id, value: notice };
        });
        return json(res, 200, value);
      }

      if (req.method === 'POST' && pathname === '/api/dated-route-alerts') {
        const input = await body(req);
        validateRequired(input, ['date', 'titleZh', 'bodyZh']);
        if (!isDateKey(input.date)) throw new Error('date must be YYYY-MM-DD');
        assertEnum(input.kind ?? 'race_day', DATED_ALERT_KINDS, 'kind');
        assertEnum(input.session ?? 'all', DATED_ALERT_SESSIONS, 'session');
        const alert = createEntity(input, ['date', 'titleZh', 'bodyZh'], {
          titleEn: input.titleEn ?? '',
          bodyEn: input.bodyEn ?? '',
          kind: input.kind ?? 'race_day',
          session: input.session ?? 'all',
          locationIds: Array.isArray(input.locationIds) ? input.locationIds : ['so_kon_po'],
          severity: input.severity ?? 'warning',
          sourceUrl: input.sourceUrl ?? '',
          sourceLabelZh: input.sourceLabelZh ?? '',
          sourceLabelEn: input.sourceLabelEn ?? '',
          shortLabelZh: input.shortLabelZh ?? '',
          shortLabelEn: input.shortLabelEn ?? '',
          active: input.active !== false,
        });
        const value = await store.transact(actor(req), 'datedRouteAlert.create', (data) => {
          if (!Array.isArray(data.datedRouteAlerts)) data.datedRouteAlerts = [];
          for (const locationId of alert.locationIds) {
            if (!data.locations.some((item) => item.id === locationId)) {
              throw new Error('Location not found');
            }
          }
          data.datedRouteAlerts.push(alert);
          return { entityType: 'datedRouteAlert', entityId: alert.id, value: alert };
        });
        return json(res, 201, value);
      }

      const datedAlertId = routeId(pathname, /^\/api\/dated-route-alerts\/([^/]+)$/);
      if (req.method === 'POST' && datedAlertId) {
        const input = await body(req);
        const value = await store.transact(actor(req), 'datedRouteAlert.update', (data) => {
          const alert = data.datedRouteAlerts?.find((item) => item.id === datedAlertId);
          if (!alert) throw new Error('Dated alert not found');
          if (input.date !== undefined) {
            if (!isDateKey(input.date)) throw new Error('date must be YYYY-MM-DD');
            alert.date = input.date;
          }
          if (input.kind !== undefined) {
            assertEnum(input.kind, DATED_ALERT_KINDS, 'kind');
            alert.kind = input.kind;
          }
          if (input.session !== undefined) {
            assertEnum(input.session, DATED_ALERT_SESSIONS, 'session');
            alert.session = input.session;
          }
          const locationIds = input.locationIds ?? alert.locationIds;
          if (Array.isArray(locationIds)) {
            for (const locationId of locationIds) {
              if (!data.locations.some((item) => item.id === locationId)) {
                throw new Error('Location not found');
              }
            }
            alert.locationIds = locationIds;
          }
          for (const field of [
            'titleZh',
            'titleEn',
            'bodyZh',
            'bodyEn',
            'severity',
            'sourceUrl',
            'sourceLabelZh',
            'sourceLabelEn',
            'shortLabelZh',
            'shortLabelEn',
          ]) {
            if (input[field] !== undefined) alert[field] = String(input[field]);
          }
          if (input.active !== undefined) {
            alert.active = input.active === true || input.active === 'true';
          }
          alert.updatedAt = new Date().toISOString();
          return { entityType: 'datedRouteAlert', entityId: alert.id, value: alert };
        });
        return json(res, 200, value);
      }

      if (req.method === 'POST' && pathname === '/api/vehicles') {
        const input = await body(req);
        assertEnum(input.status ?? 'available', statuses.vehicle, 'status');
        const vehicle = createEntity(input, ['code', 'locationId'], {
          model: '',
          status: 'available',
          active: true,
        });
        const value = await store.transact(actor(req), 'vehicle.create', (data) => {
          if (!data.locations.some((item) => item.id === vehicle.locationId)) {
            throw new Error('Location not found');
          }
          data.vehicles.push(vehicle);
          return { entityType: 'vehicle', entityId: vehicle.id, value: vehicle };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/exams') {
        const input = await body(req);
        assertEnum(input.status ?? 'planned', statuses.exam, 'status');
        const exam = createEntity(input, ['studentId', 'part', 'scheduledDate'], {
          status: 'planned',
        });
        const value = await store.transact(actor(req), 'exam.create', (data) => {
          if (!data.students.some((item) => item.id === exam.studentId)) {
            throw new Error('Student not found');
          }
          data.exams.push(exam);
          return { entityType: 'exam', entityId: exam.id, value: exam };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/payments') {
        const input = await body(req);
        assertEnum(input.status ?? 'quoted', ['quoted', 'invoiced', 'paid'], 'status');
        const payment = createEntity(input, ['studentId', 'amountHkd'], {
          status: 'quoted',
          method: 'pending',
        });
        const value = await store.transact(actor(req), 'payment.create', (data) => {
          if (!data.students.some((item) => item.id === payment.studentId)) {
            throw new Error('Student not found');
          }
          data.payments.push(payment);
          return { entityType: 'payment', entityId: payment.id, value: payment };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/lessons/confirmed') {
        const input = await body(req);
        const value = await store.transact(actor(req), 'lesson.create_confirmed', (data) => {
          const result = createConfirmedLesson(data, input, actor(req));
          data.lessons.push(result.lesson);
          data.agentRuns.push(result.agentRun);
          return {
            entityType: 'lesson',
            entityId: result.lesson.id,
            value: result,
            metadata: { skippedApproval: true, messageSent: false },
          };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/agent/operations/draft-schedule') {
        const input = await body(req);
        const value = await store.transact('operations-agent', 'workflow.draft', (data) => {
          const result = draftSchedulingProposal(data, input);
          data.lessons.push(result.lesson);
          data.workflowTasks.push(result.workflow);
          data.agentRuns.push(result.agentRun);
          return {
            entityType: 'workflowTask',
            entityId: result.workflow.id,
            value: result,
            metadata: { policy: 'draft_only' },
          };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/agent/operations/draft-reschedule') {
        const input = await body(req);
        const value = await store.transact('operations-agent', 'workflow.reschedule-draft', (data) => {
          const result = draftRescheduleProposal(data, input);
          data.workflowTasks.push(result.workflow);
          data.agentRuns.push(result.agentRun);
          return {
            entityType: 'workflowTask',
            entityId: result.workflow.id,
            value: result,
            metadata: { policy: 'draft_only' },
          };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/agent/operations/draft-reminders') {
        const value = await store.transact('operations-agent', 'workflow.reminder-drafts', (data) => {
          const reminders = draftLessonReminders(data);
          data.workflowTasks.push(...reminders);
          data.agentRuns.push(
            ...reminders.map((workflow) => ({
              id: randomUUID(),
              agent: 'operations',
              action: 'draft_reminder',
              status: 'drafted',
              workflowTaskId: workflow.id,
              createdAt: workflow.createdAt,
            }))
          );
          return {
            entityType: 'workflowTask',
            entityId: null,
            value: { created: reminders.length, workflows: reminders },
            metadata: { policy: 'draft_only' },
          };
        });
        return json(res, 201, value);
      }

      if (req.method === 'POST' && pathname === '/api/agent/operations/draft-notice') {
        const input = await body(req);
        const value = await store.transact('operations-agent', 'workflow.notice-draft', (data) => {
          const workflow = draftOperationalNotice(data, input);
          data.workflowTasks.push(workflow);
          data.agentRuns.push({
            id: randomUUID(),
            agent: 'operations',
            action: `draft_${input.noticeType}_notice`,
            status: 'escalated',
            workflowTaskId: workflow.id,
            createdAt: workflow.createdAt,
          });
          return {
            entityType: 'workflowTask',
            entityId: workflow.id,
            value: { workflow },
            metadata: { policy: 'draft_only' },
          };
        });
        return json(res, 201, value);
      }

      const approveId = routeId(pathname, /^\/api\/workflows\/([^/]+)\/approve$/);
      if (req.method === 'POST' && approveId) {
        const input = await body(req);
        const value = await store.transact(actor(req), 'workflow.approve', (data) => {
          const result = approveWorkflow(data, approveId, input, actor(req));
          return {
            entityType: 'workflowTask',
            entityId: approveId,
            value: result,
            metadata: { messageSent: false },
          };
        });
        return json(res, 200, value);
      }

      const rejectId = routeId(pathname, /^\/api\/workflows\/([^/]+)\/reject$/);
      if (req.method === 'POST' && rejectId) {
        const input = await body(req);
        const value = await store.transact(actor(req), 'workflow.reject', (data) => {
          const result = rejectWorkflow(data, rejectId, input.reason, actor(req));
          return { entityType: 'workflowTask', entityId: rejectId, value: result };
        });
        return json(res, 200, value);
      }

      const lessonStatusId = routeId(pathname, /^\/api\/lessons\/([^/]+)\/status$/);
      if (req.method === 'POST' && lessonStatusId) {
        const input = await body(req);
        assertEnum(input.status, ['confirmed', 'completed', 'cancelled', 'no_show'], 'status');
        if (input.status === 'cancelled' && !input.reason?.trim()) {
          throw new Error('Cancellation reason is required');
        }
        const keepPackageCount =
          input.keepPackageCount === undefined ? false : parseBoolean(input.keepPackageCount, 'keepPackageCount');
        const value = await store.transact(actor(req), 'lesson.status', (data) => {
          const lesson = updateLessonRecordStatus(data, lessonStatusId, {
            ...input,
            keepPackageCount,
          });
          return {
            entityType: 'lesson',
            entityId: lesson.id,
            value: lesson,
            metadata: {
              status: lesson.status,
              keepPackageCount: lesson.status === 'cancelled' ? keepPackageCount : undefined,
              packageEntitlementDeducted: Boolean(lesson.packageEntitlementDeducted),
            },
          };
        });
        return json(res, 200, value);
      }

      const lessonDeleteId = routeId(pathname, /^\/api\/lessons\/([^/]+)\/delete$/);
      if (req.method === 'POST' && lessonDeleteId) {
        const value = await store.transact(actor(req), 'lesson.delete', (data) => {
          const lesson = deleteLesson(data, lessonDeleteId);
          return {
            entityType: 'lesson',
            entityId: lesson.id,
            value: lesson,
            metadata: { packageEntitlementRefunded: Boolean(lesson.packageEntitlementRefunded) },
          };
        });
        return json(res, 200, value);
      }

      const lessonNotesId = routeId(pathname, /^\/api\/lessons\/([^/]+)\/notes$/);
      if (req.method === 'POST' && lessonNotesId) {
        const input = await body(req);
        const value = await store.transact(actor(req), 'lesson.notes', (data) => {
          const lesson = updateLessonNotes(data, lessonNotesId, input.notes);
          return { entityType: 'lesson', entityId: lesson.id, value: lesson };
        });
        return json(res, 200, value);
      }

      const lessonRescheduleId = routeId(pathname, /^\/api\/lessons\/([^/]+)\/reschedule$/);
      if (req.method === 'POST' && lessonRescheduleId) {
        const input = await body(req);
        const value = await store.transact(actor(req), 'lesson.reschedule', (data) => {
          const lesson = rescheduleConfirmedLesson(data, lessonRescheduleId, input);
          return {
            entityType: 'lesson',
            entityId: lesson.id,
            value: lesson,
            metadata: { skippedApproval: true, messageSent: false },
          };
        });
        return json(res, 200, value);
      }

      if (req.method === 'GET' && pathname === '/api/metrics') {
        return json(res, 200, buildPilotMetrics(store.snapshot()));
      }
      if (req.method === 'GET' && pathname === '/api/reports/accounting') {
        const month = url.searchParams.get('month');
        if (month && !/^\d{4}-\d{2}$/.test(month)) {
          throw new Error('month must be YYYY-MM');
        }
        return json(res, 200, buildAccountingReport(store.snapshot(), { month }));
      }
      if (req.method === 'GET' && pathname === '/api/reports/tomorrow') {
        return json(
          res,
          200,
          buildDailyBrief(store.snapshot(), new Date(Date.now() + 24 * 60 * 60_000))
        );
      }

      return json(res, 404, { error: 'Not found' });
    } catch (error) {
      const status =
        error instanceof SyntaxError ? 400 : /not found/i.test(error.message) ? 404 : 422;
      return json(res, status, { error: error.message });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const server = await createOpsServer();
  server.listen(port, () => {
    console.log(`PassPlus Ops listening on http://localhost:${port}`);
  });
}
