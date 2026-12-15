const { parseEvents } = require('./icloud-dav');

const allowed = {
  google: ['calendar.google.com', 'www.google.com'],
  outlook: [
    'outlook.office365.com',
    'outlook.office.com',
    'outlook.live.com',
    'outlook.office365.us',
  ],
};
async function loadFeed(provider, address, from, to, titles, request = fetch) {
  const url = new URL(address);
  if (
    url.protocol !== 'https:' ||
    !allowed[provider]?.includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    (provider === 'google'
      ? !/^\/calendar\/ical\/.+\.ics$/i.test(url.pathname)
      : !/^\/(?:owa|calendar)\/.+\.ics$/i.test(url.pathname))
  )
    throw Error();
  const response = await request(url.href, {
    redirect: 'error',
    signal: AbortSignal.timeout(14000),
    headers: { accept: 'text/calendar' },
  });
  if (!response.ok) throw Error();
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 5000000) throw Error();
    chunks.push(chunk);
  }
  return parseEvents([Buffer.concat(chunks).toString('utf8')], from, to, titles);
}
module.exports = { loadFeed };
