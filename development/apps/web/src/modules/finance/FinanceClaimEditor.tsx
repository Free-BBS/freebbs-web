import { useEffect, useMemo, useState } from 'react';
import {
  FINANCE_INVOICE_CATEGORIES,
  FINANCE_MATERIAL_SITUATIONS,
  FINANCE_PORTS,
  financeClaimChecklist,
  financeClaimWarnings,
  financeInvoiceSummaryComplete,
  financeWorkflowPort,
  isFinanceTeamBudget,
  type FinanceClaimInput,
  type FinanceClaimView,
  type FinanceDepartment,
  type FinanceInvoiceLine,
  type FinanceMaterialSituation,
  type FinancePaymentKind,
  type FinanceTrackingPayload,
  type FinanceWorkflowGuide,
} from '@freebbs-development/contracts';
import { DialogForm } from '../../components/DialogForm.js';
import type { ApiClient } from '../../core/api/client.js';

const BASE = '/finance/tracking';
const money = (cents: number) =>
  new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100);
const textAmount = (cents: number) => (cents ? (cents / 100).toFixed(2) : '');
function centsOf(text: string) {
  if (!text.trim()) return 0;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text.trim())) throw new Error('金额最多保留两位小数');
  const [yuan, fraction = ''] = text.trim().split('.');
  const cents = Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error('金额超出可填写范围');
  return cents;
}
export function financeGuideFor(data: FinanceTrackingPayload, departmentId: string) {
  const department = data.departments.find((item) => item.id === departmentId);
  const portId = department && financeWorkflowPort(department);
  return (
    (data.workflowGuides ?? data.settings?.workflowGuides ?? []).find(
      (guide) => guide.portId === portId,
    ) ??
    (portId
      ? { portId, counselors: [], reimbursementSteps: [], directPaymentSteps: [] }
      : undefined)
  );
}
export const financeWorkPortLeadTitle = (portId?: FinanceWorkflowGuide['portId']) =>
  ({
    student_union: '学生会主席',
    science_association: '科协主席',
    media_center: '媒体中心主任',
    sports: '体育中心负责人',
    bbs: 'BBS工作口负责人',
  })[portId as 'student_union' | 'science_association' | 'media_center' | 'sports' | 'bbs'] ??
  '工作口负责人';
export function financeClaimInputOf(
  claim: FinanceClaimView,
  checklist = claim.checklist,
): FinanceClaimInput {
  return {
    projectId: claim.projectId,
    ...(claim.kind === 'reimbursement' && claim.teamApplicantDepartmentId
      ? { teamApplicantDepartmentId: claim.teamApplicantDepartmentId }
      : {}),
    kind: claim.kind,
    items: claim.items,
    amountCents: claim.amountCents,
    payeeName: claim.payeeName,
    payeeStudentId: claim.payeeStudentId,
    materials: claim.materials,
    externalReference: claim.externalReference,
    externalSubmittedAt: claim.externalSubmittedAt,
    notes: claim.notes,
    ...(claim.invoiceLines ? { invoiceLines: claim.invoiceLines } : {}),
    ...(claim.invoiceSummary ? { invoiceSummary: claim.invoiceSummary } : {}),
    ...(claim.kind === 'reimbursement' && claim.materialSituations
      ? { materialSituations: claim.materialSituations }
      : {}),
    ...(checklist ? { checklist } : {}),
    ...(claim.directPayment ? { directPayment: claim.directPayment } : {}),
  };
}
export function financeClaimTitle(claim: FinanceClaimInput) {
  if (claim.kind === 'direct_payment')
    return (
      claim.directPayment?.workContent ||
      claim.items.map((item) => item.description).join('、') ||
      '代发草稿'
    );
  if (claim.invoiceSummary) return claim.invoiceSummary.description || '汇总报销草稿';
  if (claim.invoiceLines?.length)
    return [
      ...new Set(
        claim.invoiceLines.map(
          (line) =>
            FINANCE_INVOICE_CATEGORIES.find((item) => item.id === line.category)?.name ?? '其他',
        ),
      ),
    ].join('、');
  return claim.items.map((item) => item.description).join('、') || '报销草稿';
}

export function PrivateFinanceFile({
  client,
  id,
  label,
  image = false,
  embedded = false,
}: {
  client: ApiClient;
  id: string;
  label: string;
  image?: boolean;
  embedded?: boolean;
}) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    let objectUrl = '';
    setUrl('');
    setFailed(false);
    void (async () => {
      try {
        const blob = await client.download(`${BASE}/files/${encodeURIComponent(id)}`);
        if (!current) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        if (current) setFailed(true);
      }
    })();
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, id]);
  if (failed) return <span className="ft-file-error">{label}暂时无法读取</span>;
  if (!url) return <span className="ft-explanation">正在读取{label}…</span>;
  return (
    <div className="ft-private-file">
      {image ? (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <img src={url} alt={label} />
        </a>
      ) : (
        <>
          <a href={url} target="_blank" rel="noopener noreferrer">
            {label} ↗
          </a>
          {embedded ? <iframe className="ft-guide-pdf" src={url} title={label} /> : null}
        </>
      )}
    </div>
  );
}

export function FinanceGuide({
  guide,
  kind,
  client,
  embedded = false,
  isOfficer = false,
}: {
  guide?: FinanceWorkflowGuide;
  kind: FinancePaymentKind;
  client: ApiClient;
  embedded?: boolean;
  isOfficer?: boolean;
}) {
  const rows = [
    ...(kind === 'reimbursement'
      ? [
          {
            label: isOfficer ? '本工作口经费负责人' : '授权经费负责人',
            person: guide?.financeOfficer,
          },
        ]
      : []),
    ...(kind === 'reimbursement' && guide?.portId !== 'youth_league'
      ? [{ label: financeWorkPortLeadTitle(guide?.portId), person: guide?.workPortLead }]
      : []),
    ...(guide?.counselors.length
      ? guide.counselors.map((person) => ({ label: '辅导员', person }))
      : [{ label: '辅导员', person: undefined }]),
    { label: '老师', person: guide?.teacher },
  ];
  return (
    <section className="ft-guide" aria-label="办理指引">
      <h3>{kind === 'reimbursement' ? '学校报销办理指引' : '代发办理指引'}</h3>
      {kind === 'reimbursement' && isOfficer ? (
        <p className="ft-explanation">
          你是本工作口经费负责人。本人经办时，按学校财务系统要求提交报销单，无需在 BBS 重复申请。
        </p>
      ) : null}
      <dl className="ft-guide-people">
        {rows.map(({ label, person }, index) => (
          <div key={index}>
            <dt>{label}</dt>
            <dd>
              {person?.name || '待配置'}
              {person?.employeeNumber ? <span>工作证号 {person.employeeNumber}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {kind === 'direct_payment' ? (
        <p className="ft-explanation">代发直接提交辅导员审核，无需填写学校报销单。</p>
      ) : null}
      {guide?.instructionFileId && kind === 'reimbursement' ? (
        <PrivateFinanceFile
          client={client}
          id={guide.instructionFileId}
          label="报销办理说明 PDF"
          embedded={embedded}
        />
      ) : null}
      {!guide ? <p className="ft-explanation">办理人员与说明待补充，请联系负责辅导员。</p> : null}
    </section>
  );
}

interface InvoiceDraft {
  category: FinanceInvoiceLine['category'];
  amount: string;
  repeatCount: string;
  description: string;
}

function ReimbursementMaterials() {
  const rows = [
    ['每笔报销', '发票、收款人姓名及学号；核对整张发票总额，每张发票只计一次'],
    ['网约车', '行程单，核对起终点位置合理'],
    ['发票项目含糊，不能体现单价、数量', '订单截图，金额须与发票金额完全一致'],
    ['单张发票超过 1000 元', '支付记录截图'],
    ['打印费', '打印店盖章明细扫描件'],
    ['发放物资或奖品', '领用单须由每位领取人手签。逐人写明物品和数量，完全相同时可统一列明'],
    ['单张超过 5000 元且不是场地费用', '先与团委辅导员确认开票及办理要求'],
    [
      '学校系统与 BBS 提交',
      '按办理指引核对学校系统录入及经费负责人信息。材料齐全后勾选确认，提交辅导员审核。',
    ],
    ['项目超预算', '页面提示预警，仍可提交辅导员审核；报销与代发额度分开核算'],
  ];
  return (
    <section className="ft-materials ft-wide" aria-label="报销材料准备要求">
      <h3>材料准备要求</h3>
      <table className="ft-materials-table">
        <thead>
          <tr>
            <th scope="col">情况</th>
            <th scope="col">需要准备与核对</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([situation, requirement]) => (
            <tr key={situation}>
              <th scope="row">{situation}</th>
              <td>{requirement}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function FinanceClaimEditor({
  data,
  claim,
  kind,
  initialSelection,
  client,
  pending,
  error,
  onClose,
  onSave,
}: {
  data: FinanceTrackingPayload;
  claim?: FinanceClaimView;
  kind: FinancePaymentKind;
  initialSelection?: { year: string; organization: string; department: string; projectId: string };
  client: ApiClient;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: FinanceClaimInput, prepareSubmit?: boolean) => Promise<void>;
}) {
  const allowedDepartmentIds =
    (kind === 'reimbursement' ? data.reimbursementDepartmentIds : undefined) ??
    data.submittableDepartmentIds;
  const options = useMemo(
    () =>
      data.projects.flatMap((project) => {
        const reimbursement = kind === 'reimbursement';
        if ((reimbursement ? project.reimbursementCents : project.directPaymentCents) <= 0)
          return [];
        // A shared allowance can have several filing departments but only one funding project.
        const applicants = reimbursement ? project.teamApplicantDepartmentIds : undefined;
        return (applicants ?? [project.departmentId])
          .filter((id) => allowedDepartmentIds.includes(id))
          .map((applicantDepartmentId) => ({ project, applicantDepartmentId }));
      }),
    [allowedDepartmentIds, data.projects, kind],
  );
  const departments = data.departments.filter((department) =>
    allowedDepartmentIds.includes(department.id),
  );
  // A shortcut to a shared project identifies the funding pool, not the filing department.
  const teamChoices =
    !claim && kind === 'reimbursement' && initialSelection?.projectId
      ? options.filter(
          ({ project }) =>
            project.id === initialSelection.projectId && isFinanceTeamBudget(project),
        )
      : [];
  const fromPool = teamChoices.length > 0 && !initialSelection?.department;
  const matchingProjects = fromPool
    ? teamChoices
    : options.filter(
        ({ project, applicantDepartmentId }) =>
          (!initialSelection?.year || project.year === initialSelection.year) &&
          (!initialSelection?.department ||
            applicantDepartmentId === initialSelection.department) &&
          (!initialSelection?.projectId || project.id === initialSelection.projectId) &&
          (!initialSelection?.organization ||
            departments.find(({ id }) => id === applicantDepartmentId)?.portId ===
              initialSelection.organization),
      );
  const savedDepartmentId = claim?.teamApplicantDepartmentId ?? claim?.departmentId;
  const selectedOption = claim
    ? options.find(
        ({ project, applicantDepartmentId }) =>
          applicantDepartmentId === savedDepartmentId &&
          (project.id === claim.projectId || project.memberProjectIds?.includes(claim.projectId)),
      )
    : matchingProjects.length === 1
      ? matchingProjects[0]
      : undefined;
  const matchingDepartments = departments.filter(
    ({ id, portId }) =>
      (!initialSelection?.department || id === initialSelection.department) &&
      (!fromPool || teamChoices.some((choice) => choice.applicantDepartmentId === id)) &&
      (!initialSelection?.organization || portId === initialSelection.organization),
  );
  const [departmentId, setDepartmentId] = useState(
    selectedOption?.applicantDepartmentId ??
      savedDepartmentId ??
      (!fromPool && matchingDepartments.length === 1 ? matchingDepartments[0].id : ''),
  );
  const [organization, setOrganization] = useState(
    departments.find(({ id }) => id === departmentId)?.portId ??
      (matchingDepartments.length &&
      new Set(matchingDepartments.map(({ portId }) => portId)).size === 1
        ? matchingDepartments[0].portId
        : ''),
  );
  const [projectId, setProjectId] = useState(selectedOption?.project.id ?? '');
  const [payeeName, setPayeeName] = useState(claim?.payeeName ?? '');
  const [payeeStudentId, setPayeeStudentId] = useState(claim?.payeeStudentId ?? '');
  const [notes, setNotes] = useState(claim?.notes ?? '');
  const [amount, setAmount] = useState(
    claim && (claim.kind === 'direct_payment' || claim.invoiceSummary)
      ? textAmount(claim.amountCents)
      : '',
  );
  const [summarized, setSummarized] = useState(!!claim?.invoiceSummary);
  const [invoiceCount, setInvoiceCount] = useState(
    claim?.invoiceSummary?.count ? String(claim.invoiceSummary.count) : '',
  );
  const [invoiceDescription, setInvoiceDescription] = useState(
    claim?.invoiceSummary?.description ?? '',
  );
  const [hourlyRate, setHourlyRate] = useState(
    textAmount(claim?.directPayment?.hourlyRateCents ?? 0),
  );
  const [workContent, setWorkContent] = useState(claim?.directPayment?.workContent ?? '');
  const [proofFileIds, setProofFileIds] = useState(claim?.directPayment?.proofFileIds ?? []);
  const [checklist, setChecklist] = useState(claim?.checklist ?? []);
  const [materialSituations, setMaterialSituations] = useState<FinanceMaterialSituation[]>(
    claim?.materialSituations ?? [],
  );
  const [invoices, setInvoices] = useState<InvoiceDraft[]>(
    claim?.invoiceLines?.map((line) => ({
      category: line.category,
      amount: textAmount(line.amountCents),
      repeatCount: String(line.repeatCount),
      description: line.description ?? '',
    })) ?? [{ category: 'activity_materials', amount: '', repeatCount: '1', description: '' }],
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const departmentProjects = options
    .filter(({ applicantDepartmentId }) => applicantDepartmentId === departmentId)
    .map((item) => item.project);
  const project = departmentProjects.find((item) => item.id === projectId);
  const guide = financeGuideFor(data, project?.departmentId ?? departmentId);
  const isOfficer = Boolean(guide && data.officerPortIds?.includes(guide.portId));
  const teamBudget =
    kind === 'reimbursement' && project && isFinanceTeamBudget(project) ? project : null;
  const applicant = departments.find((item) => item.id === departmentId);
  const funding = data.departments.find((item) => item.id === teamBudget?.departmentId);
  const sharedDepartment =
    kind === 'reimbursement' &&
    !project &&
    departments.find(
      (item) =>
        item.portId === organization &&
        options.some(
          (entry) =>
            entry.applicantDepartmentId === item.id &&
            entry.project.departmentId === item.id &&
            isFinanceTeamBudget(entry.project),
        ),
    );
  const [externalReference, setExternalReference] = useState(claim?.externalReference ?? '');
  const [externalSubmittedAt, setExternalSubmittedAt] = useState(
    claim?.externalSubmittedAt?.slice(0, 10) ?? '',
  );
  const itemized = kind === 'reimbursement' && !summarized;
  const buildInput = (): FinanceClaimInput => {
    const invoiceLines = itemized
      ? invoices.map((line) => {
          const repeatCount = Number(line.repeatCount || '1');
          if (!Number.isSafeInteger(repeatCount) || repeatCount < 1 || repeatCount > 1000)
            throw new Error('重复张数须为 1–1000 的整数');
          return {
            category: line.category,
            amountCents: centsOf(line.amount),
            repeatCount,
            ...(line.description ? { description: line.description } : {}),
          };
        })
      : undefined;
    const count = Number(invoiceCount.trim());
    if (
      summarized &&
      invoiceCount.trim() &&
      (!/^\d+$/.test(invoiceCount.trim()) || !Number.isSafeInteger(count) || count < 1)
    )
      throw new Error('发票总张数须为正整数');
    const total = invoiceLines
      ? invoiceLines.reduce((sum, line) => sum + line.amountCents * line.repeatCount, 0)
      : centsOf(amount);
    if (!Number.isSafeInteger(total)) throw new Error('报销总额超出可填写范围');
    return {
      projectId,
      ...(teamBudget && teamBudget.departmentId !== departmentId
        ? { teamApplicantDepartmentId: departmentId }
        : {}),
      kind,
      items: [],
      amountCents: total,
      payeeName,
      payeeStudentId,
      materials: [],
      externalReference,
      externalSubmittedAt,
      notes,
      checklist,
      ...(kind === 'reimbursement'
        ? {
            materialSituations,
            ...(invoiceLines
              ? { invoiceLines }
              : {
                  invoiceSummary: { count, description: invoiceDescription.trim() },
                }),
          }
        : { directPayment: { hourlyRateCents: centsOf(hourlyRate), workContent, proofFileIds } }),
    };
  };
  let input: FinanceClaimInput;
  try {
    input = buildInput();
  } catch {
    input = {
      projectId,
      kind,
      items: [],
      amountCents: 0,
      payeeName,
      payeeStudentId,
      materials: [],
      externalReference,
      externalSubmittedAt,
      notes,
      ...(kind === 'reimbursement' ? { materialSituations } : {}),
      invoiceSummary: summarized ? { count: 0, description: invoiceDescription } : undefined,
      invoiceLines: itemized
        ? invoices.map((line) => ({
            category: line.category,
            amountCents: 0,
            repeatCount: 1,
          }))
        : undefined,
    };
  }
  const requirements = financeClaimChecklist(input, guide, isOfficer);
  const warnings = financeClaimWarnings(input);
  const balance = project
    ? kind === 'reimbursement'
      ? project.reimbursement
      : project.directPayment
    : undefined;
  const budgetAvailable =
    (balance?.remainingCents ?? 0) +
    (claim &&
    ['department_review', 'initial_approved', 'school_review'].includes(claim.status) &&
    selectedOption?.project.id === projectId
      ? claim.amountCents
      : 0);
  const changeInvoices = (update: (current: InvoiceDraft[]) => InvoiceDraft[]) => {
    setDirty(true);
    setInvoices(update);
    setChecklist([]);
  };
  const updateInvoice = (index: number, patch: Partial<InvoiceDraft>) =>
    changeInvoices((current) =>
      current.map((line, position) => (position === index ? { ...line, ...patch } : line)),
    );
  async function save(prepareSubmit = false) {
    try {
      if (!project) throw new Error('请选择预算项目');
      const input = buildInput();
      if (prepareSubmit && input.invoiceSummary && !financeInvoiceSummaryComplete(input))
        throw new Error('请补全发票总张数、总金额和报销内容');
      if (
        prepareSubmit &&
        (!input.payeeName.trim() ||
          !input.payeeStudentId.trim() ||
          input.amountCents <= 0 ||
          (kind === 'reimbursement' && input.invoiceLines?.some((line) => line.amountCents <= 0)) ||
          (kind === 'direct_payment' &&
            (!input.directPayment?.workContent.trim() ||
              !input.directPayment.proofFileIds.length ||
              input.directPayment.hourlyRateCents <= 0)))
      ) {
        throw new Error(
          kind === 'reimbursement'
            ? '请补全发票金额、收款人姓名及学号'
            : '请补全代发金额、时薪、工作内容、收款人及工作证明',
        );
      }
      setLocalError(null);
      if (prepareSubmit) await onSave(input, true);
      else await onSave(input);
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : '保存失败');
    }
  }
  return (
    <DialogForm
      open
      title={
        claim
          ? `编辑${kind === 'reimbursement' ? '报销' : '代发'}草稿`
          : `新增${kind === 'reimbursement' ? '报销' : '代发'}`
      }
      submitLabel="保存草稿"
      pending={pending || uploading}
      error={localError ?? error}
      onClose={() => {
        if (pending || uploading) return;
        if (dirty) setConfirmClose(true);
        else onClose();
      }}
      onSubmit={() => save()}
      footerActions={
        <button
          type="button"
          className="primary-button"
          disabled={pending || uploading || !project}
          onClick={() => void save(true)}
        >
          核对材料并提交
        </button>
      }
    >
      <div className="ft-form ft-form-grid" onChangeCapture={() => setDirty(true)}>
        {confirmClose ? (
          <div className="ft-wide ft-warning">
            <p role="status">修改尚未保存。可保存草稿，或放弃这些修改后关闭。</p>
            <div className="ft-actions">
              <button type="button" onClick={() => setConfirmClose(false)}>
                继续填写
              </button>
              <button type="button" onClick={onClose}>
                放弃修改
              </button>
            </div>
          </div>
        ) : null}
        {!options.length ? (
          <p className="ft-wide ft-explanation">
            当前可填报范围内还没有获批的{kind === 'reimbursement' ? '报销' : '代发'}
            项目，请联系经费负责人核对预算。
          </p>
        ) : null}
        <label>
          所属组织
          <select
            required
            value={organization}
            onChange={(event) => {
              setOrganization(event.target.value as FinanceDepartment['portId']);
              setDepartmentId('');
              setProjectId('');
              setChecklist([]);
            }}
          >
            <option value="" disabled>
              请选择组织
            </option>
            {FINANCE_PORTS.filter((port) =>
              departments.some((item) => item.portId === port.id),
            ).map((port) => (
              <option key={port.id} value={port.id}>
                {port.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          所属部门
          <select
            required
            value={departmentId}
            onChange={(event) => {
              const id = event.target.value;
              setDepartmentId(id);
              const choice = teamChoices.find((item) => item.applicantDepartmentId === id);
              setProjectId(choice?.project.id ?? '');
              setChecklist([]);
            }}
          >
            <option value="" disabled>
              请选择部门
            </option>
            {departments
              .filter((item) => item.portId === organization)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        {sharedDepartment ? (
          <p className="ft-wide ft-explanation">
            部门团建请选择实际申请部门，全组织统一团建请选择「{sharedDepartment.name}
            」。两种申请都选「团建与部门建设」，共用同一额度。
          </p>
        ) : null}
        <label className="ft-wide">
          预算项目
          <select
            required
            value={project?.id ?? ''}
            onChange={(event) => {
              setProjectId(event.target.value);
              setChecklist([]);
            }}
          >
            <option value="" disabled>
              请选择项目
            </option>
            {departmentProjects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.year} · {item.code} {item.name}
              </option>
            ))}
          </select>
          {departmentId && !departmentProjects.length ? (
            <span className="ft-explanation">
              该部门暂无可{kind === 'reimbursement' ? '报销' : '代发'}的项目。
            </span>
          ) : null}
        </label>
        {teamBudget ? (
          <p className="ft-inline-balance ft-wide" role="status">
            {departmentId === teamBudget.departmentId
              ? '本次为全组织统一团建'
              : `本次由${applicant?.name}申请`}
            ，使用{funding?.name ?? '组织公共预算'}
            的团建额度。由本组织经费负责人在学校财务系统统一提交。
          </p>
        ) : null}
        {kind === 'reimbursement' ? (
          <>
            <ReimbursementMaterials />
            <fieldset className="ft-checklist ft-wide">
              <legend>本次适用情况</legend>
              <p className="ft-explanation">可多选；不涉及则不选。系统会根据选择补充材料核对项。</p>
              {FINANCE_MATERIAL_SITUATIONS.map((situation) => (
                <label className="ft-checkbox" key={situation.id}>
                  <input
                    type="checkbox"
                    checked={materialSituations.includes(situation.id)}
                    onChange={(event) => {
                      setMaterialSituations((current) =>
                        event.target.checked
                          ? [...current, situation.id]
                          : current.filter((id) => id !== situation.id),
                      );
                      setChecklist([]);
                    }}
                  />
                  <span>{situation.name}</span>
                </label>
              ))}
            </fieldset>
          </>
        ) : null}
        {kind === 'reimbursement' ? (
          <fieldset className="ft-wide ft-invoice-list">
            <legend>发票信息表</legend>
            <div role="group" aria-label="发票填写方式" className="ft-invoice-mode">
              {([false, true] as const).map((summary) => (
                <button
                  key={String(summary)}
                  type="button"
                  aria-pressed={summarized === summary}
                  onClick={() => {
                    if (summarized === summary) return;
                    setSummarized(summary);
                    setDirty(true);
                    setChecklist([]);
                    setLocalError(null);
                  }}
                >
                  {summary ? '汇总填写' : '逐张填写'}
                </button>
              ))}
            </div>
            {summarized ? (
              <div className="ft-form-grid" onChangeCapture={() => setChecklist([])}>
                <p className="ft-wide ft-explanation">
                  同一项目的多张发票只填一次合计。学校财务系统仍须提交全部发票。
                </p>
                <label>
                  发票总张数
                  <input
                    inputMode="numeric"
                    placeholder="例如 18"
                    value={invoiceCount}
                    onChange={(event) => setInvoiceCount(event.target.value)}
                  />
                </label>
                <label>
                  总金额（元）
                  <input
                    inputMode="decimal"
                    placeholder="全部发票金额之和"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                </label>
                <label className="ft-wide">
                  报销内容
                  <textarea
                    rows={2}
                    maxLength={500}
                    placeholder="例如迎新晚会抽奖奖品（耳机、保温杯和笔记本）"
                    value={invoiceDescription}
                    onChange={(event) => setInvoiceDescription(event.target.value)}
                  />
                </label>
              </div>
            ) : (
              <>
                <p className="ft-explanation">奖品等发票较多、金额不一时，可切换到「汇总填写」。</p>
                {invoices.map((line, index) => (
                  <div className="ft-invoice-row" key={index}>
                    <label>
                      购买类别 {index + 1}
                      <select
                        value={line.category}
                        onChange={(event) =>
                          updateInvoice(index, {
                            category: event.target.value as InvoiceDraft['category'],
                          })
                        }
                      >
                        {FINANCE_INVOICE_CATEGORIES.map((category) => (
                          <option key={category.id} value={category.id}>
                            {category.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      单张金额（元） {index + 1}
                      <input
                        inputMode="decimal"
                        placeholder="整张发票总额"
                        value={line.amount}
                        onChange={(event) => updateInvoice(index, { amount: event.target.value })}
                      />
                    </label>
                    <label>
                      重复张数 {index + 1}
                      <input
                        inputMode="numeric"
                        value={line.repeatCount}
                        onChange={(event) =>
                          updateInvoice(index, { repeatCount: event.target.value })
                        }
                      />
                    </label>
                    <div className="ft-actions">
                      <button
                        type="button"
                        aria-label={`复制发票 ${index + 1}`}
                        disabled={invoices.length >= 100}
                        onClick={() =>
                          changeInvoices((current) => [
                            ...current.slice(0, index + 1),
                            { ...line },
                            ...current.slice(index + 1),
                          ])
                        }
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        aria-label={`删除发票 ${index + 1}`}
                        disabled={invoices.length === 1}
                        onClick={() =>
                          changeInvoices((current) =>
                            current.filter((_, position) => position !== index),
                          )
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  disabled={invoices.length >= 100}
                  onClick={() =>
                    changeInvoices((current) => [
                      ...current,
                      {
                        category: 'activity_materials',
                        amount: '',
                        repeatCount: '1',
                        description: '',
                      },
                    ])
                  }
                >
                  ＋ 添加发票
                </button>
              </>
            )}
            <p className="ft-invoice-total" aria-live="polite">
              报销合计 <strong>{money(input.amountCents)}</strong>
            </p>
          </fieldset>
        ) : (
          <>
            <label>
              代发金额（元）
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setChecklist([]);
                }}
              />
            </label>
            <label>
              时薪（元/小时）
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={hourlyRate}
                onChange={(event) => {
                  setHourlyRate(event.target.value);
                  setChecklist([]);
                }}
              />
            </label>
            <label className="ft-wide">
              工作内容
              <textarea
                rows={3}
                maxLength={4000}
                value={workContent}
                onChange={(event) => {
                  setWorkContent(event.target.value);
                  setChecklist([]);
                }}
              />
            </label>
            <label className="ft-wide">
              工作证明图片（最多 5 张，每张 5 MB）
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                disabled={uploading || proofFileIds.length >= 5}
                onChange={async (event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  if (files.length + proofFileIds.length > 5) {
                    setLocalError('工作证明最多 5 张');
                    return;
                  }
                  setUploading(true);
                  setChecklist([]);
                  setLocalError(null);
                  try {
                    for (const file of files) {
                      if (file.size > 5 * 1024 * 1024)
                        throw new Error('每张工作证明图片不能超过 5 MB');
                      const form = new FormData();
                      form.append('file', file);
                      const result = await client.request<{ id: string }>(
                        `${BASE}/files/work-proof`,
                        { method: 'POST', body: form },
                      );
                      setProofFileIds((current) => [...current, result.id]);
                    }
                  } catch (cause) {
                    setLocalError(cause instanceof Error ? cause.message : '上传失败');
                  } finally {
                    setUploading(false);
                  }
                }}
              />
            </label>
            <div className="ft-proof-grid ft-wide">
              {proofFileIds.map((id, index) => (
                <div key={id}>
                  <PrivateFinanceFile
                    client={client}
                    id={id}
                    label={`工作证明 ${index + 1}`}
                    image
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setProofFileIds((current) => current.filter((item) => item !== id));
                      setChecklist([]);
                    }}
                  >
                    移除工作证明 {index + 1}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        {balance ? (
          <p
            className={`ft-inline-balance ft-wide ${input.amountCents > budgetAvailable ? 'ft-warning' : ''}`}
            role={input.amountCents > budgetAvailable ? 'alert' : undefined}
          >
            本项目{kind === 'reimbursement' ? '报销' : '代发'}没花金额 {money(budgetAvailable)}
            {input.amountCents > budgetAvailable
              ? `；本笔超出 ${money(input.amountCents - budgetAvailable)}，可带预警提交辅导员审核`
              : ''}
          </p>
        ) : null}
        {warnings.map((warning) => (
          <p className="ft-warning ft-wide" role="alert" key={warning}>
            ⚠ {warning}
          </p>
        ))}
        <label>
          收款人姓名
          <input
            autoComplete="off"
            maxLength={100}
            value={payeeName}
            onChange={(event) => {
              setPayeeName(event.target.value);
              setChecklist([]);
            }}
          />
        </label>
        <label>
          收款人学号
          <input
            autoComplete="off"
            maxLength={80}
            value={payeeStudentId}
            onChange={(event) => {
              setPayeeStudentId(event.target.value);
              setChecklist([]);
            }}
          />
        </label>
        {guide ? (
          <>
            <div className="ft-wide">
              <FinanceGuide guide={guide} kind={kind} client={client} isOfficer={isOfficer} />
            </div>
            <fieldset className="ft-checklist ft-wide">
              <legend>材料与办理确认</legend>
              {requirements.map((item) => (
                <label className="ft-checkbox" key={item.key}>
                  <input
                    type="checkbox"
                    checked={checklist.includes(item.key)}
                    onChange={(event) =>
                      setChecklist((current) =>
                        event.target.checked
                          ? [...new Set([...current, item.key])]
                          : current.filter((key) => key !== item.key),
                      )
                    }
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </fieldset>
          </>
        ) : (
          <p className="ft-explanation ft-wide">请先选择所属部门，再核对办理指引和材料清单。</p>
        )}
        <details className="ft-wide ft-optional-fields">
          <summary>已有校财务单号或补充说明</summary>
          <label>
            校财务单号 / 代发邮件说明
            <input
              maxLength={300}
              value={externalReference}
              onChange={(event) => setExternalReference(event.target.value)}
            />
          </label>
          <label>
            外部提交日期
            <input
              type="date"
              value={externalSubmittedAt}
              onChange={(event) => setExternalSubmittedAt(event.target.value)}
            />
          </label>
          <label>
            补充说明
            <textarea
              rows={3}
              maxLength={4000}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
        </details>
      </div>
    </DialogForm>
  );
}
