const { randomBytes, createHash } = require('node:crypto');
const { visibleEvent } = require('./calendar-fields');

const redirect = 'https://dev.free-bbs.cn/calendar-callback.html';
const providers = {
  google: {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope:
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly',
    base: 'https://www.googleapis.com/calendar/v3/',
  },
  outlook: {
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access https://graph.microsoft.com/Calendars.ReadBasic',
    base: 'https://graph.microsoft.com/v1.0/me/',
  },
};
const nonce = () => randomBytes(32).toString('base64url');
const expired = () => Object.assign(Error(), { expired: true });
function start(provider, app) {
  const service = providers[provider];
  const state = nonce();
  const verifier = nonce();
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirect,
    scope: service.scope,
    response_type: 'code',
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(provider === 'google'
      ? { access_type: 'offline', prompt: 'consent' }
      : { prompt: 'select_account' }),
  });
  return { state, verifier, link: `${service.auth}?${params}` };
}
async function exchange(provider, app, params, request = fetch) {
  const service = providers[provider];
  const result = await request(service.token, {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
    body: new URLSearchParams({
      client_id: app.clientId,
      client_secret: app.secret,
      ...(params.code
        ? { grant_type: 'authorization_code', redirect_uri: redirect }
        : { grant_type: 'refresh_token' }),
      ...params,
    }),
  });
  if (!result.ok) throw expired();
  const body = await result.json();
  if (!body.access_token || (!body.refresh_token && !params.refresh_token)) throw expired();
  return { access: body.access_token, refresh: body.refresh_token || params.refresh_token };
}
function calendarsAPI(provider, access, request = fetch) {
  const { base } = providers[provider];
  const google = provider === 'google';
  const signal = AbortSignal.timeout(18000);
  async function pages(path, params) {
    const records = [];
    let next = new URL(path, base);
    next.search = new URLSearchParams(params).toString();
    for (let page = 0; page < 12; page += 1) {
      if (!next.href.startsWith(base) || next.username || next.password) throw Error();
      const res = await request(next.href, {
        headers: { Authorization: `Bearer ${access}` },
        signal,
        redirect: 'error',
      });
      if (!res.ok) throw expired();
      const data = await res.json();
      records.push(...(google ? data.items : data.value));
      if (records.length > 3000) throw Error();
      if (google && data.nextPageToken) next.searchParams.set('pageToken', data.nextPageToken);
      else if (!google && data['@odata.nextLink']) next = new URL(data['@odata.nextLink']);
      else return records;
    }
    throw Error();
  }
  async function list() {
    const result = google
      ? await pages('users/me/calendarList', {
          fields: 'nextPageToken,items(id,summary,accessRole)',
          maxResults: 250,
        })
      : await pages('calendars', { $select: 'id,name', $top: 100 });
    return result
      .filter((item) => item.id && item.accessRole !== 'freeBusyReader')
      .map((item) => ({
        id: createHash('sha256').update(item.id).digest('hex'),
        remote: item.id,
        name: (item.summary || item.name || '未命名日历').slice(0, 120),
      }));
  }
  async function events(calendars, from, to, fields) {
    const result = [];
    const lower = new Date(from).toISOString();
    const upper = new Date(to).toISOString();
    for (const calendar of calendars) {
      const path = `calendars/${encodeURIComponent(calendar.remote)}/`;
      const rows = google
        ? await pages(`${path}events`, {
            timeMin: lower,
            timeMax: upper,
            singleEvents: true,
            maxResults: 500,
            fields: `nextPageToken,items(start,end,status,transparency,iCalUID${fields.titles ? ',summary' : ''}${fields.locations ? ',location' : ''}${fields.notes ? ',description' : ''})`,
          })
        : await pages(`${path}calendarView`, {
            startDateTime: lower,
            endDateTime: upper,
            $top: 250,
            $select: `start,end,isAllDay,isCancelled,showAs,iCalUId${fields.titles ? ',subject' : ''}${fields.locations ? ',location' : ''}`,
          });
      for (const row of rows) {
        if (
          row.status === 'cancelled' ||
          row.transparency === 'transparent' ||
          row.isCancelled ||
          row.showAs === 'free' ||
          (row.iCalUID || row.iCalUId || '').endsWith('@free-bbs.cn')
        )
          continue;
        const allDay = Boolean(row.isAllDay || row.start.date);
        const parse = (part) => {
          if (part.date) return Date.parse(`${part.date}T00:00:00+08:00`);
          const value = part.dateTime;
          return Date.parse(google || /Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
        };
        const begin = parse(row.start);
        const end = parse(row.end);
        if (!(end > begin) || end <= from || begin >= to) continue;
        result.push(
          visibleEvent(
            {
              start: begin,
              end,
              allDay,
              title: google ? row.summary : row.subject,
              location: google ? row.location : row.location?.displayName,
              note: google ? row.description : undefined,
            },
            fields,
          ),
        );
      }
    }
    if (result.length > 2500) throw Error();
    return result;
  }
  return { list, events };
}
module.exports = { start, exchange, calendarsAPI };
