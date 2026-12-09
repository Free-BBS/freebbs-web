const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { open, lstat } = require('node:fs/promises');
const { constants } = require('node:fs');
const { readdirSync, realpathSync } = require('node:fs');
const platformAuthority = require('../development/packages/contracts/src/platform-authority.json');

function configuredPlatformRootAdminUids(environment = process.env) {
  const additional = String(environment.PLATFORM_ROOT_ADMIN_UIDS || '')
    .split(',')
    .map((uid) => uid.trim())
    .filter(Boolean);
  if (
    additional.some(
      (uid) =>
        uid.length > 128 ||
        [...uid].some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        ),
    )
  )
    throw new Error('PLATFORM_ROOT_ADMIN_UIDS contains an invalid UID');
  return [...new Set([...platformAuthority.rootAdminUids, ...additional])];
}

function isMainSiteRootAdminUid(uid, environment = process.env) {
  return typeof uid === 'string' && configuredPlatformRootAdminUids(environment).includes(uid);
}

// The resolver is supplied by the integrated runtime and reads its own current store.
// No cross-database SQL or browser-provided roles participate in this projection.
async function projectMainSiteAuthority(row, resolvePlatformAuthority, environment = process.env) {
  if (!row) return null;
  const legacyAdmin = row.is_admin === true || Number(row.is_admin) === 1 || row.role === 'admin';
  let sharedAuthority = null;
  if (row.uid && typeof resolvePlatformAuthority === 'function') {
    try {
      sharedAuthority = await resolvePlatformAuthority(row.uid);
    } catch {
      /* Shared-store outages fail closed for new grants; legacy/root access remains. */
    }
  }
  const rootAdmin = isMainSiteRootAdminUid(row.uid, environment);
  const learningAdmin = rootAdmin || legacyAdmin || sharedAuthority?.learningAdmin === true;
  return {
    ...row,
    legacy_is_admin: legacyAdmin,
    is_admin: learningAdmin ? 1 : 0,
    rootAdmin,
    learningAdmin,
  };
}

async function readDevelopmentMapTokenDigest(repositoryRoot) {
  const filename = path.join(repositoryRoot, '.development-map-token.sha256');
  let handle;
  try {
    const info = await lstat(filename);
    if (!info.isFile() || info.size > 256) return undefined;
    // eslint-disable-next-line no-bitwise -- Combine independent filesystem open flags.
    handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const buffer = Buffer.alloc(257);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 256) return undefined;
    const digest = buffer.subarray(0, bytesRead).toString('utf8').trim();
    return /^[a-f0-9]{64}$/.test(digest) ? digest : undefined;
  } catch {
    // An unavailable verifier disables Map integration, never the main backend.
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function profileToDevelopmentIdentity(profile) {
  return {
    uid: profile.uid,
    username: profile.username || null,
    studentId: profile.studentId || null,
    displayName: profile.username || profile.fullName || profile.uid,
    avatarUrl: profile.avatarPath || null,
    baseRole: 'student',
    roles: [],
    tags: [],
    mainSiteAdmin: profile.isAdmin === true,
  };
}

function createDevelopmentDatabaseConfig(mainDatabase, environment = process.env) {
  const socketPath =
    environment.DEVELOPMENT_MYSQL_SOCKET?.trim() || mainDatabase.socketPath || undefined;
  return {
    host: environment.DEVELOPMENT_MYSQL_HOST?.trim() || mainDatabase.host,
    port: Number(environment.DEVELOPMENT_MYSQL_PORT || mainDatabase.port),
    user: environment.DEVELOPMENT_MYSQL_USER?.trim() || mainDatabase.user,
    password:
      environment.DEVELOPMENT_MYSQL_PASSWORD !== undefined
        ? environment.DEVELOPMENT_MYSQL_PASSWORD
        : mainDatabase.password,
    database:
      environment.DEVELOPMENT_MYSQL_DATABASE?.trim() || `${mainDatabase.database}_development`,
    ...(socketPath ? { socketPath } : {}),
  };
}

function createDevelopmentBannerReactionsDirectory(uploadDirectory, environment = process.env) {
  return (
    environment.BANNER_REACTIONS_DATA_DIR?.trim() ||
    path.join(path.dirname(path.resolve(uploadDirectory)), 'banner-reactions-private')
  );
}

function createDevelopmentBannerReactionsStorageOptions(
  uploadDirectory,
  repositoryRoot,
  environment = process.env,
) {
  const explicit = environment.BANNER_REACTIONS_DATA_DIR?.trim();
  if (explicit) return { bannerReactionsDirectory: explicit };
  // Match the fixed private directory prepared and excluded from rsync by
  // scripts/provision-banner-storage.js, independently of public UPLOAD_DIR.
  const canonical = path.join(path.resolve(repositoryRoot), 'database/banner-reactions-private');
  const legacy = createDevelopmentBannerReactionsDirectory(uploadDirectory, {});
  if (legacy === canonical) return { bannerReactionsDirectory: canonical };
  const hasRecords = (directory) => {
    try {
      return readdirSync(path.join(directory, 'banner-reactions')).some((name) =>
        /^[a-f0-9]{64}\.json$/.test(name),
      );
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };
  try {
    try {
      if (realpathSync(canonical) === realpathSync(legacy))
        return { bannerReactionsDirectory: canonical };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const canonicalHasRecords = hasRecords(canonical);
    const legacyHasRecords = hasRecords(legacy);
    if (canonicalHasRecords && legacyHasRecords)
      return {
        bannerReactionsDirectory: canonical,
        bannerReactionsConfigurationIssue: 'ambiguous_storage',
      };
    // Preserve existing counters in the former upload sibling. Never migrate,
    // merge, overwrite or switch away from a store that already contains data.
    return { bannerReactionsDirectory: legacyHasRecords ? legacy : canonical };
  } catch {
    return {
      bannerReactionsDirectory: canonical,
      bannerReactionsConfigurationIssue: 'storage_inspection_failed',
    };
  }
}

function createDevelopmentAuthClient({ verifyToken, getUserById, toUserProfile }) {
  return {
    async introspect(token) {
      const payload = verifyToken(token);
      if (!payload || !payload.sub) return null;
      const row = await getUserById(payload.sub);
      if (!row) return null;
      const profile = toUserProfile(row);
      return profileToDevelopmentIdentity({
        ...profile,
        // A shared learning-only role must not masquerade as a physical legacy flag.
        isAdmin: Object.hasOwn(row, 'legacy_is_admin')
          ? row.legacy_is_admin === true
          : profile.isAdmin,
      });
    },
  };
}

function createDevelopmentUserDirectory(pool) {
  function map(row, options) {
    const fullName = options.includeFullName === true ? row.full_name?.trim() : undefined;
    return {
      uid: row.uid,
      username: row.username,
      displayName: row.username || row.full_name || row.uid,
      ...(fullName ? { fullName } : {}),
      studentId: row.student_id || null,
      avatarUrl: row.avatar_path || null,
      legacyLearningAdmin:
        row.is_admin === true || Number(row.is_admin) === 1 || row.role === 'admin',
    };
  }

  function selection(options = {}) {
    const normalized = String(options.query || '')
      .trim()
      .slice(0, 80);
    const like = `%${normalized.replace(/[!%_]/g, '!$&')}%`;
    const parameters = [normalized, like, like, like, like];
    let where = `uid IS NOT NULL AND uid <> ''
      AND (? = '' OR username LIKE ? ESCAPE '!' OR full_name LIKE ? ESCAPE '!'
        OR student_id LIKE ? ESCAPE '!' OR uid LIKE ? ESCAPE '!')`;
    if (options.uids) {
      where += options.uids.length
        ? ` AND uid IN (${options.uids.map(() => '?').join(',')})`
        : ' AND 1 = 0';
      parameters.push(...options.uids);
    }
    for (const [key, negate] of [
      ['include', false],
      ['exclude', true],
    ]) {
      const filter = options[key];
      if (!filter) continue;
      const clauses = [];
      for (const [field, column] of [
        ['uids', 'uid'],
        ['studentIds', 'student_id'],
        ['usernames', 'LOWER(username)'],
      ]) {
        if (!filter[field]?.length) continue;
        clauses.push(`COALESCE(${column} IN (${filter[field].map(() => '?').join(',')}), FALSE)`);
        parameters.push(...filter[field]);
      }
      where += ` AND ${negate ? 'NOT ' : ''}(${clauses.join(' OR ') || '1 = 0'})`;
    }
    return { where, parameters };
  }
  return {
    async list(query = '', options = {}) {
      const { where, parameters } = selection({ query });
      const [rows] = await pool.execute(
        `SELECT uid, username, full_name, student_id, avatar_path, role, is_admin FROM users
         WHERE ${where} ORDER BY username ASC, id ASC`,
        parameters,
      );
      return rows.map((row) => map(row, options));
    },
    async page(options = {}) {
      const page = Number.isSafeInteger(options.page) && options.page > 0 ? options.page : 1;
      const pageSize =
        Number.isSafeInteger(options.pageSize) && options.pageSize > 0
          ? Math.min(options.pageSize, 100)
          : 20;
      const { where, parameters } = selection(options);
      const [counts] = await pool.execute(
        `SELECT COUNT(*) AS total FROM users WHERE ${where}`,
        parameters,
      );
      const [rows] = await pool.execute(
        `SELECT uid, username, full_name, student_id, avatar_path, role, is_admin FROM users WHERE ${where}
         ORDER BY username ASC, id ASC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        parameters,
      );
      return {
        items: rows.map((row) => map(row, options)),
        total: Number(counts[0]?.total || 0),
        page,
        pageSize,
      };
    },
    async get(uid, options = {}) {
      const [rows] = await pool.execute(
        `SELECT uid, username, full_name, student_id, avatar_path, role, is_admin
         FROM users WHERE uid = ? LIMIT 1`,
        [String(uid)],
      );
      return rows[0] ? map(rows[0], options) : null;
    },
  };
}

async function loadDevelopmentRuntime({
  repositoryRoot,
  authClient,
  userDirectory,
  database,
  uploadDirectory,
  collectionsUploadDirectory,
  sportsUploadDirectory,
  financeDirectory,
  bannerReactionsDirectory,
  bannerReactionsConfigurationIssue,
  publicUploadDirectory,
  developmentRewardProvider,
  learningAchievementProvider,
}) {
  const modulePath = path.join(
    repositoryRoot,
    'development',
    'apps',
    'api',
    'dist',
    'integrated-runtime.js',
  );
  const { createIntegratedDevelopmentRuntime } = await import(pathToFileURL(modulePath).href);
  const developmentMapTokenDigest = await readDevelopmentMapTokenDigest(repositoryRoot);
  return createIntegratedDevelopmentRuntime({
    authClient,
    userDirectory,
    database,
    uploadDirectory,
    collectionsUploadDirectory,
    sportsUploadDirectory,
    ...(financeDirectory ? { financeDirectory } : {}),
    ...(bannerReactionsDirectory ? { bannerReactionsDirectory } : {}),
    ...(bannerReactionsConfigurationIssue ? { bannerReactionsConfigurationIssue } : {}),
    ...(publicUploadDirectory ? { publicUploadDirectory } : {}),
    ...(developmentRewardProvider ? { developmentRewardProvider } : {}),
    ...(learningAchievementProvider ? { learningAchievementProvider } : {}),
    ...(developmentMapTokenDigest ? { developmentMapTokenDigest } : {}),
  });
}

async function initializeDevelopmentRuntime(options, dependencies = {}) {
  const loader = dependencies.loader || loadDevelopmentRuntime;
  const reportError = dependencies.reportError || console.error;

  try {
    return await loader(options);
  } catch (error) {
    reportError(
      '[development] runtime initialization failed; development API will remain unavailable',
      error,
    );
    return null;
  }
}

module.exports = {
  configuredPlatformRootAdminUids,
  createDevelopmentAuthClient,
  createDevelopmentBannerReactionsDirectory,
  createDevelopmentBannerReactionsStorageOptions,
  createDevelopmentDatabaseConfig,
  createDevelopmentUserDirectory,
  initializeDevelopmentRuntime,
  isMainSiteRootAdminUid,
  loadDevelopmentRuntime,
  profileToDevelopmentIdentity,
  projectMainSiteAuthority,
  readDevelopmentMapTokenDigest,
};
