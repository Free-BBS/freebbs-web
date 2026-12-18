const destination = 'https://dev.free-bbs.cn/discussion';
const moved = { message: '讨论区已迁移，请在新站继续操作。', url: destination };

// The new service creates its state table before copying any posts. Stop legacy
// mutations at that point, including decisions made by the old background worker.
async function phase(db) {
  try {
    const [rows] = await db.execute('SELECT imported FROM max_forum_state WHERE id=1');
    return Number(rows[0]?.imported) === 1 ? 'ready' : 'copying';
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return 'legacy';
    throw error;
  }
}

function install(app, pool) {
  app.get('/api/discussion/cutover', async (_request, response, next) => {
    try {
      response.set('Cache-Control', 'no-store').json({ phase: await phase(pool) });
    } catch (error) {
      next(error);
    }
  });
  app.use(
    ['/api/discussion/posts', '/api/discussion/comments', '/api/admin/discussion/posts'],
    async (request, response, next) => {
      if (request.method === 'OPTIONS') return next();
      try {
        const state = await phase(pool);
        if (state === 'legacy') return next();
        return response.status(state === 'ready' ? 410 : 503).json(moved);
      } catch (error) {
        return next(error);
      }
    },
  );
}

function guardPublisher(publish) {
  return async (connection, submission) => {
    if ((await phase(connection)) !== 'legacy') {
      throw Object.assign(new Error(moved.message), { status: 409 });
    }
    return publish(connection, submission);
  };
}

function target(url) {
  if (!/^\/(?:mobile\/)?discussion(?:\.html|\/)?$/.test(url.pathname)) return null;
  const result = new URL(destination);
  for (const key of ['board', 'post', 'comment']) {
    const value = url.searchParams.get(key);
    if (value && /^[\w-]{1,100}$/.test(value)) result.searchParams.set(key, value);
  }
  return result.href;
}

let switched = false;
async function redirect(location, response) {
  if (!switched) {
    try {
      const port = Number(process.env.API_PORT || 3001);
      const status = await fetch(`http://127.0.0.1:${port}/api/discussion/cutover`, {
        signal: AbortSignal.timeout(2500),
      });
      if (status.status === 404) return false;
      if (!status.ok) throw new Error('Forum status unavailable');
      const { phase: state } = await status.json();
      if (state === 'legacy') return false;
      if (state !== 'ready') throw new Error('Forum migration in progress');
      switched = true;
    } catch {
      response.writeHead(503, {
        'Retry-After': '5',
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      response.end('讨论区暂时不可用，请稍后重试。');
      return true;
    }
  }
  response.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  response.end();
  return true;
}

// Unbound drafts retain the original owner/reviewer policy. Published files
// follow the live post, including visibility changes after the snapshot.
async function attachmentAccess(db, row, userId) {
  if ((await phase(db)) !== 'ready') return null;
  const [links] = await db.execute(
    `SELECT p.deleted=0 AND p.hidden=0 AND b.is_active=1
       AND (p.members=0 OR ? IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM mobile_user_blocks x
         WHERE x.user_id=? AND x.blocked_user_id=p.user_id) AS visible
     FROM max_forum_attachments a
     JOIN max_forum_posts p ON p.pid=a.pid
     JOIN discussion_boards b ON b.id=p.board_id
     WHERE a.id=?`,
    [userId, userId, row.id],
  );
  if (links.length) return Number(links[0].visible) === 1;
  return row.published_id ? false : null;
}

module.exports = { install, guardPublisher, target, redirect, attachmentAccess };
