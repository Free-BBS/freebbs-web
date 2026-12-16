// Only these flags may leave an encrypted grant. Older records contain titles alone.
function calendarFields(grant) {
  return {
    titles: grant.titles === true,
    locations: grant.locations === true,
    notes: grant.notes === true,
  };
}

function validFields(grant) {
  return (
    typeof grant.titles === 'boolean' &&
    (grant.locations === undefined || typeof grant.locations === 'boolean') &&
    (grant.notes === undefined || typeof grant.notes === 'boolean')
  );
}

function visibleEvent(event, fields) {
  const { start, end, allDay } = event;
  const slot = { start, end, allDay };
  if (fields.titles && typeof event.title === 'string') slot.title = event.title.slice(0, 200);
  if (fields.locations && typeof event.location === 'string')
    slot.location = event.location.slice(0, 300);
  if (fields.notes && typeof event.note === 'string') slot.note = event.note.slice(0, 500);
  return slot;
}

module.exports = { calendarFields, validFields, visibleEvent };
