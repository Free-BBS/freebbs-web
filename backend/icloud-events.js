const ICAL = require('ical.js');
const { parentPort, workerData } = require('node:worker_threads');
const { visibleEvent } = require('./calendar-fields');
// A floating date has no zone. Interpret it in the workspace's Beijing calendar.
// An exported VTIMEZONE, when present, is resolved by ical.js on the component.
function millis(t, tz) {
  if (!t.isDate && t.zone.tzid !== 'floating') return t.toUnixTime() * 1000;
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  if (t.isDate || !tz || tz === 'Asia/Shanghai') return wall - 28800000;
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  let value = wall;
  for (let i = 0; i < 2; i += 1)
    value += wall - Date.parse(`${formatter.format(value).replace(' ', 'T')}Z`);
  if (!Number.isFinite(value)) throw Error();
  return value;
}

function parseCalendar(text, from, to, fields) {
  const root = new ICAL.Component(ICAL.parse(text.trim()));
  if (root.name !== 'vcalendar') throw Error();
  const events = root.getAllSubcomponents('vevent');
  const exceptions = new Map();
  for (const component of events) {
    if (!component.hasProperty('recurrence-id')) continue;
    const uid = String(component.getFirstPropertyValue('uid'));
    const values = exceptions.get(uid) ?? [];
    values.push(component);
    exceptions.set(uid, values);
  }
  const slots = [];

  for (const component of events) {
    const uid = String(component.getFirstPropertyValue('uid'));
    if (
      uid.endsWith('@free-bbs.cn') ||
      component.hasProperty('recurrence-id') ||
      component.getFirstPropertyValue('status') === 'CANCELLED'
    )
      continue;
    const event = new ICAL.Event(component, { exceptions: exceptions.get(uid) ?? [] });
    const iterator = event.iterator();
    const timezone = (c, key) => c.getFirstProperty(key)?.getParameter('tzid')?.toString();
    for (let time = iterator.next(); time; time = iterator.next()) {
      budget -= 1;
      if (budget < 0 || slots.length >= 2000) throw Error();
      if (millis(time, timezone(component, 'dtstart')) >= to && !exceptions.has(uid)) break;
      const { item, startDate, endDate } = event.getOccurrenceDetails(time);
      if (
        item.component.getFirstPropertyValue('status') === 'CANCELLED' ||
        item.component.getFirstPropertyValue('transp') === 'TRANSPARENT'
      )
        continue;
      const tz = timezone(item.component, 'dtstart');
      const start = millis(startDate, tz);
      const end = millis(endDate, timezone(item.component, 'dtend') ?? tz);
      if (start < to && end > from && start < end)
        slots.push(
          visibleEvent(
            {
              start,
              end,
              allDay: startDate.isDate,
              title: item.summary,
              location: item.location,
              note: item.description,
            },
            fields,
          ),
        );
      if (millis(time, timezone(component, 'dtstart')) >= to) break;
    }
  }
  return slots;
}

let budget = 75000;
if (parentPort) {
  const { data, from, to, fields } = workerData;
  const slots = data.flatMap((text) => parseCalendar(text, from, to, fields));
  if (slots.length > 2000) throw Error();
  parentPort.postMessage(slots);
}
