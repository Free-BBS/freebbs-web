// Only aggregated rows cross the database boundary. Never forward the admin analytics payload.
const periods = [7, 30];
const visible = (count) => (Number(count) >= 5 ? Number(count) : null);

async function readOverview(pool, days) {
  if (!periods.includes(days)) throw new RangeError('invalid period');
  const [[{ since }]] = await pool.execute('SELECT UTC_TIMESTAMP() - INTERVAL ? DAY AS since', [
    days,
  ]);
  const [[totals], [courses], [boards], [events]] = await Promise.all([
    pool.execute(
      `SELECT (SELECT COUNT(*) FROM users WHERE role='student' AND is_admin=0 AND (identity_type IS NULL OR identity_type IN ('student','external'))) AS students,
      COUNT(DISTINCT a.user_id) AS active FROM (
        SELECT user_id FROM learning_analytics_events WHERE created_at >= ?
        UNION ALL SELECT user_id FROM learning_assessment_attempts WHERE created_at >= ?
        UNION ALL SELECT user_id FROM discussion_posts WHERE created_at >= ? AND is_deleted=0 AND is_hidden=0
        UNION ALL SELECT c.user_id FROM discussion_comments c JOIN discussion_posts p ON p.id=c.post_id
          WHERE c.created_at >= ? AND c.is_deleted=0 AND p.is_deleted=0 AND p.is_hidden=0
      ) a JOIN users u ON u.id=a.user_id WHERE u.role='student' AND u.is_admin=0 AND (u.identity_type IS NULL OR u.identity_type IN ('student','external'))`,
      Array(4).fill(since),
    ),
    pool.execute(
      `SELECT c.name, COALESCE(n.points,0) AS points, COALESCE(n.documents,0) AS documents,
        COALESCE(a.learners,0) AS learners FROM courses c
        LEFT JOIN (SELECT course_id,COUNT(*) AS points,
          SUM(CASE WHEN CHAR_LENGTH(TRIM(document_markdown)) > 0 THEN 1 ELSE 0 END) AS documents
          FROM course_map_nodes GROUP BY course_id) n ON n.course_id=c.id
        LEFT JOIN (SELECT s.course_id,COUNT(DISTINCT s.user_id) AS learners FROM (
          SELECT course_id,user_id FROM learning_analytics_events WHERE created_at >= ?
          UNION ALL SELECT course_id,user_id FROM learning_assessment_attempts WHERE created_at >= ?
        ) s JOIN users u ON u.id=s.user_id WHERE u.role='student' AND u.is_admin=0 AND (u.identity_type IS NULL OR u.identity_type IN ('student','external'))
        GROUP BY s.course_id) a ON a.course_id=c.id
        WHERE c.is_active=1 ORDER BY c.sort_order,c.id`,
      [since, since],
    ),
    pool.execute(
      `SELECT b.name,COUNT(DISTINCT d.user_id) AS participants,
        SUM(d.is_post) AS posts,COUNT(*)-SUM(d.is_post) AS replies
        FROM discussion_boards b JOIN (
          SELECT board_id,user_id,1 AS is_post FROM discussion_posts
            WHERE created_at >= ? AND is_deleted=0 AND is_hidden=0
          UNION ALL SELECT p.board_id,c.user_id,0 FROM discussion_comments c
            JOIN discussion_posts p ON p.id=c.post_id
            WHERE c.created_at >= ? AND c.is_deleted=0 AND p.is_deleted=0 AND p.is_hidden=0
        ) d ON d.board_id=b.id WHERE b.is_active=1 GROUP BY b.id,b.name
        HAVING COUNT(DISTINCT d.user_id)>=5 ORDER BY COUNT(*) DESC,b.id LIMIT 10`,
      [since, since],
    ),
    pool.execute(
      `SELECT s.title, COUNT(e.id) AS registrations, COUNT(DISTINCT e.user_id) AS participants
      FROM surveys s LEFT JOIN survey_entries e ON e.survey_id=s.id AND e.created_at >= ?
      WHERE s.status IN ('published','drawn') AND s.opens_at <= NOW() AND s.closes_at >= ?
      GROUP BY s.id,s.title,s.opens_at ORDER BY s.opens_at DESC,s.id LIMIT 20`,
      [since, since],
    ),
  ]);
  return {
    days,
    students: visible(totals[0].students),
    active: visible(totals[0].active),
    courses: courses.map((row) => ({
      name: row.name,
      points: Number(row.points),
      documents: Number(row.documents),
      learners: visible(row.learners),
    })),
    boards: boards
      .filter((row) => visible(row.participants))
      .map((row) => ({
        name: row.name,
        participants: Number(row.participants),
        posts: Number(row.posts),
        replies: Number(row.replies),
      })),
    events: events.map((row) => ({
      title: row.title,
      registrations: visible(row.participants) ? Number(row.registrations) : null,
    })),
  };
}

module.exports = { readOverview, periods };
