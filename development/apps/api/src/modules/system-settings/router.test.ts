import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoleKey } from '@freebbs-development/contracts';
import { createApp, type CreateAppOptions } from '../../app.js';
import { createMemoryStore } from '../../core/database/memory-store.js';
import type { DirectoryNameOptions } from '../../core/auth/user-directory.js';

const roots: string[] = [];
const base = '/api/development/v1';
const scope = { type: 'public', id: '*' } as const;
const rootUid = 'u_48370eb1aba453c7';
async function fixture(extra: Partial<CreateAppOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'development-settings-'));
  roots.push(root);
  const store = createMemoryStore();
  const rootUser = {
    uid: rootUid,
    username: 'Root',
    displayName: 'Root',
    studentId: null,
    avatarUrl: null,
  };
  const users = ['lead', 'admin', 'member', 'target'].map((uid, index) => ({
    uid,
    username: uid,
    displayName: uid,
    studentId: `202300000${index}`,
    avatarUrl: null,
  }));
  function directoryUser(
    user: (typeof users)[number] | typeof rootUser,
    options?: DirectoryNameOptions,
  ) {
    return {
      ...user,
      ...(options?.includeFullName === true ? { fullName: `登记姓名-${user.uid}` } : {}),
    };
  }
  for (const user of users) {
    await store.developmentAccess.create({
      subjectUid: user.uid,
      studentId: user.studentId,
      username: user.username,
      accessLevel: user.uid === 'lead' ? 'lead' : 'member',
      status: 'active',
      ownerUid: 'lead',
      scope,
    });
    await store.subjects.create({
      uid: user.uid,
      displayName: user.displayName,
      avatarUrl: null,
      status: 'active',
      ownerUid: 'lead',
      scope,
    });
  }
  for (const [subjectUid, roleKey] of [
    ['lead', 'platform.super_admin'],
    ['admin', 'platform.admin'],
  ] as [string, RoleKey][]) {
    await store.roleAssignments.create({
      subjectUid,
      roleKey,
      expiresAt: null,
      status: 'active',
      ownerUid: 'lead',
      scope,
    });
  }
  const app = createApp({
    store,
    authMode: 'main',
    collectionsUploadDirectory: root,
    authClient: {
      introspect: async (token) => {
        const user = token === rootUid ? rootUser : users.find((user) => user.uid === token);
        return user ? { ...user, baseRole: 'student', roles: [], tags: [] } : null;
      },
    },
    userDirectory: {
      list: async (query, options) =>
        users
          .filter((user) => !query || user.uid.includes(query))
          .map((user) => directoryUser(user, options)),
      get: async (uid, options) => {
        const user = uid === rootUid ? rootUser : users.find((user) => user.uid === uid);
        return user ? directoryUser(user, options) : null;
      },
    },
    ...extra,
  });
  return { app, store, root };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
describe('development system settings boundaries', () => {
  it.each(['counselor.youth_league', 'counselor.student_development', 'root'] as const)(
    'allows replacing the final explicit administrator when an effective %s remains',
    async (source) => {
      const rootUsers = ['lead', 'admin', 'member', 'target', 'u_48370eb1aba453c7'].map((uid) => ({
        uid,
        username: uid,
        displayName: uid,
        studentId: null,
        avatarUrl: null,
      }));
      const { app, store } = await fixture(
        source === 'root'
          ? {
              userDirectory: {
                list: async (query) =>
                  rootUsers.filter((user) => !query || user.uid.includes(query)),
                get: async (uid) => rootUsers.find((user) => user.uid === uid) ?? null,
              },
            }
          : {},
      );
      const uid = source === 'root' ? 'u_48370eb1aba453c7' : 'member';
      if (source === 'root')
        await store.subjects.create({
          uid,
          displayName: 'Root',
          avatarUrl: null,
          status: 'active',
          ownerUid: 'root',
          scope,
        });
      else
        await store.roleAssignments.create({
          subjectUid: uid,
          roleKey: source,
          status: 'active',
          expiresAt: null,
          ownerUid: 'lead',
          scope,
        });
      const before = await request(app)
        .get(`${base}/system-settings/users?query=admin`)
        .set('Authorization', 'Bearer admin')
        .expect(200);
      const result = await request(app)
        .put(`${base}/system-settings/users/admin`)
        .set('Authorization', `Bearer ${rootUid}`)
        .send({ revision: before.body.data[0].revision, roles: [], captainTeamIds: [] });
      expect(result.status).toBe(200);
    },
  );
  it('omits retired finance-chief and office identities from metadata and effective selections', async () => {
    const { app, store } = await fixture();
    for (const key of [
      'finance.chief',
      'science_association.office.minister',
      'science_association.office.member',
    ]) {
      await store.roles.create({
        key: key as RoleKey,
        name: 'Retired role',
        status: 'active',
        ownerUid: 'legacy',
        scope,
      });
      await store.roleAssignments.create({
        subjectUid: 'target',
        roleKey: key as RoleKey,
        status: 'active',
        expiresAt: null,
        ownerUid: 'legacy',
        scope,
      });
    }
    const metadata = await request(app)
      .get(`${base}/system-settings/organizations`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(
      metadata.body.data.roles.some((row: { key: string }) =>
        [
          'finance.chief',
          'science_association.office.minister',
          'science_association.office.member',
        ].includes(row.key),
      ),
    ).toBe(false);
    const users = await request(app)
      .get(`${base}/system-settings/users?query=target`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(users.body.data[0].roles).toEqual([]);
    const identity = await request(app)
      .get(`${base}/me`)
      .set('Authorization', 'Bearer target')
      .expect(200);
    expect(identity.body.data.roles).toEqual([]);
  });
  it.each([
    'platform.admin',
    'platform.learning_admin',
    'counselor.youth_league_secretary',
    'counselor.youth_league',
    'counselor.student_development',
  ] as const)(
    'edits the global %s checkbox while retaining a separate local appointment',
    async (roleKey) => {
      const { app, store } = await fixture();
      const localScope = { type: 'department', id: 'youth_league.organization' };
      const local = await store.roleAssignments.create({
        subjectUid: 'target',
        roleKey,
        status: 'active',
        expiresAt: null,
        ownerUid: 'lead',
        scope: localScope,
      });
      const before = await request(app)
        .get(`${base}/system-settings/users?query=target`)
        .set('Authorization', 'Bearer admin')
        .expect(200);
      expect(before.body.data[0].roles).not.toContain(roleKey);
      const checked = await request(app)
        .put(`${base}/system-settings/users/target`)
        .set('Authorization', `Bearer ${rootUid}`)
        .send({ revision: before.body.data[0].revision, roles: [roleKey], captainTeamIds: [] })
        .expect(200);
      expect(checked.body.data.roles).toContain(roleKey);
      const assignments = await store.roleAssignments.list({ subjectUid: 'target' });
      expect(assignments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: local.id, status: 'active', scope: localScope }),
          expect.objectContaining({ roleKey, status: 'active', scope }),
        ]),
      );
      await request(app)
        .put(`${base}/system-settings/users/target`)
        .set('Authorization', `Bearer ${rootUid}`)
        .send({ revision: checked.body.data.revision, roles: [], captainTeamIds: [] })
        .expect(200);
      expect(await store.roleAssignments.get(local.id)).toMatchObject({
        status: 'active',
        scope: localScope,
      });
      const global = (await store.roleAssignments.list({ subjectUid: 'target' })).find(
        (row) => row.roleKey === roleKey && row.scope.type === 'public' && row.scope.id === '*',
      );
      expect(global?.status).toBe('archived');
    },
  );
  it('locks identity rows only for the edited user and global administration guards', async () => {
    const { app, store } = await fixture();
    const roleLocks = vi.fn(),
      tagLocks = vi.fn(),
      teamLocks = vi.fn();
    const transaction = store.transaction.bind(store);
    vi.spyOn(store, 'transaction').mockImplementation((operation) =>
      transaction(async (tx) => {
        for (const [repo, capture] of [
          [tx.roleAssignments, roleLocks],
          [tx.tagAssignments, tagLocks],
          [tx.sportsTeams, teamLocks],
        ] as const) {
          const list = repo.listForUpdate.bind(repo);
          vi.spyOn(repo, 'listForUpdate').mockImplementation(async (filters) => {
            capture(filters);
            return list(filters) as never;
          });
        }
        return operation(tx);
      }),
    );
    const before = await request(app)
      .get(`${base}/system-settings/users?query=target`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    await request(app)
      .put(`${base}/system-settings/users/target`)
      .set('Authorization', 'Bearer admin')
      .send({
        revision: before.body.data[0].revision,
        roles: ['department.arts_member'],
        captainTeamIds: [],
      })
      .expect(200);
    expect(
      roleLocks.mock.calls.every(
        ([filters]) => filters?.subjectUid === 'target' || filters?.roleKey === 'platform.admin',
      ),
    ).toBe(true);
    expect(tagLocks).toHaveBeenCalledWith({ subjectUid: 'target' });
    expect(teamLocks).toHaveBeenCalledWith({ ids: [] });
  });

  it('merges feature and database audit pages without reading every database audit', async () => {
    const { app, store } = await fixture();
    for (let i = 0; i < 220; i++)
      await store.auditLogs.create({
        actorUid: 'admin',
        action: 'fixture.action',
        resourceType: 'fixture',
        resourceId: String(i),
        details: {},
        status: 'active',
        ownerUid: 'admin',
        scope,
      });
    const listing = vi.spyOn(store.auditLogs, 'list');
    const result = await request(app)
      .get(`${base}/system-settings/audit-logs?page=3&pageSize=2&action=fixture.action`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(result.body.data).toMatchObject({ total: 220, page: 3, pageSize: 2 });
    expect(result.body.data.items).toHaveLength(2);
    expect(listing).not.toHaveBeenCalled();
  });

  it('pages and counts filtered user identities before slicing', async () => {
    const { app, store } = await fixture();
    await store.roleAssignments.create({
      subjectUid: 'target',
      roleKey: 'department.arts_member',
      expiresAt: null,
      status: 'active',
      ownerUid: 'admin',
      scope,
    });
    const response = await request(app)
      .get(
        `${base}/system-settings/users?page=1&pageSize=1&organizationId=arts_center&admission=admitted`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(response.body.data).toMatchObject({
      page: 1,
      pageSize: 1,
      total: 1,
      items: [expect.objectContaining({ uid: 'target' })],
    });
    const second = await request(app)
      .get(`${base}/system-settings/users?page=2&pageSize=1&roleKey=platform.admin`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(second.body.data).toMatchObject({ total: 1, items: [] });
  });

  it('allows administrator-only settings and refuses member, lead, and reserved administration', async () => {
    const { app } = await fixture();
    for (const uid of ['member', 'lead'])
      await request(app)
        .get(`${base}/system-settings`)
        .set('Authorization', `Bearer ${uid}`)
        .expect(403);
    const result = await request(app)
      .get(`${base}/system-settings`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body.data.users).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uid: 'target', revision: expect.any(String) }),
      ]),
    );
    await request(app)
      .get(`${base}/admin/subjects`)
      .set('Authorization', 'Bearer admin')
      .expect(403);
    await request(app)
      .get(`${base}/me`)
      .set('Authorization', 'Bearer admin')
      .set('X-Development-Preview-Uid', 'target')
      .expect(403);
  });
  it('returns registered names only for actual authorized management reads and never in identity previews or audit snapshots', async () => {
    const { app, store } = await fixture();
    await request(app).get(`${base}/system-settings/users`).expect(401);
    const bootstrap = await request(app)
      .get(`${base}/system-settings`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(bootstrap.headers['cache-control']).toBe('private, no-store');
    expect(bootstrap.body.data.users).toContainEqual(
      expect.objectContaining({
        uid: 'target',
        fullName: '登记姓名-target',
        displayName: 'target',
      }),
    );
    for (const query of ['', '?page=1&pageSize=20']) {
      const listing = await request(app)
        .get(`${base}/system-settings/users${query}`)
        .set('Authorization', 'Bearer admin')
        .expect(200);
      expect(listing.headers['cache-control']).toBe('private, no-store');
      const items = query ? listing.body.data.items : listing.body.data;
      expect(items).toContainEqual(
        expect.objectContaining({ uid: 'target', fullName: '登记姓名-target' }),
      );
      const preview = await request(app)
        .get(`${base}/system-settings/users${query}`)
        .set('Authorization', 'Bearer lead')
        .set('X-Development-Preview-Uid', 'admin')
        .expect(200);
      expect(preview.headers['cache-control']).toBe('private, no-store');
      expect(JSON.stringify(preview.body.data)).not.toContain('fullName');
      expect(JSON.stringify(preview.body.data)).not.toContain('登记姓名-');
    }
    const preview = await request(app)
      .get(`${base}/system-settings`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'admin')
      .expect(200);
    expect(JSON.stringify(preview.body.data)).not.toContain('fullName');
    const revision = bootstrap.body.data.users.find(
      (user: { uid: string }) => user.uid === 'target',
    ).revision;
    await request(app)
      .put(`${base}/system-settings/users/target`)
      .set('Authorization', 'Bearer admin')
      .send({ revision, roles: ['department.sports_member'], captainTeamIds: [] })
      .expect(200);
    const logs = await store.auditLogs.list({ query: 'system_settings.user.update' });
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('fullName');
    expect(JSON.stringify(logs)).not.toContain('登记姓名-');
    for (const uid of ['member', 'lead'])
      await request(app)
        .get(`${base}/system-settings/users`)
        .set('Authorization', `Bearer ${uid}`)
        .expect(403);
  });
  it('assigns business identities atomically with revision and before/after audit, never access or reserved role', async () => {
    const { app, store } = await fixture();
    const users = await request(app)
      .get(`${base}/system-settings/users`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    const revision = users.body.data.find(
      (user: { uid: string }) => user.uid === 'target',
    ).revision;
    const input = {
      revision,
      roles: ['department.sports_member', 'platform.admin'],
      captainTeamIds: ['team-basketball'],
    };
    const result = await request(app)
      .put(`${base}/system-settings/users/target`)
      .set('Authorization', `Bearer ${rootUid}`)
      .send(input)
      .expect(200);
    expect(result.body.data.roles).toEqual(input.roles);
    expect((await store.developmentAccess.list({ query: 'target' }))[0]?.accessLevel).toBe(
      'member',
    );
    await request(app)
      .put(`${base}/system-settings/users/target`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(409);
    const logs = await store.auditLogs.list({ query: 'system_settings.user.update' });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.details).toMatchObject({
      previous: { roles: [] },
      next: { roles: input.roles },
    });
    for (const extra of [{ accessLevel: 'lead' }, { roles: ['platform.super_admin'] }]) {
      await request(app)
        .put(`${base}/system-settings/users/target`)
        .set('Authorization', 'Bearer admin')
        .send({ ...input, revision: result.body.data.revision, ...extra })
        .expect(400);
    }
    expect(await store.auditLogs.list({ query: 'system_settings.user.update' })).toHaveLength(1);
  });
  it('keeps lead access writes strict and prevents demoting the last lead', async () => {
    const { app, store } = await fixture();
    await request(app)
      .put(`${base}/admin/development-users/target`)
      .set('Authorization', 'Bearer lead')
      .send({ accessLevel: 'lead', roles: ['platform.admin'] })
      .expect(400);
    await request(app)
      .put(`${base}/admin/development-users/lead`)
      .set('Authorization', 'Bearer lead')
      .send({ accessLevel: 'member' })
      .expect(409);
    await request(app)
      .put(`${base}/admin/development-users/target`)
      .set('Authorization', 'Bearer lead')
      .send({ accessLevel: 'lead' })
      .expect(200);
    expect(
      (await store.roleAssignments.list({ query: 'target' })).map((row) => row.roleKey),
    ).toEqual(['platform.super_admin']);
    await request(app)
      .post(`${base}/admin/role-assignments`)
      .set('Authorization', 'Bearer lead')
      .send({ subjectUid: 'target', roleKey: 'platform.admin' })
      .expect(403);
  });
  it('protects the last explicit platform administrator without elevating a lead', async () => {
    const { app, store } = await fixture();
    // Demo seed includes an unrelated administrator; remove it for this real-access test.
    for (const assignment of await store.roleAssignments.list())
      if (assignment.subjectUid === 'demo-admin' && assignment.roleKey === 'platform.admin')
        await store.roleAssignments.delete(assignment.id);
    const users = await request(app)
      .get(`${base}/system-settings/users`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    const revision = users.body.data.find((user: { uid: string }) => user.uid === 'admin').revision;
    await request(app)
      .put(`${base}/system-settings/users/admin`)
      .set('Authorization', 'Bearer admin')
      .send({ revision, roles: [], captainTeamIds: [] })
      .expect(403);
    expect(
      (await store.roleAssignments.list({ query: 'lead' })).some(
        (row) => row.roleKey === 'platform.admin',
      ),
    ).toBe(false);
  });
  it('protects the last administrator through legacy combined-role assignment and role-status routes', async () => {
    const store = createMemoryStore();
    await store.developmentAccess.create({
      subjectUid: 'demo-admin',
      studentId: null,
      username: 'demo-admin',
      accessLevel: 'lead',
      status: 'active',
      ownerUid: 'demo-admin',
      scope,
    });
    const app = createApp({ store, authMode: 'demo' });
    const assignment = (await store.roleAssignments.list()).find(
      (row) => row.subjectUid === 'demo-admin' && row.roleKey === 'platform.admin',
    )!;
    await request(app)
      .delete(`${base}/admin/role-assignments/${assignment.id}`)
      .set('X-Demo-User', 'demo-admin')
      .expect(403);
    await request(app)
      .patch(`${base}/admin/roles/platform.admin`)
      .set('X-Demo-User', 'demo-admin')
      .send({ status: 'inactive' })
      .expect(403);
    expect((await store.roleAssignments.get(assignment.id))?.status).toBe('active');
  });
  it('deduplicates isolated notification publishing, checks trusted recipients, and marks only own inbox', async () => {
    const { app } = await fixture();
    const input = { requestId: 'notice-1', title: '通知', body: '内容', recipientUids: ['member'] };
    const first = await request(app)
      .post(`${base}/system-settings/notifications`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(201);
    const replay = await request(app)
      .post(`${base}/system-settings/notifications`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(200);
    expect(replay.body.data).toMatchObject({ id: first.body.data.id, replayed: true });
    await request(app)
      .post(`${base}/system-settings/notifications`)
      .set('Authorization', 'Bearer admin')
      .send({ ...input, body: 'changed' })
      .expect(409);
    await request(app)
      .post(`${base}/system-settings/notifications`)
      .set('Authorization', 'Bearer admin')
      .send({ ...input, requestId: 'invalid', recipientUids: ['unknown'] })
      .expect(400);
    const inbox = await request(app)
      .get(`${base}/notifications`)
      .set('Authorization', 'Bearer member')
      .expect(200);
    expect(inbox.body.data).toHaveLength(1);
    await request(app)
      .post(`${base}/notifications/${first.body.data.id}/read`)
      .set('Authorization', 'Bearer target')
      .expect(404);
    await request(app)
      .post(`${base}/notifications/${first.body.data.id}/read`)
      .set('Authorization', 'Bearer member')
      .expect(200);
    const count = await request(app)
      .get(`${base}/notifications/unread-count`)
      .set('Authorization', 'Bearer member')
      .expect(200);
    expect(count.body.data).toEqual({ unreadCount: 0 });
  });
  it('fails closed without a real reward provider', async () => {
    const { app } = await fixture();
    await request(app)
      .post(`${base}/system-settings/rewards`)
      .set('Authorization', 'Bearer admin')
      .send({
        requestId: 'reward-1',
        recipientUids: ['member'],
        title: '奖励',
        reason: '活动',
        electric: 1,
        magnetic: 0,
      })
      .expect(503);
  });
  it('rejects legacy lead wildcard business policies while giving explicitly assigned administrators scoped finance access', async () => {
    const { app, store } = await fixture();
    await store.rolePermissions.create({
      roleKey: 'platform.super_admin',
      action: '*',
      resource: '*',
      effect: 'allow',
      status: 'active',
      ownerUid: 'legacy',
      scope,
    });
    await request(app)
      .get(`${base}/finance/records`)
      .set('Authorization', 'Bearer lead')
      .expect(403);
    await request(app)
      .get(`${base}/finance/records`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    await request(app)
      .post(`${base}/finance/records`)
      .set('Authorization', 'Bearer admin')
      .send({
        title: '跨组织预算',
        kind: 'budget',
        amountCents: 100,
        organizationId: 'sports_center',
        scope: { type: 'social_organization', id: 'sports_center' },
      })
      .expect(201);
    await request(app)
      .get(`${base}/admin/role-assignments`)
      .set('Authorization', 'Bearer admin')
      .expect(403);
  });
  it('allows platform admin to manage cross-owner collections and refuses lead-only business creation', async () => {
    const { app, store } = await fixture();
    const schema = {
      title: '草稿',
      description: '',
      fields: [
        { id: 'note', kind: 'short_text', label: '备注', helpText: '', options: [], rules: [] },
      ],
      formRules: [],
      outputs: [],
    };
    const created = await store.collectionForms.create({
      title: '他人草稿',
      description: '',
      status: 'draft',
      ownerUid: 'target',
      scope,
      organizationId: null,
      publishedVersionId: null,
      currentDraftVersionId: null,
      opensAt: null,
      closesAt: null,
      capacity: null,
      coverUrl: null,
    });
    await request(app)
      .get(`${base}/collections/forms/${created.id}`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    await request(app)
      .get(`${base}/collections/forms/${created.id}`)
      .set('Authorization', 'Bearer lead')
      .expect(404);
    await request(app)
      .post(`${base}/collections/forms`)
      .set('Authorization', 'Bearer lead')
      .send({ title: '草稿', description: '', schema })
      .expect(403);
    await request(app)
      .put(`${base}/collections/forms/${created.id}/draft`)
      .set('Authorization', 'Bearer admin')
      .send({ title: '管理员修改', description: '', schema })
      .expect(200);
    expect((await store.auditLogs.list()).some((row) => row.actorUid === 'admin')).toBe(true);
  });
  it('records admin business overrides with original actor and sanitized result, before executing when audit unavailable', async () => {
    const { app, store } = await fixture();
    const input = {
      title: '预算',
      kind: 'budget',
      amountCents: 100,
      organizationId: 'sports_center',
      scope: { type: 'social_organization', id: 'sports_center' },
    };
    const result = await request(app)
      .post(`${base}/finance/records`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(201);
    const log = (await store.auditLogs.list()).find(
      (row) => row.action === 'business.admin_override',
    );
    expect(log).toMatchObject({
      actorUid: 'admin',
      status: 'active',
      details: {
        previous: { method: 'POST', path: '/finance/records' },
        next: { status: 201, resultId: result.body.data.id },
      },
    });
    expect(JSON.stringify(log)).not.toContain('amountCents":100');
    const count = (await store.financeRecords.list()).length;
    store.auditLogs.create = async () => {
      throw new Error('audit offline');
    };
    await request(app)
      .post(`${base}/finance/records`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(503);
    expect(await store.financeRecords.list()).toHaveLength(count);
  });
  it('preserves a pending audit and a successful result if the completion audit cannot update', async () => {
    const { app, store } = await fixture();
    store.auditLogs.update = async () => {
      throw new Error('audit update offline');
    };
    const result = await request(app)
      .post(`${base}/finance/records`)
      .set('Authorization', 'Bearer admin')
      .send({ title: '预算', kind: 'budget', amountCents: 100, scope })
      .expect(201);
    expect(result.headers['x-development-audit-pending']).toBeTruthy();
    expect(
      (await store.auditLogs.list()).find((row) => row.action === 'business.admin_override')
        ?.status,
    ).toBe('pending');
  });
  it('lets lead previews read target administrator settings without writes or reserved authority', async () => {
    const { app, store } = await fixture();
    const preview = await request(app)
      .get(`${base}/me`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'admin')
      .expect(200);
    expect(preview.body.data).toMatchObject({
      uid: 'admin',
      previewing: true,
      viewer: { uid: 'lead', canManageDevelopment: true, canPreviewDevelopment: true },
    });
    await request(app)
      .get(`${base}/knowledge/entries`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'member')
      .expect(200);
    await request(app)
      .post(`${base}/finance/records`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'admin')
      .send({ title: '无权预览写入', kind: 'budget', amountCents: 10, scope })
      .expect(403);
    await request(app)
      .get(`${base}/system-settings`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'admin')
      .expect(200);
    await request(app)
      .get(`${base}/admin/development-users`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'lead')
      .expect(403);
    for (const uid of ['admin', 'member'])
      await request(app)
        .get(`${base}/me`)
        .set('Authorization', `Bearer ${uid}`)
        .set('X-Development-Preview-Uid', 'admin')
        .expect(403);
    await request(app)
      .get(`${base}/admin/development-users`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'lead')
      .expect(403);
    await request(app)
      .post(`${base}/finance/records`)
      .set('Authorization', 'Bearer lead')
      .set('X-Development-Preview-Uid', 'admin')
      .send({ title: '禁止', kind: 'budget', amountCents: 10 })
      .expect(403);
    expect((await store.auditLogs.list()).filter((row) => row.actorUid === 'admin')).toHaveLength(
      0,
    );
  });
  it('reads administrator target settings in lead preview and rejects settings writes without side effects', async () => {
    const grant = vi.fn();
    const { app, store } = await fixture({ developmentRewardProvider: { grant } });
    await store.roleAssignments.create({
      subjectUid: 'member',
      roleKey: 'platform.admin',
      ownerUid: 'admin',
      status: 'active',
      expiresAt: null,
      scope: { type: 'social_organization', id: 'arts_center' },
    });
    const headers = { Authorization: 'Bearer lead', 'X-Development-Preview-Uid': 'admin' };
    for (const endpoint of [
      '',
      '/users',
      '/organizations',
      '/modules',
      '/audit-logs',
      '/notifications',
      '/rewards',
    ])
      await request(app).get(`${base}/system-settings${endpoint}`).set(headers).expect(200);
    const subjects = await store.subjects.list();
    const assignments = await store.roleAssignments.list();
    const modules = await store.modules.list();
    const audit = await store.auditLogs.list();
    const before = await request(app).get(`${base}/system-settings`).set(headers).expect(200);
    for (const endpoint of ['/users/target', '/organizations', '/modules']) {
      const blocked = await (
        endpoint.startsWith('/users/')
          ? request(app).put(`${base}/system-settings${endpoint}`)
          : request(app).patch(`${base}/system-settings${endpoint}`)
      )
        .set(headers)
        .send({ revision: 0, roles: ['platform.admin'], modules: [] })
        .expect(403);
      expect(blocked.body.data.error.code).toBe('preview_read_only');
    }
    for (const endpoint of ['/notifications', '/rewards']) {
      const blocked = await request(app)
        .post(`${base}/system-settings${endpoint}`)
        .set(headers)
        .send({
          requestId: 'preview',
          recipientUids: ['target'],
          title: 'Preview',
          body: 'Preview',
          reason: 'Preview',
          electric: 10,
          magnetic: 0,
        })
        .expect(403);
      expect(blocked.body.data.error.code).toBe('preview_read_only');
    }
    const after = await request(app).get(`${base}/system-settings`).set(headers).expect(200);
    expect(after.body.data).toEqual(before.body.data);
    expect(await store.subjects.list()).toEqual(subjects);
    expect(await store.roleAssignments.list()).toEqual(assignments);
    expect(await store.modules.list()).toEqual(modules);
    expect(await store.auditLogs.list()).toEqual(audit);
    expect(grant).not.toHaveBeenCalled();
    for (const target of ['lead', 'member', 'target'])
      await request(app)
        .get(`${base}/system-settings`)
        .set('Authorization', 'Bearer lead')
        .set('X-Development-Preview-Uid', target)
        .expect(403);
    await request(app)
      .get(`${base}/system-settings`)
      .set('Authorization', 'Bearer lead')
      .expect(403);
  });
  it('grants a reward batch once and persists development-only notice and audit across retries', async () => {
    let calls = 0;
    const { app } = await fixture({
      developmentRewardProvider: {
        grant: async (actorUid, input) => {
          calls++;
          expect(actorUid).toBe('admin');
          expect(input.recipientUids).toEqual(['member', 'target']);
          return {
            batchId: 321,
            recipientCount: 2,
            electric: 3,
            magnetic: 4,
            totalElectric: 6,
            totalMagnetic: 8,
            replayed: false,
          };
        },
      },
    });
    const input = {
      requestId: 'reward-123',
      recipientUids: ['target', 'member'],
      title: '奖励',
      reason: '活动',
      electric: 3,
      magnetic: 4,
    };
    const [first, second] = await Promise.all([
      request(app)
        .post(`${base}/system-settings/rewards`)
        .set('Authorization', 'Bearer admin')
        .send(input),
      request(app)
        .post(`${base}/system-settings/rewards`)
        .set('Authorization', 'Bearer admin')
        .send(input),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    expect(calls).toBe(1);
    await request(app)
      .post(`${base}/system-settings/rewards`)
      .set('Authorization', 'Bearer admin')
      .send({ ...input, electric: 5 })
      .expect(409);
    await request(app)
      .post(`${base}/system-settings/rewards`)
      .set('Authorization', 'Bearer admin')
      .send({ ...input, requestId: 'bad', recipientUids: ['unknown'] })
      .expect(400);
    expect(calls).toBe(1);
    const notices = await request(app)
      .get(`${base}/notifications`)
      .set('Authorization', 'Bearer member')
      .expect(200);
    expect(notices.body.data).toEqual([expect.objectContaining({ kind: 'reward', title: '奖励' })]);
    const audits = await request(app)
      .get(`${base}/system-settings/audit-logs?action=system_settings.reward.grant`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(audits.body.data.total).toBe(1);
  });
  it('validates identities and teams while allowing real recipients without admission records', async () => {
    const { app, store } = await fixture();
    const grant = (await store.developmentAccess.list()).find(
      (row) => row.subjectUid === 'target',
    )!;
    await store.developmentAccess.update(grant.id, { status: 'archived' });
    const result = await request(app)
      .get(`${base}/system-settings/users?query=target`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(result.body.data).toEqual([
      expect.objectContaining({ uid: 'target', canReceiveNotifications: true }),
    ]);
    const revision = result.body.data[0].revision;
    for (const change of [
      { roles: ['domain.arts_lead', 'department.arts_member'], captainTeamIds: [] },
      { roles: [], captainTeamIds: ['missing-team'] },
      { roles: ['department.arts_member', 'department.arts_member'], captainTeamIds: [] },
    ])
      await request(app)
        .put(`${base}/system-settings/users/target`)
        .set('Authorization', 'Bearer admin')
        .send({ revision, ...change })
        .expect(400);
    expect(
      (await store.auditLogs.list()).filter((row) => row.action === 'system_settings.user.update'),
    ).toHaveLength(0);
    await request(app)
      .put(`${base}/system-settings/users/target`)
      .set('Authorization', 'Bearer admin')
      .send({ revision, roles: ['department.arts_member'], captainTeamIds: [] })
      .expect(200);
    expect((await store.developmentAccess.get(grant.id))?.status).toBe('archived');
    await request(app)
      .post(`${base}/system-settings/notifications`)
      .set('Authorization', 'Bearer admin')
      .send({ requestId: 'unlisted', title: '通知', body: '内容', recipientUids: ['target'] })
      .expect(201);
    await request(app)
      .post(`${base}/system-settings/notifications`)
      .set('Authorization', 'Bearer admin')
      .send({
        requestId: 'external',
        title: '通知',
        body: '内容',
        recipientUids: ['member'],
        link: 'https://external.example',
      })
      .expect(400);
    expect(
      (
        await request(app)
          .get(`${base}/system-settings/notifications`)
          .set('Authorization', 'Bearer admin')
      ).body.data,
    ).toHaveLength(1);
    expect((await store.developmentAccess.get(grant.id))?.status).toBe('archived');
    const inbox = await request(app)
      .get(`${base}/notifications`)
      .set('Authorization', 'Bearer target')
      .expect(200);
    expect(inbox.body.data).toHaveLength(1);
  });
  it('edits organization metadata and business module configuration with revisions and complete audit pages', async () => {
    const { app } = await fixture();
    const previous = await request(app)
      .get(`${base}/system-settings/organizations`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    const input = {
      revision: previous.body.data.revision,
      organizations: [{ id: 'arts_center', name: '文艺新名称', description: '组织说明' }],
      roles: [{ key: 'department.arts_member', name: '文艺组成员' }],
    };
    const changed = await request(app)
      .patch(`${base}/system-settings/organizations`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(200);
    expect(changed.body.data.organizations).toEqual(
      expect.arrayContaining([input.organizations[0]]),
    );
    await request(app)
      .patch(`${base}/system-settings/organizations`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(409);
    await request(app)
      .patch(`${base}/system-settings/organizations`)
      .set('Authorization', 'Bearer admin')
      .send({
        ...input,
        revision: changed.body.data.revision,
        roles: [{ key: 'platform.super_admin', name: '非法' }],
      })
      .expect(400);
    await request(app)
      .patch(`${base}/system-settings/modules`)
      .set('Authorization', 'Bearer admin')
      .send({ moduleId: 'knowledge', enabled: false })
      .expect(200);
    await request(app)
      .patch(`${base}/system-settings/modules`)
      .set('Authorization', 'Bearer admin')
      .send({ moduleId: 'admin', enabled: false })
      .expect(400);
    const audit = await request(app)
      .get(`${base}/system-settings/audit-logs?page=1&pageSize=1`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(audit.body.data).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(audit.body.data.items).toHaveLength(1);
    const leadAudit = await request(app)
      .get(`${base}/admin/audit-logs?action=system_settings.module.update`)
      .set('Authorization', 'Bearer lead')
      .expect(200);
    expect(leadAudit.body.data.items).toHaveLength(0);
  });
  it('retries reward provider failures without producing notices or an audit and rejects invalid bounded currencies', async () => {
    let calls = 0;
    const { app } = await fixture({
      developmentRewardProvider: {
        grant: async () => {
          calls++;
          if (calls === 1) throw new Error('private provider failure');
          return {
            batchId: 123,
            recipientCount: 1,
            electric: 1,
            magnetic: 0,
            totalElectric: 1,
            totalMagnetic: 0,
            replayed: false,
          };
        },
      },
    });
    const input = {
      requestId: 'reward-retry',
      recipientUids: ['member'],
      title: '奖励',
      reason: '活动',
      electric: 1,
      magnetic: 0,
    };
    const failed = await request(app)
      .post(`${base}/system-settings/rewards`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(503);
    expect(JSON.stringify(failed.body)).not.toContain('private provider failure');
    expect(
      (await request(app).get(`${base}/notifications`).set('Authorization', 'Bearer member')).body
        .data,
    ).toHaveLength(0);
    expect(
      (
        await request(app)
          .get(`${base}/system-settings/audit-logs`)
          .set('Authorization', 'Bearer admin')
      ).body.data.total,
    ).toBe(0);
    await request(app)
      .post(`${base}/system-settings/rewards`)
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(201);
    for (const currencies of [
      { electric: 0, magnetic: 0 },
      { electric: -1, magnetic: 0 },
      { electric: 0.5, magnetic: 0 },
      { electric: 1000001, magnetic: 0 },
    ])
      await request(app)
        .post(`${base}/system-settings/rewards`)
        .set('Authorization', 'Bearer admin')
        .send({ ...input, requestId: 'bad', ...currencies })
        .expect(400);
    expect(calls).toBe(2);
  });
  it('keeps global administrator capabilities and qualified lead sports-card maintenance while preserving member and organization-group boundaries', async () => {
    const { app, store } = await fixture();
    await request(app)
      .patch(`${base}/sports/teams`)
      .set('Authorization', 'Bearer admin')
      .send({ id: 'team-basketball', name: '新名称' })
      .expect(200);
    await request(app)
      .patch(`${base}/sports/teams`)
      .set('Authorization', 'Bearer lead')
      .send({ id: 'team-basketball', name: '负责人维护' })
      .expect(403);
    await request(app)
      .patch(`${base}/sports/teams`)
      .set('Authorization', 'Bearer member')
      .send({ id: 'team-basketball', name: '无权修改' })
      .expect(403);
    for (const uid of ['lead', 'member']) {
      const landing = await request(app)
        .get(`${base}/organization-group/workspace`)
        .set('Authorization', `Bearer ${uid}`)
        .expect(200);
      expect(landing.body.data.canManage).toBe(false);
      await request(app)
        .get(`${base}/organization-group/entries`)
        .set('Authorization', `Bearer ${uid}`)
        .expect(403);
    }
    const workspace = await request(app)
      .get(`${base}/organization-group/workspace`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(workspace.body.data.canManage).toBe(true);
    expect((await store.sportsTeams.get('team-basketball'))?.name).not.toBe('负责人维护');
  });
  it('ignores persisted lead business denies as well as grants when the same user explicitly holds business administration', async () => {
    const { app, store } = await fixture();
    await store.roleAssignments.create({
      subjectUid: 'admin',
      roleKey: 'platform.super_admin',
      expiresAt: null,
      status: 'active',
      ownerUid: 'lead',
      scope,
    });
    await store.rolePermissions.create({
      roleKey: 'platform.super_admin',
      action: '*',
      resource: '*',
      effect: 'deny',
      status: 'active',
      ownerUid: 'legacy',
      scope,
    });
    const homepage = await request(app)
      .get(`${base}/organizations/student_union/arts_center/home`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(homepage.body.data.canEdit).toBe(true);
  });
  it('requires explicit platform administration for connector settings even for a real development lead', async () => {
    const { app } = await fixture();
    await request(app)
      .get(`${base}/connectors/jobs`)
      .set('Authorization', 'Bearer lead')
      .expect(403);
    await request(app)
      .get(`${base}/connectors/jobs`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
  });
  it('retains current scoped roles and future captain expiry without reviving unrelated historical assignments', async () => {
    const { app, store } = await fixture();
    const future = new Date(Date.now() + 86400000).toISOString();
    const past = new Date(Date.now() - 86400000).toISOString();
    const grant = {
      subjectUid: 'target',
      roleKey: 'youth_league.freshman.leader' as const,
      ownerUid: 'original',
      status: 'active',
      expiresAt: future,
      scope: { type: 'activity', id: 'scope-a' },
    };
    const active = await store.roleAssignments.create(grant);
    const archived = await store.roleAssignments.create({
      ...grant,
      status: 'archived',
      expiresAt: null,
      scope,
    });
    const expired = await store.roleAssignments.create({
      ...grant,
      expiresAt: past,
      scope: { type: 'activity', id: 'scope-b' },
    });
    const captain = await store.tagAssignments.create({
      subjectUid: 'target',
      tagKey: 'sports.team_captain',
      ownerUid: 'original',
      status: 'active',
      expiresAt: future,
      scope: { type: 'sports_team', id: 'team-basketball' },
    });
    const oldCaptain = await store.tagAssignments.create({
      subjectUid: 'target',
      tagKey: 'sports.team_captain',
      ownerUid: 'original',
      status: 'active',
      expiresAt: past,
      scope: { type: 'sports_team', id: 'team-historical' },
    });
    const before = (
      await request(app)
        .get(`${base}/system-settings/users?query=target`)
        .set('Authorization', 'Bearer admin')
    ).body.data[0];
    const next = await request(app)
      .put(`${base}/system-settings/users/target`)
      .set('Authorization', 'Bearer admin')
      .send({
        revision: before.revision,
        roles: before.roles,
        captainTeamIds: before.captainTeamIds,
      })
      .expect(200);
    for (const row of [active, archived, expired])
      expect(await store.roleAssignments.get(row.id)).toEqual(row);
    for (const row of [captain, oldCaptain])
      expect(await store.tagAssignments.get(row.id)).toEqual(row);
    expect(next.body.data.revision).toBe(before.revision);
    const audit = (await store.auditLogs.list()).find(
      (row) => row.action === 'system_settings.user.update',
    );
    expect(audit?.details).toMatchObject({
      previous: { revision: before.revision, roles: before.roles },
      next: { revision: before.revision, roles: before.roles },
    });
  });
  it.each([false, true])(
    'adds only canonical public role grants when historical scopes exist (canonical row %s)',
    async (canonicalPresent) => {
      const { app, store } = await fixture();
      const past = new Date(Date.now() - 86400000).toISOString();
      const historic = await store.roleAssignments.create({
        subjectUid: 'target',
        roleKey: 'department.arts_member',
        ownerUid: 'original',
        status: 'archived',
        expiresAt: past,
        scope: { type: 'activity', id: 'historical-scope' },
      });
      if (canonicalPresent)
        await store.roleAssignments.create({
          subjectUid: 'target',
          roleKey: 'department.arts_member',
          ownerUid: 'original',
          status: 'archived',
          expiresAt: past,
          scope,
        });
      const before = (
        await request(app)
          .get(`${base}/system-settings/users?query=target`)
          .set('Authorization', 'Bearer admin')
      ).body.data[0];
      await request(app)
        .put(`${base}/system-settings/users/target`)
        .set('Authorization', 'Bearer admin')
        .send({ revision: before.revision, roles: ['department.arts_member'], captainTeamIds: [] })
        .expect(200);
      expect(await store.roleAssignments.get(historic.id)).toEqual(historic);
      const current = (await store.roleAssignments.list({ query: 'target' })).filter(
        (row) => row.roleKey === 'department.arts_member' && row.status === 'active',
      );
      expect(current).toHaveLength(1);
      expect(current[0]).toMatchObject({ scope, expiresAt: null, ownerUid: 'admin' });
    },
  );
  it('rejects a retained checkbox draft after its scoped assignment expires rather than silently creating a permanent public grant', async () => {
    const baseline = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseline);
    try {
      const { app, store } = await fixture();
      const original = await store.roleAssignments.create({
        subjectUid: 'target',
        roleKey: 'department.sports_member',
        ownerUid: 'original',
        status: 'active',
        expiresAt: new Date(baseline + 1000).toISOString(),
        scope: { type: 'activity', id: 'temporary-scope' },
      });
      const before = (
        await request(app)
          .get(`${base}/system-settings/users?query=target`)
          .set('Authorization', 'Bearer admin')
      ).body.data[0];
      clock.mockReturnValue(baseline + 2000);
      await request(app)
        .put(`${base}/system-settings/users/target`)
        .set('Authorization', 'Bearer admin')
        .send({
          revision: before.revision,
          roles: before.roles,
          captainTeamIds: before.captainTeamIds,
        })
        .expect(409);
      expect(await store.roleAssignments.get(original.id)).toEqual(original);
      expect(
        (await store.roleAssignments.list({ query: 'target' })).filter(
          (row) => row.roleKey === 'department.sports_member',
        ),
      ).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
  it('preserves disabled business module configuration through lead and combined-role authentication', async () => {
    const { app, store } = await fixture();
    await request(app)
      .patch(`${base}/system-settings/modules`)
      .set('Authorization', 'Bearer admin')
      .send({ moduleId: 'finance', enabled: false })
      .expect(200);
    const disabled = (await store.modules.list()).find((row) => row.moduleId === 'finance')!;
    await request(app).get(`${base}/me`).set('Authorization', 'Bearer lead').expect(200);
    expect(await store.modules.get(disabled.id)).toEqual(disabled);
    await store.roleAssignments.create({
      subjectUid: 'lead',
      roleKey: 'platform.admin',
      ownerUid: 'admin',
      status: 'active',
      expiresAt: null,
      scope,
    });
    await request(app).get(`${base}/me`).set('Authorization', 'Bearer lead').expect(200);
    expect(await store.modules.get(disabled.id)).toEqual(disabled);
    const metadata = await request(app)
      .get(`${base}/system-settings/modules`)
      .set('Authorization', 'Bearer lead')
      .expect(200);
    expect(metadata.body.data.find((row: { id: string }) => row.id === 'finance').status).toBe(
      'disabled',
    );
  });
  it('does not count inactive administrator subjects as survivors when removing the last effective business role', async () => {
    const { app, store } = await fixture();
    await store.roleAssignments.create({
      subjectUid: 'target',
      roleKey: 'platform.admin',
      ownerUid: 'admin',
      status: 'active',
      expiresAt: null,
      scope,
    });
    const inactive = (await store.subjects.list()).find((row) => row.uid === 'target')!;
    await store.subjects.update(inactive.id, { status: 'inactive' });
    const adminGrant = (await store.developmentAccess.list()).find(
      (row) => row.subjectUid === 'admin',
    )!;
    const users = await request(app)
      .get(`${base}/system-settings/users?query=admin`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    const administrator = users.body.data.find((user: { uid: string }) => user.uid === 'admin');
    await request(app)
      .put(`${base}/system-settings/users/admin`)
      .set('Authorization', 'Bearer admin')
      .send({ revision: administrator.revision, roles: [], captainTeamIds: [] })
      .expect(403);
    expect(await store.developmentAccess.get(adminGrant.id)).toEqual(adminGrant);
    expect(
      (await store.auditLogs.list()).filter(
        (row) => row.action === 'admin.development_access.update',
      ),
    ).toHaveLength(0);
  });
  it('allows read-only administrator-target organization-group preview without granting manager mutation authority', async () => {
    const { app } = await fixture();
    const headers = { Authorization: 'Bearer lead', 'X-Development-Preview-Uid': 'admin' };
    const workspace = await request(app)
      .get(`${base}/organization-group/workspace`)
      .set(headers)
      .expect(200);
    expect(workspace.body.data).toMatchObject({ canManage: true, canGrantManagers: false });
    await request(app).get(`${base}/organization-group/entries`).set(headers).expect(200);
    await request(app).get(`${base}/organization-group/resources`).set(headers).expect(200);
    await request(app)
      .patch(`${base}/organization-group/settings`)
      .set(headers)
      .send({ revision: workspace.body.data.revision })
      .expect(403);
  });
  it('publishes persisted organization and role metadata in bootstrap identity sections', async () => {
    const { app } = await fixture();
    await request(app)
      .patch(`${base}/system-settings/organizations`)
      .set('Authorization', 'Bearer admin')
      .send({
        revision: 0,
        organizations: [{ id: 'arts_center', name: '新文艺组织', description: '' }],
        roles: [{ key: 'department.arts_member', name: '艺术协调员' }],
      })
      .expect(200);
    const boot = await request(app)
      .get(`${base}/system-settings`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    const group = boot.body.data.identitySections
      .find((section: { id: string }) => section.id === 'student_union')
      .groups.find((group: { id: string }) => group.id === 'student_union.arts_center');
    expect(group.label).toBe('新文艺组织');
    expect(
      group.options.find(
        (option: { roleKey: string }) => option.roleKey === 'department.arts_member',
      ).label,
    ).toBe('艺术协调员');
  });
  it('completes administrator audit intents for successful real DELETE routes returning no JSON content', async () => {
    const { app, store } = await fixture();
    const created = await request(app)
      .post(`${base}/sports/matches`)
      .set('Authorization', 'Bearer admin')
      .send({
        title: '测试赛',
        startsAt: '2026-10-20T05:00:00.000Z',
        endsAt: '2026-10-20T07:00:00.000Z',
        location: '体育馆',
      })
      .expect(201);
    await request(app)
      .delete(`${base}/sports/matches/${created.body.data.id}`)
      .set('Authorization', 'Bearer admin')
      .expect(204);
    await new Promise((resolve) => setImmediate(resolve));
    const audit = (await store.auditLogs.list()).find(
      (row) =>
        row.action === 'business.admin_override' &&
        (row.details.previous as { method: string })?.method === 'DELETE',
    );
    expect(audit).toMatchObject({
      status: 'active',
      details: { next: { status: 204, outcome: 'completed' } },
    });
  });
  it('requires trusted original lead access for reserved main-mode APIs even when a member retains the reserved role', async () => {
    const { app, store } = await fixture();
    await store.roleAssignments.create({
      subjectUid: 'member',
      roleKey: 'platform.super_admin',
      ownerUid: 'legacy',
      status: 'active',
      expiresAt: null,
      scope,
    });
    await store.roleAssignments.create({
      subjectUid: 'member',
      roleKey: 'platform.admin',
      ownerUid: 'admin',
      status: 'active',
      expiresAt: null,
      scope,
    });
    const identity = await request(app)
      .get(`${base}/me`)
      .set('Authorization', 'Bearer member')
      .expect(200);
    expect(identity.body.data).toMatchObject({
      developmentAccess: 'member',
      viewer: { canManageDevelopment: false },
    });
    expect(identity.body.data.roles).toContain('platform.super_admin');
    for (const endpoint of ['development-users', 'audit-logs', 'system-status', 'subjects'])
      await request(app)
        .get(`${base}/admin/${endpoint}`)
        .set('Authorization', 'Bearer member')
        .expect(403);
    const grant = (await store.developmentAccess.list()).find(
      (row) => row.subjectUid === 'target',
    )!;
    await request(app)
      .put(`${base}/admin/development-users/target`)
      .set('Authorization', 'Bearer member')
      .send({ accessLevel: 'lead' })
      .expect(403);
    expect(await store.developmentAccess.get(grant.id)).toEqual(grant);
    expect(
      (await store.auditLogs.list()).filter(
        (row) => row.action === 'admin.development_access.update',
      ),
    ).toHaveLength(0);
  });
  it('rejects reserved lead grants and removal through retained legacy identity routes while keeping ordinary grants usable', async () => {
    const { app, store } = await fixture();
    await store.roleAssignments.create({
      subjectUid: 'lead',
      roleKey: 'platform.admin',
      ownerUid: 'admin',
      status: 'active',
      expiresAt: null,
      scope,
    });
    await request(app)
      .post(`${base}/admin/role-assignments`)
      .set('Authorization', 'Bearer lead')
      .send({ subjectUid: 'target', roleKey: 'platform.super_admin' })
      .expect(400);
    expect(
      (await store.roleAssignments.list({ query: 'target' })).filter(
        (row) => row.roleKey === 'platform.super_admin',
      ),
    ).toHaveLength(0);
    expect(
      (await store.auditLogs.list()).filter((row) => row.action === 'admin.role_assignment.grant'),
    ).toHaveLength(0);
    await request(app)
      .post(`${base}/admin/role-assignments`)
      .set('Authorization', 'Bearer lead')
      .send({ subjectUid: 'target', roleKey: 'department.sports_member', scope })
      .expect(201);
    expect(
      (await store.roleAssignments.list({ query: 'target' })).filter(
        (row) => row.roleKey === 'department.sports_member',
      ),
    ).toHaveLength(1);
    const demo = createApp({ store: createMemoryStore(), authMode: 'demo' });
    await request(demo)
      .get(`${base}/admin/system-status`)
      .set('X-Demo-User', 'demo-admin')
      .expect(200);
  });
  it('rejects legacy reserved lead removal even when another qualified lead survives', async () => {
    const { app, store } = await fixture();
    await store.roleAssignments.create({
      subjectUid: 'lead',
      roleKey: 'platform.admin',
      ownerUid: 'admin',
      status: 'active',
      expiresAt: null,
      scope,
    });
    const targetGrant = (await store.developmentAccess.list()).find(
      (row) => row.subjectUid === 'target',
    )!;
    await store.developmentAccess.update(targetGrant.id, { accessLevel: 'lead' });
    const reserved = await store.roleAssignments.create({
      subjectUid: 'target',
      roleKey: 'platform.super_admin',
      ownerUid: 'lead',
      status: 'active',
      expiresAt: null,
      scope,
    });
    await request(app)
      .delete(`${base}/admin/role-assignments/${reserved.id}`)
      .set('Authorization', 'Bearer lead')
      .expect(409);
    expect(await store.roleAssignments.get(reserved.id)).toEqual(reserved);
    expect(
      (await store.auditLogs.list()).filter((row) => row.action === 'admin.role_assignment.revoke'),
    ).toHaveLength(0);
  });
});
