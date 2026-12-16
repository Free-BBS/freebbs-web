const { createHash } = require('node:crypto');
const { DOMParser } = require('@xmldom/xmldom');
const { Worker } = require('node:worker_threads');

const root = 'https://caldav.icloud.com/';
const dav = 'DAV:';
const cal = 'urn:ietf:params:xml:ns:caldav';
function target(href, base = root) {
  if (!href) throw Error();
  const url = new URL(href, base);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/^(?:p\d{1,4}-)?caldav\.icloud\.com(?:\.cn)?$/.test(url.hostname)
  )
    throw Error();
  return url.href;
}
const tags = (node, ns, name) => Array.from(node?.getElementsByTagNameNS(ns, name) || []);
const first = (node, ns, name) => tags(node, ns, name)[0];
const propfind = (props) =>
  `<d:propfind xmlns:d="DAV:" xmlns:c="${cal}"><d:prop>${props}</d:prop></d:propfind>`;
const stamp = (ms) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
function invalid() {
  throw Error();
}
function parseEvents(data, from, to, fields) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve('./icloud-events'), {
      workerData: { data, from, to, fields },
      resourceLimits: { maxOldGenerationSizeMb: 96 },
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(Error());
    }, 5000);
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => {
      clearTimeout(timer);
      reject(Error());
    });
  });
}
function cloudClient({ email, password }, request = fetch) {
  const authorization = `Basic ${Buffer.from(`${email}:${password}`).toString('base64')}`;
  const signal = AbortSignal.timeout(18000);
  let remaining = 6000000;
  async function ask(address, body, depth = 0, method = 'PROPFIND', redirects = 0) {
    const url = target(address);
    const res = await request(url, {
      method,
      signal,
      redirect: 'manual',
      headers: {
        Authorization: authorization,
        Depth: String(depth),
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: `<?xml version="1.0" encoding="UTF-8"?>${body}`,
    });
    if ([301, 302, 307, 308].includes(res.status) && redirects < 3) {
      await res.body?.cancel();
      return ask(target(res.headers.get('location'), url), body, depth, method, redirects + 1);
    }
    if (res.status !== 207) {
      await res.body?.cancel();
      throw Object.assign(Error(), { denied: res.status === 401 || res.status === 403 });
    }
    const chunks = [];
    for await (const chunk of res.body) {
      remaining -= chunk.length;
      if (remaining < 0) throw Error();
      chunks.push(chunk);
    }
    const xml = Buffer.concat(chunks).toString();
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error();
    const doc = new DOMParser({ errorHandler: invalid }).parseFromString(xml, 'application/xml');
    if (
      doc.documentElement?.localName !== 'multistatus' ||
      doc.documentElement.namespaceURI !== dav
    )
      throw Error();
    if (first(doc, dav, 'number-of-matches-within-limits')) throw Error();
    return { url, doc };
  }
  async function follow(url, ns, property) {
    const entry = await ask(
      url,
      propfind(ns === dav ? '<d:current-user-principal/>' : '<c:calendar-home-set/>'),
    );
    return target(first(first(entry.doc, ns, property), dav, 'href')?.textContent, entry.url);
  }
  async function discover() {
    const principal = await follow(root, dav, 'current-user-principal');
    const home = await follow(principal, cal, 'calendar-home-set');
    const listing = await ask(
      home,
      propfind('<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/>'),
      1,
    );
    const calendars = [];
    for (const row of tags(listing.doc, dav, 'response')) {
      if (!first(first(row, dav, 'resourcetype'), cal, 'calendar')) continue;
      const components = tags(row, cal, 'comp');
      if (components.length && !components.some((c) => c.getAttribute('name') === 'VEVENT'))
        continue;
      const url = target(first(row, dav, 'href')?.textContent, listing.url);
      const name = first(row, dav, 'displayname')?.textContent.trim().slice(0, 120) || '未命名日历';
      const id = createHash('sha256').update(new URL(url).pathname).digest('hex');
      calendars.push({ url, name, id });
    }
    if (!calendars.length || calendars.length > 256) throw Error();
    return calendars;
  }
  async function read(calendars, from, to, fields) {
    const query = `<c:calendar-query xmlns:c="${cal}" xmlns:d="DAV:"><d:prop><c:calendar-data/></d:prop>
     <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
     <c:time-range start="${stamp(from)}" end="${stamp(to)}"/>
     </c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
    const data = [];
    for (const calendar of calendars) {
      const { doc } = await ask(calendar.url, query, 1, 'REPORT');
      for (const row of tags(doc, dav, 'response')) {
        const source = first(row, cal, 'calendar-data')?.textContent;
        if (!source || data.length >= 2000) throw Error();
        data.push(source);
      }
    }
    return data.length ? parseEvents(data, from, to, fields) : [];
  }
  return { discover, read };
}
module.exports = { cloudClient, parseEvents };
