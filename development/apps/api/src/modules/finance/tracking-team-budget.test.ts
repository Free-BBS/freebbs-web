import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  financeBudgetPoolCode,
  financeClaimChecklist,
  type FinanceClaimInput,
  type RoleKey,
  type ScopeRef,
} from '@freebbs-development/contracts';
import type { AuthorizationContext } from '../../core/authorization/policy.js';
import { DEFAULT_FINANCE_DEPARTMENTS } from './default-departments.js';
import { createFinanceTrackingRouter } from './tracking-router.js';
import { FinanceTrackingService } from './tracking-service.js';

const freshman = 'youth_league.freshman';
const practice = 'youth_league.practice';
const common = 'youth_league.common';
const freshmanPost = [
  'youth_league.freshman.deputy_secretary',
  { type: 'department', id: freshman },
] as const;
const officerPost = ['youth_league.finance', { type: 'organization', id: 'youth_league' }] as const;

function user(uid: string, ...posts: (readonly [RoleKey, ScopeRef])[]): AuthorizationContext {
  return {
    uid,
    displayName: uid,
    avatarUrl: null,
    baseRole: 'student',
    roles: posts.map(([role]) => role),
    tags: [],
    roleScopes: posts.map(([roleKey, scope]) => ({
      subjectUid: uid,
      roleKey,
      scope,
      expiresAt: null,
    })),
  };
}
const reviewer = user('reviewer', ['counselor.youth_league', { type: 'public', id: '*' }]);
const dual = user('dual', freshmanPost, officerPost);
const peer = user('peer', ['youth_league.freshman.leader', { type: 'department', id: freshman }]);
const practiceHead = user('practice', [
  'youth_league.practice.leader',
  { type: 'department', id: practice },
]);

let service: FinanceTrackingService;
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'finance-team-budget-'));
  service = new FinanceTrackingService({
    directory,
    defaultDepartments: [
      ...DEFAULT_FINANCE_DEPARTMENTS,
      { id: 'sports_team.test', name: '测试代表队', portId: 'sports', teamId: 'test' },
    ],
  });
});
afterEach(() => rm(directory, { recursive: true, force: true }));

async function project(departmentId: string, code: string) {
  const data = await service.createProject(reviewer, code, {
    year: '2026-2027',
    departmentId,
    code,
    name: code,
    reimbursementCents: 100000,
    directPaymentCents: 20000,
    notes: '',
  });
  return data.projects.find(
    (p) => p.departmentId === departmentId && p.code === financeBudgetPoolCode(code),
  )!.id;
}
function invoice(projectId: string, teamApplicantDepartmentId?: string): FinanceClaimInput {
  return {
    projectId,
    teamApplicantDepartmentId,
    kind: 'reimbursement',
    items: [],
    amountCents: 30000,
    invoiceLines: [{ category: 'activity_materials', amountCents: 30000, repeatCount: 1 }],
    checklist: financeClaimChecklist({ kind: 'reimbursement' }).map(({ key }) => key),
    payeeName: '测试收款人',
    payeeStudentId: 'TEST-1',
    materials: [],
    externalReference: '',
    externalSubmittedAt: '',
    notes: '',
  };
}

describe('department applications against shared team-building budgets', () => {
  it.each([
    [freshman, freshmanPost[0], common, '2-8'],
    ['student_union.arts_center', 'department.arts_director', 'student_union.common', '3-5'],
    ['student_union.arts_center', 'domain.arts_lead', 'student_union.common', '3-5'],
    ['student_union.sports_center', 'department.sports_director', 'student_union.common', '3-5'],
    [
      'science_association.software',
      'science_association.software.minister',
      'science_association.common',
      '4-6',
    ],
    ['media_center.creative', 'media_center.creative.minister', 'media_center.common', '5-4'],
  ] as const)(
    'accepts %s through the HTTP form while charging only its organization',
    async (id, role, budget, section) => {
      const head = user(id, [role, { type: 'department', id }]);
      const projectId = await project(budget, section + '-1');
      await project(budget, 'OTHER');
      const data = await service.read(head);
      expect(data.projects).toMatchObject([{ code: section, teamApplicantDepartmentIds: [id] }]);
      expect(data.officerPortIds).toEqual([]);
      expect(data.reimbursementDepartmentIds).not.toContain(budget);
      expect(data.submittableDepartmentIds).not.toContain(budget);
      const app = express();
      app.use(
        express.json(),
        createFinanceTrackingRouter({
          directory,
          authenticate: async () => ({ status: 200, user: head }),
        }),
      );
      const response = await request(app)
        .post('/claims')
        .send({
          requestId: 'team',
          ...invoice(projectId, id),
        })
        .expect(201);
      const draft = response.body.data.claims[0];
      expect(draft).toMatchObject({
        departmentId: budget,
        teamApplicantDepartmentId: id,
        canEdit: true,
      });
      const updated = await request(app)
        .put('/claims/' + draft.id)
        .send({
          revision: 1,
          ...invoice(projectId, id),
        })
        .expect(200);
      expect(updated.body.data.claims[0].teamApplicantDepartmentId).toBe(id);
      const submitted = await service.act(head, draft.id, 2, 'submit');
      expect(submitted.projects[0].reimbursement.remainingCents).toBe(70000);
    },
  );

  it('keeps ordinary spending separate and invalidates a checklist when a dual-role filer changes the applicant', async () => {
    const pool = await project(common, '2-8');
    const own = await project(freshman, '2-2-1');
    const draft = (await service.createClaim(dual, 'ordinary', invoice(own))).claims[0];
    await service.act(dual, draft.id, 1, 'submit');
    const shared = (await service.createClaim(dual, 'club', invoice(pool, freshman))).claims[1];
    const input = invoice(pool, practice);
    const edited = await service.updateClaim(dual, shared.id, 1, input);
    expect(edited.claims[1]).toMatchObject({ teamApplicantDepartmentId: practice, checklist: [] });
    await service.updateClaim(dual, shared.id, 2, input);
    const result = await service.act(dual, shared.id, 3, 'submit');
    expect(result.projects.map((p) => p.reimbursement.remainingCents)).toEqual([70000, 70000]);
    expect((await service.read(peer)).claims).toMatchObject([
      { id: draft.id, departmentId: freshman },
    ]);
    expect((await service.read(practiceHead)).claims).toMatchObject([
      { id: shared.id, departmentId: common, teamApplicantDepartmentId: practice },
    ]);
    expect((await service.read(reviewer)).officerPortIds).toEqual([]);
  });

  it('preserves both appointments, isolates other departments and counts a resubmission once', async () => {
    const pool = await project(common, '2-8-1');
    await project(common, '2-8-2');
    await project(freshman, '2-2-1');
    const input = invoice(pool, freshman);
    const draft = (await service.createClaim(dual, 'freshman-team', input)).claims[0];
    expect((await service.read(peer)).claims).toHaveLength(0);
    const submitted = await service.act(dual, draft.id, 1, 'submit');
    expect(submitted.officerPortIds).toEqual(['youth_league']);
    expect(submitted.submittableDepartmentIds).toEqual([freshman]);
    expect(submitted.canManageBudget).toBe(false);
    expect(submitted.projects.find((p) => p.id === pool)?.teamApplicantDepartmentIds).toEqual(
      expect.arrayContaining([freshman, practice, common]),
    );
    expect((await service.read(peer)).claims).toMatchObject([{ id: draft.id, canEdit: false }]);
    expect((await service.read(practiceHead)).claims).toHaveLength(0);
    await expect(service.act(dual, draft.id, 2, 'approve')).rejects.toMatchObject({ status: 403 });
    const returned = await service.act(reviewer, draft.id, 2, 'return', '请补充材料');
    expect(returned.projects.find((p) => p.id === pool)?.reimbursement.remainingCents).toBe(200000);
    await service.updateClaim(dual, draft.id, 3, { ...input, notes: '已补充' });
    await service.act(dual, draft.id, 4, 'submit');
    await service.act(reviewer, draft.id, 5, 'approve');
    await expect(service.act(dual, draft.id, 6, 'record_school_submission')).rejects.toMatchObject({
      status: 403,
    });
    await service.act(reviewer, draft.id, 6, 'record_school_submission');
    await expect(service.act(peer, draft.id, 7, 'confirm_received')).rejects.toMatchObject({
      status: 403,
    });
    const other = (
      await service.createClaim(practiceHead, 'practice-team', invoice(pool, practice))
    ).claims[0];
    expect((await service.read(dual)).claims.map((c) => c.id)).toEqual([draft.id]);
    await service.act(practiceHead, other.id, 1, 'submit');
    const both = await service.read(dual);
    expect(both.claims.map((c) => c.id)).toEqual([draft.id, other.id]);
    expect(both.claims[1].allowedActions).toEqual([]);
    expect(both.projects.filter((p) => p.id === pool)).toMatchObject([
      {
        reimbursement: {
          departmentReviewCents: 30000,
          schoolReviewCents: 30000,
          remainingCents: 140000,
        },
      },
    ]);
    expect(
      both.projects.find((p) => p.departmentId === freshman)?.reimbursement.remainingCents,
    ).toBe(100000);
    for (const former of [
      user(dual.uid, freshmanPost),
      {
        ...dual,
        roleScopes: dual.roleScopes!.map((s) =>
          s.roleKey === officerPost[0] ? { ...s, expiresAt: '2020-01-01T00:00:00Z' } : s,
        ),
      },
    ]) {
      const data = await service.read(former);
      expect(data.officerPortIds).toEqual([]);
      expect(data.claims).toMatchObject([{ id: draft.id, allowedActions: ['confirm_received'] }]);
      expect(data.projects.find((p) => p.id === pool)?.reimbursement.remainingCents).toBe(140000);
      await expect(service.act(former, other.id, 2, 'approve')).rejects.toMatchObject({
        status: 404,
      });
    }
    const paid = await service.act(dual, draft.id, 7, 'confirm_received');
    expect(paid.projects.find((p) => p.id === pool)?.reimbursement).toMatchObject({
      receivedCents: 30000,
      schoolReviewCents: 0,
      remainingCents: 140000,
    });
  });

  it('lets arts see the union balance after both a department event and a unified event, without disclosing the latter', async () => {
    const arts = 'student_union.arts_center';
    const fund = 'student_union.common';
    const artsHead = user('arts-head', [
      'domain.arts_lead',
      { type: 'social_organization', id: 'arts_center' },
    ]);
    const union = user('president', [
      'student_union.executive_president',
      { type: 'public', id: '*' },
    ]);
    const handler = user('handler', ['student_union.finance', { type: 'public', id: '*' }]);
    const pool = await project(fund, '3-5-1');
    const budget = (await service.read(reviewer)).projects[0];
    await service.updateProject(reviewer, pool, budget.revision, {
      year: budget.year,
      departmentId: fund,
      code: '3-5-1',
      name: '部门文化衫',
      reimbursementCents: 1200000,
      directPaymentCents: 0,
      notes: 'internal note',
    });
    await project(arts, '3-2-1');
    await project('student_union.liaison_center', '3-1-6');
    const filed = async (actor: AuthorizationContext, amountCents: number, department?: string) => {
      const input = invoice(pool, department);
      input.invoiceLines![0].amountCents = amountCents;
      input.checklist = financeClaimChecklist(input).map((item) => item.key);
      const draft = (await service.createClaim(actor, actor.uid, input)).claims.at(-1)!;
      await service.act(actor, draft.id, 1, 'submit');
      return draft.id;
    };
    const id = await filed(artsHead, 150000, arts);
    await service.act(reviewer, id, 2, 'approve');
    await service.act(reviewer, id, 3, 'record_school_submission');
    await service.act(artsHead, id, 4, 'confirm_received');
    const unifiedId = await filed(union, 400000);
    const result = await service.read(artsHead);
    expect(result.projects).toHaveLength(2);
    expect(result.projects.find((p) => p.departmentId === arts)?.reimbursement.remainingCents).toBe(
      100000,
    );
    expect(result.projects.find((p) => p.id === pool)).toMatchObject({
      notes: '',
      teamApplicantDepartmentIds: [arts],
      reimbursement: {
        allocatedCents: 1200000,
        departmentReviewCents: 400000,
        receivedCents: 150000,
        remainingCents: 650000,
      },
    });
    expect(result.claims.map((c) => c.id)).toEqual([id]);
    expect((await service.read(handler)).claims.map((c) => c.id)).toEqual([id, unifiedId]);
    expect(
      (await service.read(user('member', ['department.arts_member', { type: 'public', id: '*' }])))
        .projects,
    ).toEqual([]);
    await expect(service.createClaim(artsHead, 'unified', invoice(pool))).rejects.toMatchObject({
      status: 403,
    });
  });

  it('does not turn a shared balance into permission for another department, organization, project or channel', async () => {
    const pool = await project(common, '2-8-1');
    const unrelated = await project(common, '2-80-1');
    const union = await project('student_union.common', '3-5-3');
    const own = await project(freshman, '2-2-1');
    const member = user('member', [
      'youth_league.freshman.member',
      { type: 'department', id: freshman },
    ]);
    const captain = user('captain');
    captain.tags = [{ key: 'sports.team_captain', scope: { type: 'sports_team', id: 'test' } }];
    for (const denied of [member, captain]) {
      expect((await service.read(denied)).projects).toHaveLength(0);
    }
    await expect(
      service.createClaim(member, 'member', invoice(pool, freshman)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.createClaim(captain, 'team', invoice(union, 'sports_team.test')),
    ).rejects.toMatchObject({ status: 403 });
    for (const invalid of [
      invoice(pool, practice),
      invoice(union, freshman),
      invoice(unrelated, freshman),
      invoice(own, practice),
      {
        ...invoice(pool, freshman),
        kind: 'direct_payment' as const,
        directPayment: { hourlyRateCents: 5000, workContent: '测试', proofFileIds: [] },
      },
    ]) {
      await expect(service.createClaim(peer, 'invalid', invalid)).rejects.toMatchObject({
        status: expect.toBeOneOf([400, 403]),
      });
    }
    expect((await service.read(reviewer)).claims).toHaveLength(0);
    const claim = (await service.createClaim(peer, 'valid', invoice(pool, freshman))).claims[0];
    await expect(
      service.updateClaim(peer, claim.id, 1, invoice(pool, practice)),
    ).rejects.toMatchObject({ status: 403 });
    const changed = await service.updateClaim(peer, claim.id, 1, invoice(own));
    expect(changed.claims[0].teamApplicantDepartmentId).toBeUndefined();
    expect(changed.claims[0].checklist).toEqual([]);
    await expect(service.act(peer, claim.id, 2, 'submit')).rejects.toMatchObject({
      code: 'finance_checklist_incomplete',
    });
  });
});
