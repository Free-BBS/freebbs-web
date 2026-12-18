import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  FinanceBudgetSummary,
  FinanceClaimView,
  FinanceTrackingPayload,
} from '@freebbs-development/contracts';
import type { ApiClient } from '../../core/api/client.js';
import {
  FinanceClaimEditor,
  financeClaimInputOf,
  financeClaimTitle,
} from './FinanceClaimEditor.js';
import { FinanceWorkflowEditor } from './FinanceWorkflowEditor.js';

const balance = {
  allocatedCents: 100000,
  remainingCents: 0,
  departmentReviewCents: 100000,
  schoolReviewCents: 0,
  receivedCents: 0,
  overBudget: false,
};
const project: FinanceBudgetSummary = {
  id: 'pool',
  year: '2026-2027',
  departmentId: 'arts',
  code: '5-3-1',
  name: '活动物资',
  reimbursementCents: 100000,
  directPaymentCents: 0,
  notes: '',
  revision: 1,
  updatedAt: '2026-11-04T00:00:00Z',
  reimbursement: balance,
  directPayment: { ...balance, allocatedCents: 0, remainingCents: 0, departmentReviewCents: 0 },
};
function fixture(): FinanceTrackingPayload {
  return {
    configured: true,
    canManageBudget: false,
    ownerUid: null,
    departments: [{ id: 'arts', name: '文艺中心', portId: 'student_union' }],
    submittableDepartmentIds: ['arts'],
    projects: [
      project,
      {
        ...project,
        id: 'direct-only',
        code: '5-3-3',
        name: '酬金',
        reimbursementCents: 0,
        directPaymentCents: 200000,
        directPayment: {
          ...balance,
          allocatedCents: 200000,
          remainingCents: 200000,
          departmentReviewCents: 0,
        },
      },
    ],
    claims: [],
    settings: null,
  };
}
function setup(
  kind: 'reimbursement' | 'direct_payment' = 'reimbursement',
  claim?: FinanceClaimView,
  data = fixture(),
  initialSelection?: { year: string; organization: string; department: string; projectId: string },
) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn().mockResolvedValue({ id: 'proof-file' });
  const client = {
    request,
    download: vi.fn().mockRejectedValue(new Error('not loaded in test')),
  } as unknown as ApiClient;
  render(
    <FinanceClaimEditor
      data={data}
      kind={kind}
      claim={claim}
      initialSelection={initialSelection}
      client={client}
      pending={false}
      error={null}
      onClose={vi.fn()}
      onSave={onSave}
    />,
  );
  return { onSave, request, client };
}
const freshman = 'youth_league.freshman';
const practice = 'youth_league.practice';
const common = 'youth_league.common';
function sharedFixture(): FinanceTrackingPayload {
  return {
    ...fixture(),
    departments: [
      { id: freshman, name: '办公室·新生组', portId: 'youth_league' },
      { id: practice, name: '实践组', portId: 'youth_league' },
      { id: common, name: '团委公共预算', portId: 'youth_league' },
    ],
    officerPortIds: ['youth_league'],
    reimbursementDepartmentIds: [freshman, practice, common],
    submittableDepartmentIds: [freshman],
    projects: [
      {
        ...project,
        id: 'team',
        code: '2-8',
        name: '团建与部门建设',
        departmentId: common,
        teamApplicantDepartmentIds: [freshman, practice, common],
        memberProjectIds: ['team', 'team-child'],
      },
      { ...project, id: 'orientation', name: '迎新', code: '2-2-1', departmentId: freshman },
    ],
  };
}
describe('FinanceClaimEditor v2', () => {
  it('keeps a shared budget shortcut unassigned until the applicant is chosen, then restores only that pool', async () => {
    setup('reimbursement', undefined, sharedFixture(), {
      year: '2026-2027',
      organization: 'youth_league',
      department: '',
      projectId: 'team',
    });
    const department = screen.getByLabelText('所属部门');
    const budget = screen.getByLabelText('预算项目');
    expect(department).toHaveValue('');
    expect(budget).toHaveValue('');
    expect(screen.getByText(/全组织统一团建请选择「团委公共预算」/)).toBeInTheDocument();
    expect(screen.queryByText('授权经费负责人')).not.toBeInTheDocument();
    await userEvent.selectOptions(department, freshman);
    expect(budget).toHaveValue('team');
    expect(within(budget).getByRole('option', { name: /迎新/ })).toBeInTheDocument();
    await userEvent.selectOptions(department, common);
    expect(budget).toHaveValue('team');
    expect(screen.getByRole('status')).toHaveTextContent('全组织统一团建');
  });
  it('keeps the filing department explicit for an officer with multiple roles and clears stale confirmations', async () => {
    const { onSave } = setup('reimbursement', undefined, sharedFixture());
    const department = screen.getByLabelText('所属部门');
    const budget = screen.getByLabelText('预算项目');
    expect(department).toHaveValue('');
    expect(budget).toHaveValue('');
    await userEvent.selectOptions(department, freshman);
    await userEvent.selectOptions(budget, 'team');
    expect(screen.getByRole('status')).toHaveTextContent('办公室·新生组申请，使用团委公共预算');
    expect(screen.getByText('本工作口经费负责人')).toBeInTheDocument();
    expect(screen.getByText(/无需在 BBS 重复申请/)).toBeInTheDocument();
    expect(screen.getByLabelText(/将由我作为本工作口经费负责人办理/)).toBeInTheDocument();
    const confirmation = screen.getByLabelText('已核对收款人姓名及学号');
    await userEvent.click(confirmation);
    await userEvent.selectOptions(department, practice);
    expect(budget).toHaveValue('');
    expect(confirmation).not.toBeChecked();
    await userEvent.selectOptions(budget, 'team');
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'team',
        teamApplicantDepartmentId: practice,
        checklist: [],
      }),
    );
    await userEvent.selectOptions(department, common);
    await userEvent.selectOptions(budget, 'team');
    expect(screen.getByRole('status')).toHaveTextContent('全组织统一团建');
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave.mock.calls[1][0]).not.toHaveProperty('teamApplicantDepartmentId');
    await userEvent.selectOptions(department, freshman);
    await userEvent.selectOptions(budget, 'team');
    await userEvent.click(confirmation);
    await userEvent.selectOptions(budget, 'orientation');
    expect(confirmation).not.toBeChecked();
    expect(screen.queryByText(/团建额度/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave.mock.calls[2][0]).toMatchObject({ projectId: 'orientation' });
    expect(onSave.mock.calls[2][0]).not.toHaveProperty('teamApplicantDepartmentId');
  });
  it('uses only the granted filing department for team reimbursements and never turns the grant into officer rights', async () => {
    const data = sharedFixture();
    data.officerPortIds = ['student_union'];
    data.reimbursementDepartmentIds = [freshman];
    data.projects[0].teamApplicantDepartmentIds = [freshman];
    const { onSave } = setup('reimbursement', undefined, data);
    const department = screen.getByLabelText('所属部门');
    expect(department).toHaveValue(freshman);
    expect(
      within(department).queryByRole('option', { name: '团委公共预算' }),
    ).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('预算项目'), 'team');
    expect(screen.getByText('授权经费负责人')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('经费负责人在学校财务系统统一提交');
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'team',
        teamApplicantDepartmentId: freshman,
      }),
    );
  });
  it('respects an empty team grant even if other projects allow reimbursement', () => {
    const data = sharedFixture();
    data.projects[0].teamApplicantDepartmentIds = [];
    setup('reimbursement', undefined, data);
    expect(screen.getByLabelText('预算项目')).toHaveValue('orientation');
    expect(screen.queryByRole('option', { name: /团建与部门建设/ })).not.toBeInTheDocument();
  });
  it('keeps direct payment within the original department when a team allowance is also available', () => {
    const data = sharedFixture();
    data.projects = data.projects.map((item) => ({ ...item, directPaymentCents: 50000 }));
    setup('direct_payment', undefined, data);
    expect(screen.getByLabelText('所属部门')).toHaveValue(freshman);
    expect(screen.getByLabelText('预算项目')).toHaveValue('orientation');
    expect(
      screen.queryByRole('option', { name: /团建与部门建设|团委公共预算|实践组/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/无需在 BBS 重复申请/)).not.toBeInTheDocument();
  });
  it('uses student union funding and instructions for a sports center team application', () => {
    const data = sharedFixture();
    const sports = 'student_union.sports_center';
    const unionBudget = 'student_union.common';
    data.departments = [
      { id: sports, name: '体育中心', portId: 'sports' },
      { id: unionBudget, name: '学生会公共预算', portId: 'student_union' },
    ];
    data.reimbursementDepartmentIds = [sports];
    data.officerPortIds = ['sports'];
    data.projects = [
      {
        ...data.projects[0],
        code: '3-5',
        departmentId: unionBudget,
        teamApplicantDepartmentIds: [sports],
      },
    ];
    setup('reimbursement', undefined, data, {
      year: '2026-2027',
      organization: 'student_union',
      department: '',
      projectId: 'team',
    });
    expect(screen.getByLabelText('所属组织')).toHaveValue('sports');
    expect(screen.getByLabelText('所属部门')).toHaveValue(sports);
    expect(screen.getByLabelText('预算项目')).toHaveValue('team');
    expect(screen.getByRole('status')).toHaveTextContent('体育中心申请，使用学生会公共预算');
    expect(screen.getByText('学生会主席')).toBeInTheDocument();
    expect(screen.getByText('授权经费负责人')).toBeInTheDocument();
  });
  it('filters projects by the chosen channel, retains exhausted budgets, and permits incomplete drafts', async () => {
    const { onSave } = setup();
    const selector = screen.getByLabelText('预算项目');
    expect(within(selector).getByRole('option', { name: /活动物资/ })).toBeInTheDocument();
    expect(within(selector).queryByRole('option', { name: /酬金/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('购买数量')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'pool',
        payeeName: '',
        payeeStudentId: '',
        amountCents: 0,
        checklist: [],
      }),
    );
  });
  it('uses a single invoice amount for thresholds and repetition only for the claim total', async () => {
    const { onSave } = setup();
    fireEvent.change(screen.getByLabelText('单张金额（元） 1'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('重复张数 1'), { target: { value: '40' } });
    expect(screen.getByText('¥20,000.00')).toBeInTheDocument();
    expect(screen.queryByLabelText(/超过1000元/)).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('购买类别 1'), 'distributed_goods');
    expect(screen.getByLabelText('下发物资已准备同学签字的领用清单扫描件')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '复制发票 1' }));
    expect(screen.getByLabelText('单张金额（元） 2')).toHaveValue('500');
    expect(screen.getByText('¥40,000.00')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 4000000,
        invoiceLines: [
          { category: 'distributed_goods', amountCents: 50000, repeatCount: 40 },
          { category: 'distributed_goods', amountCents: 50000, repeatCount: 40 },
        ],
      }),
    );
  });
  it('records the full total once, ignores inactive rows and restores both modes while editing', async () => {
    const { onSave } = setup();
    const change = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change('单张金额（元） 1', '12.50');
    change('重复张数 1', '4');
    const confirmation = screen.getByLabelText('已核对收款人姓名及学号');
    await userEvent.click(confirmation);
    const summary = screen.getByRole('button', { name: '汇总填写' });
    await userEvent.click(summary);
    expect(summary).toHaveAttribute('aria-pressed', 'true');
    expect(confirmation).not.toBeChecked();
    expect(screen.queryByLabelText('单张金额（元） 1')).not.toBeInTheDocument();
    change('发票总张数', '138');
    change('总金额（元）', '6210.29');
    change('报销内容', '  晚会奖品，含耳机、保温杯等  ');
    expect(screen.getByText('¥6,210.29')).toBeInTheDocument();
    expect(screen.getByText(/本笔超出/)).toHaveTextContent('¥6,210.29');
    expect(screen.queryByText(/单张金额超过5,000元/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/每位领取人手签/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '逐张填写' }));
    expect(screen.getByText('¥50.00')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('invoiceSummary');
    await userEvent.click(summary);
    expect(screen.getByLabelText('发票总张数')).toHaveValue('138');
    change('收款人姓名', '测试同学');
    change('收款人学号', '2026000001');
    await userEvent.click(screen.getByRole('button', { name: '核对材料并提交' }));
    const [input, prepare] = onSave.mock.calls[1];
    expect(prepare).toBe(true);
    expect(input).toMatchObject({
      amountCents: 621029,
      invoiceSummary: { count: 138, description: '晚会奖品，含耳机、保温杯等' },
    });
    expect(input).not.toHaveProperty('invoiceLines');
  });
  it('allows partial summary drafts, validates whole counts and refuses incomplete submission', async () => {
    const { onSave } = setup();
    fireEvent.change(screen.getByLabelText('重复张数 1'), { target: { value: '2.5' } });
    await userEvent.click(screen.getByRole('button', { name: '汇总填写' }));
    const save = screen.getByRole('button', { name: '保存草稿' });
    await userEvent.click(save);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      invoiceSummary: { count: 0, description: '' },
      amountCents: 0,
    });
    for (const value of ['-1', '0', '3.5', '1e2', '9007199254740992']) {
      fireEvent.change(screen.getByLabelText('发票总张数'), { target: { value } });
      await userEvent.click(save);
      expect(screen.getByText('发票总张数须为正整数')).toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText('发票总张数'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('总金额（元）'), { target: { value: '10.001' } });
    await userEvent.click(save);
    expect(screen.getByText('金额最多保留两位小数')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('总金额（元）'), { target: { value: '10.01' } });
    fireEvent.change(screen.getByLabelText('报销内容'), { target: { value: '   ' } });
    await userEvent.click(screen.getByRole('button', { name: '核对材料并提交' }));
    expect(screen.getByText('请补全发票总张数、总金额和报销内容')).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
  it('warns above 5000 without blocking saving and exempts only venue from that warning', async () => {
    const { onSave } = setup();
    fireEvent.change(screen.getByLabelText('单张金额（元） 1'), { target: { value: '6000' } });
    expect(screen.getByLabelText('单张超过1000元的发票已准备支付记录截图')).toBeInTheDocument();
    expect(
      screen.getByText(/单张金额超过5,000元，请先与团委辅导员确认开票及办理要求/),
    ).toBeInTheDocument();
    expect(screen.getByText(/可带预警提交辅导员审核/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 600000 }));
    await userEvent.selectOptions(screen.getByLabelText('购买类别 1'), 'venue');
    expect(screen.queryByText(/单张金额超过5,000元/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('单张超过1000元的发票已准备支付记录截图')).toBeInTheDocument();
  });
  it('shows only direct-payment projects and uploads work proof through the authenticated client', async () => {
    const { request, onSave } = setup('direct_payment');
    const selector = screen.getByLabelText('预算项目');
    expect(within(selector).getByRole('option', { name: /酬金/ })).toBeInTheDocument();
    expect(within(selector).queryByRole('option', { name: /活动物资/ })).not.toBeInTheDocument();
    expect(screen.queryByText('发票信息表')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '汇总填写' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '报销材料准备要求' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '本次适用情况' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('代发金额（元）'), { target: { value: '600' } });
    fireEvent.change(screen.getByLabelText('时薪（元/小时）'), { target: { value: '100' } });
    await userEvent.type(screen.getByLabelText('工作内容'), '活动摄影');
    await userEvent.upload(
      screen.getByLabelText(/工作证明图片/),
      new File(['image'], 'proof.png', { type: 'image/png' }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        '/finance/tracking/files/work-proof',
        expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'direct_payment',
        projectId: 'direct-only',
        amountCents: 60000,
        directPayment: {
          hourlyRateCents: 10000,
          workContent: '活动摄影',
          proofFileIds: ['proof-file'],
        },
      }),
    );
  });
  it('requires situation-specific materials, persists selected situations, and clears previous confirmations when they change', async () => {
    const { onSave } = setup();
    const situations = screen.getByRole('group', { name: '本次适用情况' });
    const checklist = screen.getByRole('group', { name: '材料与办理确认' });
    const personConfirmed = within(checklist).getByLabelText('已核对收款人姓名及学号');
    await userEvent.click(personConfirmed);
    expect(personConfirmed).toBeChecked();
    await userEvent.click(within(situations).getByLabelText('网约车'));
    expect(personConfirmed).not.toBeChecked();
    expect(
      within(checklist).getByLabelText('网约车已准备行程单，并核对起终点位置合理'),
    ).toBeInTheDocument();
    await userEvent.click(within(situations).getByLabelText(/发票项目含糊/));
    await userEvent.click(within(situations).getByLabelText('打印费'));
    expect(
      within(checklist).getByLabelText('发票项目含糊的已准备订单截图，金额与对应发票完全一致'),
    ).toBeInTheDocument();
    expect(
      within(checklist).getByLabelText('打印费已准备打印店盖章的明细扫描件'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        materialSituations: ['ride_hailing', 'unclear_invoice', 'printing'],
        checklist: [],
      }),
    );
    await userEvent.click(within(situations).getByLabelText('网约车'));
    expect(within(checklist).queryByLabelText(/网约车已准备行程单/)).not.toBeInTheDocument();
  });
  const savedDraft: FinanceClaimView = {
    id: 'saved-draft',
    projectId: 'pool',
    departmentId: 'arts',
    kind: 'reimbursement',
    items: [],
    amountCents: 10000,
    payeeName: '测试同学',
    payeeStudentId: '2026000001',
    materials: [],
    externalReference: '',
    externalSubmittedAt: '',
    notes: '',
    invoiceLines: [{ category: 'other', amountCents: 10000, repeatCount: 1 }],
    materialSituations: ['printing'],
    checklist: ['printing_details_ready'],
    status: 'draft',
    submitterUid: 'person',
    submitterDisplayName: '测试同学',
    revision: 1,
    createdAt: '2026-11-04T00:00:00Z',
    updatedAt: '2026-11-04T00:00:00Z',
    history: [],
    schoolSubmittedAt: null,
    teacherApprovedAt: null,
    allowedActions: ['submit'],
    canEdit: true,
  };
  it('round-trips the summary of a returned claim and clears checks when its invoice data changes', async () => {
    const claim: FinanceClaimView = {
      ...savedDraft,
      invoiceLines: undefined,
      status: 'returned',
      invoiceSummary: { count: 18, description: '抽奖奖品' },
      amountCents: 126850,
    };
    const { onSave } = setup('reimbursement', claim);
    expect(financeClaimTitle(claim)).toBe('抽奖奖品');
    expect(financeClaimInputOf(claim).invoiceSummary).toEqual(claim.invoiceSummary);
    expect(screen.getByLabelText('发票总张数')).toHaveValue('18');
    expect(screen.getByLabelText('总金额（元）')).toHaveValue('1268.50');
    expect(screen.getByLabelText('报销内容')).toHaveValue('抽奖奖品');
    const check = screen.getByLabelText('打印费已准备打印店盖章的明细扫描件');
    expect(check).toBeChecked();
    fireEvent.change(screen.getByLabelText('报销内容'), { target: { value: '迎新晚会奖品' } });
    expect(check).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: '核对材料并提交' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      invoiceSummary: { count: 18, description: '迎新晚会奖品' },
      amountCents: 126850,
      materialSituations: ['printing'],
      checklist: [],
    });
  });
  it('keeps the original applicant for a returned team claim and its checklist update', async () => {
    const claim: FinanceClaimView = {
      ...savedDraft,
      projectId: 'team-child',
      departmentId: common,
      teamApplicantDepartmentId: practice,
      status: 'returned',
    };
    const { onSave } = setup('reimbursement', claim, sharedFixture());
    expect(screen.getByLabelText('所属部门')).toHaveValue(practice);
    expect(screen.getByLabelText('预算项目')).toHaveValue('team');
    expect(screen.getByLabelText('打印费已准备打印店盖章的明细扫描件')).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: '核对材料并提交' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ teamApplicantDepartmentId: practice }),
      true,
    );
    expect(financeClaimInputOf(claim, ['printing_details_ready'])).toMatchObject({
      projectId: 'team-child',
      teamApplicantDepartmentId: practice,
      checklist: ['printing_details_ready'],
    });
  });
  it('restores material situations when editing and preserves them in the submission checklist update', () => {
    const claim = savedDraft;
    setup('reimbursement', claim);
    expect(
      within(screen.getByRole('group', { name: '本次适用情况' })).getByLabelText('打印费'),
    ).toBeChecked();
    expect(screen.getByLabelText('打印费已准备打印店盖章的明细扫描件')).toBeChecked();
    expect(financeClaimInputOf(claim, ['printing_details_ready'])).toMatchObject({
      materialSituations: ['printing'],
      checklist: ['printing_details_ready'],
    });
  });
  it('saves the port-specific names and employee numbers without changing identity assignments', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <FinanceWorkflowEditor
        data={fixture()}
        client={{ request: vi.fn() } as unknown as ApiClient}
        pending={false}
        error={null}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );
    await userEvent.type(screen.getByLabelText('经费负责人姓名'), '经费同学');
    await userEvent.type(screen.getByLabelText('经费负责人工作证号'), 'F001');
    await userEvent.type(screen.getByLabelText('辅导员 1姓名'), '负责辅导员');
    await userEvent.type(screen.getByLabelText('辅导员 1工作证号'), 'C001');
    expect(screen.queryByLabelText('工作口负责人姓名')).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText('报销准备步骤（每行一项）'),
      '已核对学校报销单\n已授权经费负责人',
    );
    await userEvent.click(screen.getByRole('button', { name: '保存办理配置' }));
    expect(onSave).toHaveBeenCalledWith([
      expect.objectContaining({
        portId: 'youth_league',
        financeOfficer: { name: '经费同学', employeeNumber: 'F001' },
        counselors: [{ name: '负责辅导员', employeeNumber: 'C001' }],
        reimbursementSteps: ['已核对学校报销单', '已授权经费负责人'],
      }),
    ]);
  });
});
