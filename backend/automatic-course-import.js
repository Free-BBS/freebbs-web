const { DEFAULTS } = require('../public/academic-calendar');
const { projectCourseSchedules } = require('./course-schedule');

// Called only inside completeRun, under the connector lock. The mutable Learn
// snapshot is refreshed separately. Never replace or remove a personal lesson.
async function addNewCourses(connection, userId, semesterId, courses, generation, fetchedAt) {
  if (!Object.hasOwn(DEFAULTS, semesterId) || !courses.length || !(generation > 0)) return null;
  const [rows] = await connection.execute(
    'SELECT calendar_copy_json FROM campus_learn_semester_snapshots WHERE user_id = ? AND semester_id = ? FOR UPDATE',
    [userId, semesterId],
  );
  const raw = rows[0]?.calendar_copy_json;
  const saved = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (
    saved &&
    (Number(saved.generation) !== Number(generation) ||
      !Array.isArray(saved.events) ||
      !Array.isArray(saved.courses) ||
      saved.firstWeekMonday !== DEFAULTS[semesterId].firstWeekMonday ||
      saved.teachingWeeks !== DEFAULTS[semesterId].teachingWeeks)
  )
    return null;
  const seen = new Set(saved?.events.map((item) => item.courseReference));
  const fresh = courses.filter(
    (course) => course.sourceReference && !seen.has(course.sourceReference),
  );
  if (!fresh.length) return null;
  const { firstWeekMonday, teachingWeeks, holidayPreset } = DEFAULTS[semesterId];
  const options = saved?.options || { holidayPreset };
  const calendar = { firstWeekMonday, teachingWeeks, options, fetchedAt: fetchedAt.toISOString() };
  const { events } = projectCourseSchedules(fresh, {
    ...calendar,
    semesterId,
    includeExcluded: true,
  });
  if (!events.some((event) => !event.calendarHoliday)) return null;
  if (!saved)
    return JSON.stringify({ ...calendar, generation: Number(generation), courses: fresh, events });
  const added = new Set(events.map((event) => event.courseReference));
  return JSON.stringify({
    ...saved,
    courses: [
      ...saved.courses.filter((c) => !added.has(c.sourceReference)),
      ...fresh.filter((c) => added.has(c.sourceReference)),
    ],
    events: [...saved.events, ...events],
    fetchedAt: calendar.fetchedAt,
  });
}
module.exports = { addNewCourses };
