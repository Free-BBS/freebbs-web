import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEPARTMENT_DIRECTORY,
  DEVELOPMENT_IDENTITY_BY_ROLE,
  financeClaimChecklist,
  financeWorkPortRoleScope,
  type FinanceClaimInput,
  type RoleKey,
  type ScopeRef,
} from '@freebbs-development/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { createMemoryStore } from '../../core/database/memory-store.js';
import type { AuthorizationContext } from '../../core/authorization/policy.js';
import { DEFAULT_FINANCE_DEPARTMENTS } from './default-departments.js';
import { FinanceTrackingService } from './tracking-service.js';

const globalScope = { type: 'public', id: '*' } as const;
const directories: string[] = [];
let service: FinanceTrackingService;

beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-entry-matrix-'));
  directories.push(directory);
  service = new FinanceTrackingService({
    directory,
    defaultDepartments: DEFAULT_FINANCE_DEPARTMENTS,
  });
});
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function actor(roleKey?: RoleKey, scope: ScopeRef = globalScope): AuthorizationContext {
  const uid = `entry-${roleKey ?? 'student'}`;
  return {
    uid,
    displayName: uid,
    avatarUrl: null,
    baseRole: 'student',
    roles: roleKey ? [roleKey] : [],
    tags: [],
    roleScopes: roleKey ? [{ subjectUid: uid, roleKey, scope, expiresAt: null }] : [],
  };
}

const departmentCases = DEPARTMENT_DIRECTORY.flatMap((department) => {
  const departmentId = department.id === 'tms.position' ? 'youth_league.tms' : department.id;
  return department.roleKeys.map((roleKey) => ({
    departmentId,
    roleKey,
    allowed: !['部员', '组员', '学员', '会员'].includes(
      DEVELOPMENT_IDENTITY_BY_ROLE.get(roleKey)!.label,
    ),
  }));
});

describe('finance navigation eligibility', () => {
  it.each(departmentCases)(
    '$departmentId $roleKey has finance entry = $allowed',
    async ({ departmentId, roleKey, allowed }) => {
      const user = actor(roleKey, { type: 'department', id: departmentId });
      expect((await service.access(user)).canAccess).toBe(allowed);
      const payload = await service.read(user);
      expect(payload.departments.some(({ id }) => id === departmentId)).toBe(allowed);
      expect(payload.reimbursementDepartmentIds?.includes(departmentId)).toBe(allowed);
      expect(payload.canManageBudget).toBe(false);
      expect(payload.reimbursementDepartmentIds?.slice().sort()).toEqual(
        payload.departments.map(({ id }) => id).sort(),
      );
      if (!allowed) {
        expect(payload.departments).toEqual([]);
        expect(payload.projects).toEqual([]);
        expect(payload.claims).toEqual([]);
        expect(payload.settings).toBeNull();
      }
    },
  );

  it.each([
    ['youth_league.finance', 'youth_league'],
    ['student_union.finance', 'student_union'],
    ['science_association.office.vice_chair', 'science_association'],
    ['media_center.finance', 'media_center'],
    ['sports.finance', 'sports'],
    ['bbs.finance', 'bbs'],
    ['student_union.executive_president', 'student_union'],
    ['student_union.presidium', 'student_union'],
    ['science_association.chair', 'science_association'],
    ['media_center.director', 'media_center'],
    ['bbs.lead', 'bbs'],
  ] as const)(
    'admits %s to its work port without making it a reviewer',
    async (roleKey, portId) => {
      const user = actor(roleKey, financeWorkPortRoleScope(roleKey) ?? globalScope);
      expect((await service.access(user)).canAccess).toBe(true);
      const payload = await service.read(user);
      expect(payload.departments.length).toBeGreaterThan(0);
      expect(payload.canManageBudget).toBe(false);
      expect(payload.reimbursementDepartmentIds?.slice().sort()).toEqual(
        payload.departments.map(({ id }) => id).sort(),
      );
      expect(
        payload.departments.every((department) =>
          department.id === 'student_union.sports_center'
            ? portId === 'student_union' || portId === 'sports'
            : department.portId === portId,
        ),
      ).toBe(true);
    },
  );

  it.each([
    'counselor.youth_league_secretary',
    'counselor.youth_league',
    'counselor.practice',
    'counselor.innovation',
    'counselor.student_development',
  ] as const)('admits the responsible counselor %s', async (roleKey) => {
    expect((await service.access(actor(roleKey))).canAccess).toBe(true);
  });

  it('admits root but not ordinary students, platform-only admins, or untrusted role labels', async () => {
    expect((await service.access({ ...actor(), rootAdmin: true })).canAccess).toBe(true);
    for (const user of [
      actor(),
      { ...actor('platform.admin'), businessAdmin: true },
      actor('platform.learning_admin'),
      { ...actor('department.arts_director'), roleScopes: [] },
      actor('department.arts_director', { type: 'department', id: 'youth_league.research' }),
    ])
      expect((await service.access(user)).canAccess).toBe(false);
  });

  it('limits captains to a current concrete team and preserves the deployment pilot gate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'finance-entry-team-'));
    directories.push(directory);
    const teamService = new FinanceTrackingService({
      directory,
      defaultDepartments: [
        { id: 'sports.team-a', name: '代表队甲', portId: 'sports', teamId: 'team-a' },
        { id: 'sports.team-b', name: '代表队乙', portId: 'sports', teamId: 'team-b' },
      ],
    });
    const captain: AuthorizationContext = {
      ...actor(),
      tags: [{ key: 'sports.team_captain', scope: { type: 'sports_team', id: 'team-a' } }],
    };
    expect((await teamService.access(captain)).canAccess).toBe(true);
    expect((await teamService.read(captain)).departments.map(({ id }) => id)).toEqual([
      'sports.team-a',
    ]);
    expect(
      (
        await teamService.access({
          ...captain,
          tags: [{ ...captain.tags[0]!, expiresAt: '2000-01-01T00:00:00Z' }],
        })
      ).canAccess,
    ).toBe(false);
    const pilot = new FinanceTrackingService({ directory, pilotUids: ['designated-pilot'] });
    expect((await pilot.access({ ...actor(), rootAdmin: true })).canAccess).toBe(false);
  });
});

it('re-evaluates granting, expiry and revocation against current shared appointments on each HTTP request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-entry-main-auth-'));
  directories.push(directory);
  const store = createMemoryStore();
  const identity = actor('department.arts_director');
  const app = createApp({
    environment: { NODE_ENV: 'test', AUTH_MODE: 'main' },
    store,
    financeDirectory: directory,
    // Provider role labels are deliberately present; only the shared appointment should confer access.
    authClient: { introspect: async () => identity },
  });
  const base = '/api/development/v1/finance/tracking';
  const access = async (expected: boolean) => {
    const response = await request(app)
      .get(`${base}/access`)
      .set('Authorization', 'Bearer entry-test')
      .expect(200);
    expect(response.body.data.canAccess).toBe(expected);
    expect(response.headers['cache-control']).toBe('private, no-store');
    if (!expected) {
      const hidden = await request(app)
        .get(base)
        .set('Authorization', 'Bearer entry-test')
        .expect(200);
      expect(hidden.body.data).toMatchObject({
        departments: [],
        projects: [],
        claims: [],
        settings: null,
      });
    }
  };
  await access(false);
  const appointment = await store.roleAssignments.create({
    subjectUid: identity.uid,
    roleKey: 'department.arts_director',
    scope: { type: 'department', id: 'student_union.arts_center' },
    expiresAt: null,
    status: 'active',
    ownerUid: 'entry-administrator',
  });
  await access(true);
  await store.roleAssignments.update(appointment.id, { expiresAt: '2000-01-01T00:00:00Z' });
  await access(false);
  await store.roleAssignments.update(appointment.id, { expiresAt: null });
  await access(true);
  await store.roleAssignments.update(appointment.id, { status: 'inactive' });
  await access(false);
});

const trackingBase = '/api/development/v1/finance/tracking';
async function reimbursementFixture(
  roleKey: RoleKey = 'science_association.chair',
  scope: ScopeRef = globalScope,
) {
  const directory = await mkdtemp(join(tmpdir(), 'finance-reimbursement-entry-'));
  directories.push(directory);
  const departments = DEFAULT_FINANCE_DEPARTMENTS.filter(({ id }) =>
    [
      'science_association.software',
      'science_association.hardware',
      'youth_league.practice',
    ].includes(id),
  );
  const seeded = new FinanceTrackingService({ directory, defaultDepartments: departments });
  const chief = { ...actor(), uid: 'entry-seed-root', rootAdmin: true };
  const projects: Record<string, string> = {};
  for (const [index, department] of departments.entries()) {
    const data = await seeded.createProject(chief, `entry-project-${index}`, {
      year: '2026-2027',
      departmentId: department.id,
      code: `ENTRY-${index}`,
      name: '合成权限测试项目',
      reimbursementCents: 100000,
      directPaymentCents: 100000,
      notes: '',
    });
    projects[department.id] = data.projects.find(
      (project) => project.departmentId === department.id,
    )!.id;
  }
  const identity = actor(roleKey, scope);
  const store = createMemoryStore();
  const appointment = await store.roleAssignments.create({
    subjectUid: identity.uid,
    roleKey,
    scope,
    expiresAt: null,
    status: 'active',
    ownerUid: chief.uid,
  });
  const app = createApp({
    environment: { NODE_ENV: 'test', AUTH_MODE: 'main' },
    store,
    financeDirectory: directory,
    authClient: { introspect: async () => identity },
  });
  return { app, store, appointment, projects, uid: identity.uid };
}
function reimbursementInput(projectId: string): FinanceClaimInput {
  const input: FinanceClaimInput = {
    projectId,
    kind: 'reimbursement',
    amountCents: 1000,
    items: [],
    payeeName: '合成收款人',
    payeeStudentId: 'SYNTHETIC-001',
    materials: [],
    externalReference: '',
    externalSubmittedAt: '',
    notes: '',
    invoiceLines: [{ category: 'activity_materials', amountCents: 1000, repeatCount: 1 }],
  };
  input.checklist = financeClaimChecklist(input).map(({ key }) => key);
  return input;
}

it('lets a science chair create, edit and submit authorized reimbursements without gaining payroll or approval rights', async () => {
  const { app, projects, uid } = await reimbursementFixture();
  const auth = { Authorization: 'Bearer reimbursement-holder' };
  const data = (await request(app).get(trackingBase).set(auth).expect(200)).body.data;
  expect(data.reimbursementDepartmentIds.slice().sort()).toEqual([
    'science_association.hardware',
    'science_association.software',
  ]);
  expect(data.submittableDepartmentIds).toEqual([]);
  expect(data.canManageBudget).toBe(false);
  const input = reimbursementInput(projects['science_association.software']);
  const created = await request(app)
    .post(`${trackingBase}/claims`)
    .set(auth)
    .send({ requestId: 'chair-reimbursement', ...input })
    .expect(201);
  const claim = created.body.data.claims.find(
    (row: { submitterUid: string }) => row.submitterUid === uid,
  );
  expect(claim).toMatchObject({ kind: 'reimbursement', status: 'draft', canEdit: true });
  const editedInput = { ...input, notes: '按本岗位正常补充报销说明' };
  const edited = await request(app)
    .put(`${trackingBase}/claims/${claim.id}`)
    .set(auth)
    .send({ revision: claim.revision, ...editedInput })
    .expect(200);
  const current = edited.body.data.claims.find((row: { id: string }) => row.id === claim.id);
  expect(current.notes).toBe(editedInput.notes);
  const payroll = {
    ...input,
    kind: 'direct_payment',
    invoiceLines: undefined,
    directPayment: { hourlyRateCents: 1000, workContent: '合成工作内容', proofFileIds: [] },
  };
  await request(app)
    .post(`${trackingBase}/claims`)
    .set(auth)
    .send({ requestId: 'chair-payroll-denied', ...payroll })
    .expect(403);
  await request(app)
    .put(`${trackingBase}/claims/${claim.id}`)
    .set(auth)
    .send({ revision: current.revision, ...payroll })
    .expect(403);
  await request(app)
    .post(`${trackingBase}/claims`)
    .set(auth)
    .send({
      requestId: 'chair-foreign-denied',
      ...reimbursementInput(projects['youth_league.practice']),
    })
    .expect(403);
  const submitted = await request(app)
    .post(`${trackingBase}/claims/${claim.id}/actions`)
    .set(auth)
    .send({ revision: current.revision, action: 'submit' })
    .expect(200);
  const pending = submitted.body.data.claims.find((row: { id: string }) => row.id === claim.id);
  expect(pending).toMatchObject({
    kind: 'reimbursement',
    status: 'department_review',
    canEdit: false,
  });
  expect(pending.allowedActions).not.toContain('approve');
  for (const action of ['approve', 'record_school_submission'])
    await request(app)
      .post(`${trackingBase}/claims/${claim.id}/actions`)
      .set(auth)
      .send({ revision: pending.revision, action })
      .expect(403);
});

it('limits a department appointment to that reimbursement department and revalidates expiry before edits and submission', async () => {
  const { app, store, appointment, projects } = await reimbursementFixture(
    'science_association.software.minister',
    { type: 'department', id: 'science_association.software' },
  );
  const auth = { Authorization: 'Bearer scoped-reimbursement-holder' };
  const data = (await request(app).get(trackingBase).set(auth).expect(200)).body.data;
  expect(data.reimbursementDepartmentIds).toEqual(['science_association.software']);
  const input = reimbursementInput(projects['science_association.software']);
  const created = await request(app)
    .post(`${trackingBase}/claims`)
    .set(auth)
    .send({ requestId: 'scoped-department-reimbursement', ...input })
    .expect(201);
  const claim = created.body.data.claims[0];
  for (const departmentId of ['science_association.hardware', 'youth_league.practice'])
    await request(app)
      .post(`${trackingBase}/claims`)
      .set(auth)
      .send({ requestId: `outside-${departmentId}`, ...reimbursementInput(projects[departmentId]) })
      .expect(403);
  await store.roleAssignments.update(appointment.id, { expiresAt: '2000-01-01T00:00:00Z' });
  await request(app)
    .put(`${trackingBase}/claims/${claim.id}`)
    .set(auth)
    .send({ revision: claim.revision, ...input, notes: '过期岗位不能修改' })
    .expect(404);
  await request(app)
    .post(`${trackingBase}/claims/${claim.id}/actions`)
    .set(auth)
    .send({ revision: claim.revision, action: 'submit' })
    .expect(404);
  const revoked = (await request(app).get(trackingBase).set(auth).expect(200)).body.data;
  expect(revoked.reimbursementDepartmentIds).toEqual([]);
  expect(revoked.submittableDepartmentIds).toEqual([]);
});

it('keeps an ordinary science department member out of reimbursement and payroll authoring', async () => {
  const { app, projects } = await reimbursementFixture('science_association.software.member');
  const auth = { Authorization: 'Bearer ordinary-department-member' };
  const data = (await request(app).get(trackingBase).set(auth).expect(200)).body.data;
  expect(data.reimbursementDepartmentIds).toEqual([]);
  expect(data.submittableDepartmentIds).toEqual([]);
  await request(app)
    .post(`${trackingBase}/claims`)
    .set(auth)
    .send({
      requestId: 'member-reimbursement-denied',
      ...reimbursementInput(projects['science_association.software']),
    })
    .expect(403);
});
