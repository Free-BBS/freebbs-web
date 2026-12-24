const { inflateRawSync } = require('node:zlib');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const {
  RegistrationWhitelistError,
  labels,
  fieldLabel,
  types,
  required,
  levels,
  staff,
  listType,
  validateIdentity,
} = require('./registration-whitelist-identity');

const { duplicateFields } = require('./registration-whitelist-policy');

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 24 * 1024 * 1024;
const MAX_ROWS = 10000;
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// Bound expansion before ExcelJS parses XML. This also rejects ZIP64, encryption,
// unsupported compression, and conflicting archive metadata.
function validateXlsxArchive(buffer) {
  const invalid = () => new RegistrationWhitelistError('文件不是有效的 Excel .xlsx 工作簿');
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_FILE_BYTES) {
    throw new RegistrationWhitelistError('请上传不超过 5 MB 的 Excel .xlsx 文件');
  }
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0 || end + 22 + buffer.readUInt16LE(end + 20) !== buffer.length) throw invalid();
  const entryCount = buffer.readUInt16LE(end + 10);
  const centralLength = buffer.readUInt32LE(end + 12);
  let position = buffer.readUInt32LE(end + 16);
  if (
    buffer.readUInt16LE(end + 4) !== 0 ||
    buffer.readUInt16LE(end + 6) !== 0 ||
    buffer.readUInt16LE(end + 8) !== entryCount ||
    entryCount === 0 ||
    entryCount > 200 ||
    position + centralLength !== end
  )
    throw invalid();
  let totalExpanded = 0;
  const names = new Set();
  for (let index = 0; index < entryCount; index += 1) {
    if (position + 46 > end || buffer.readUInt32LE(position) !== 0x02014b50) throw invalid();
    const flags = buffer.readUInt16LE(position + 8);
    const method = buffer.readUInt16LE(position + 10);
    const compressed = buffer.readUInt32LE(position + 20);
    const expanded = buffer.readUInt32LE(position + 24);
    const nameLength = buffer.readUInt16LE(position + 28);
    const extraLength = buffer.readUInt16LE(position + 30);
    const commentLength = buffer.readUInt16LE(position + 32);
    const localOffset = buffer.readUInt32LE(position + 42);
    const nextPosition = position + 46 + nameLength + extraLength + commentLength;
    if (nextPosition > end || flags % 2 !== 0 || ![0, 8].includes(method)) throw invalid();
    const name = buffer.subarray(position + 46, position + 46 + nameLength).toString('utf8');
    if (names.has(name) || name.startsWith('/') || name.includes('..') || name.includes('\\'))
      throw invalid();
    names.add(name);
    if (localOffset + 30 > position || buffer.readUInt32LE(localOffset) !== 0x04034b50)
      throw invalid();
    if (
      buffer.readUInt16LE(localOffset + 8) !== method ||
      buffer.readUInt16LE(localOffset + 6) !== flags
    )
      throw invalid();
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const start = localOffset + 30 + localNameLength + buffer.readUInt16LE(localOffset + 28);
    const localName = buffer
      .subarray(localOffset + 30, localOffset + 30 + localNameLength)
      .toString('utf8');
    if (localName !== name || start + compressed > position) throw invalid();
    totalExpanded += expanded;
    if (totalExpanded > MAX_EXPANDED_BYTES)
      throw new RegistrationWhitelistError('工作簿解压后过大，请减少工作表或数据行');
    try {
      const content = buffer.subarray(start, start + compressed);
      const actualSize =
        method === 0
          ? content.length
          : inflateRawSync(content, {
              maxOutputLength: Math.min(MAX_EXPANDED_BYTES, expanded + 1),
            }).length;
      if (actualSize !== expanded) throw invalid();
    } catch {
      throw invalid();
    }
    position = nextPosition;
  }
  if (position !== end || !names.has('[Content_Types].xml') || !names.has('xl/workbook.xml'))
    throw invalid();
}

function cellText(cell, keepLines = false) {
  const { value } = cell;
  const clean = (text) => (keepLines ? text : text.trim());
  if (value == null) return '';
  if (typeof value === 'string') return clean(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (value && Array.isArray(value.richText))
    return clean(value.richText.map((part) => part.text).join(''));
  if (value && value.hyperlink && typeof value.text === 'string') return clean(value.text);
  throw new Error('请使用文本，不支持公式、日期或错误值');
}

// ExcelJS assumes unprefixed SpreadsheetML element names. Standards-compliant
// writers may use x:workbook / x:worksheet, so normalize those names before load.
async function normalizeSpreadsheetNamespaces(buffer) {
  const archive = await JSZip.loadAsync(buffer);
  let changed = false;
  for (const entry of Object.values(archive.files)) {
    if (
      entry.dir ||
      !/^xl\/(workbook|styles|sharedStrings|worksheets\/[^/]+)\.xml$/.test(entry.name)
    )
      continue;
    const xml = await entry.async('string');
    const declaration = xml.match(
      /xmlns:([A-Za-z_][\w.-]*)=["']http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main["']/,
    );
    if (!declaration) continue;
    const prefix = declaration[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const normalized = xml
      .replace(declaration[0], 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')
      .replace(new RegExp(`(<\\/?)${prefix}:`, 'g'), '$1');
    archive.file(entry.name, normalized);
    changed = true;
  }
  return changed ? archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) : buffer;
}

const templates = {
  student: ['姓名', '学号', '清华邮箱', '入学年份', '培养阶段'],
  external: ['姓名', '学号', '清华邮箱', '就读院系', '入学年份', '培养阶段'],
  teacher: ['姓名', '工作邮箱', '所属院系', '教师类别'],
  alumni: ['姓名', '培养阶段', '入学年份'],
};
const examples = {
  student: ['示例学生', '2026010011', 'student@example.test', '2026', '本科生'],
  external: ['示例同学', '2026210012', 'external@example.test', '物理系', '2026', '硕士生'],
  teacher: ['示例教师', 'faculty@example.test', '电子系', '本系教学'],
  alumni: ['示例系友', '博士生', '2018'],
};

function templatePlan(type) {
  const headers = templates[listType(type)];
  const { length } = required[type];
  return {
    title: `${types[type]}白名单`,
    columns: headers.map((header) => ({
      header,
      width: header.includes('邮箱') ? 36 : 22,
      style: { numFmt: '@' },
    })),
    headerStyles: headers.map((_, index) => ({
      font: { bold: true, color: { argb: 'FFFFFFFF' } },
      fill: {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: index < length ? 'FF3449AC' : 'FF64748B' },
      },
    })),
    guideColumns: headers.map((_, index) => ({ width: index === 0 ? 62 : 30 })),
    guideRows: [
      [`${types[type]}白名单。第一张表第 2 行起填写，保留表头。`],
      [
        `必填项为${headers.slice(0, length).join('、')}。${headers.length > length ? '其余列可选。' : ''}`,
      ],
      [
        type === 'teacher'
          ? '教师类别填写本系管理教师、本系教学教师或其他院系教师。'
          : '年份填写四位数字。培养阶段填写本科生、硕士生或博士生。',
      ],
      [
        type === 'alumni'
          ? '核实前请确认“THUEE人”小程序中有姓名和入学年份一致的账号。'
          : '同批请勿重复填写学号或邮箱。',
      ],
      ['以下为虚构示例，无需复制进名单。'],
      [...headers],
      [...examples[type]],
      ...(type === 'alumni'
        ? [
            ['同一人有多段经历时，两列按相同顺序用顿号、逗号或换行分隔。'],
            ['多段经历示例', '本科生、硕士生', '2018、2022'],
          ]
        : []),
    ],
  };
}

async function createWhitelistTemplate(type) {
  const plan = templatePlan(type);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(plan.title, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = plan.columns;
  plan.headerStyles.forEach((style, index) => Object.assign(sheet.getCell(1, index + 1), style));
  sheet.getRow(1).height = 24;
  const guide = workbook.addWorksheet('填写说明');
  guide.columns = plan.guideColumns;
  guide.addRows(plan.guideRows);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const aliases = new Map([
  ['在校姓名', 'fullName'],
  ['工作邮箱', 'email'],
  ['清华邮箱', 'email'],
  ['预留邮箱', 'email'],
  ['联系邮箱', 'email'],
  ['长期邮箱', 'email'],
  ['原学号', 'studentId'],
  ['原学号（选填）', 'studentId'],
  ['入学或离系年份', 'entryYear'],
  ['入学年级', 'entryYear'],
  ['年级', 'entryYear'],
  ['院系', 'department'],
  ['就读院系', 'department'],
  ['院系或书院', 'department'],

  ...Object.entries(labels).flatMap(([key, label]) => [
    [label, key],
    [key.toLowerCase(), key],
    [key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), key],
  ]),
]);

const categories = new Map([
  ...Object.entries(levels).flatMap(([code, label]) => [
    [label, code],
    [label.replace(/生$/, ''), code],
  ]),
  ...Object.entries(staff).map(([code, label]) => [label, code]),
  ['本系管理教师', 'management'],
  ['本系教学教师', 'teaching'],
  ['其他院系教师', 'other'],
]);

function columnMapping(type, headers) {
  const allowed = new Set(templates[type].map((name) => aliases.get(name)));
  const fields = headers.flatMap((header, index) => {
    if (!header || ['备注', 'notes'].includes(header)) return [];
    const key = aliases.get(header);
    // Ignore retired alumni columns before reading any cell values from them.
    if (type === 'alumni' && (key === 'email' || key === 'studentId')) return [];
    if (!allowed.has(key))
      throw new RegistrationWhitelistError(`不适用的表头“${header}”，请使用当前名单的模板`);
    return [[key, index + 1]];
  });
  const columns = Object.fromEntries(fields);
  if (fields.length !== Object.keys(columns).length)
    throw new RegistrationWhitelistError('第一行表头包含重复字段');
  const missing = required[type].filter((key) => !columns[key]);
  if (missing.length)
    throw new RegistrationWhitelistError(
      `第一行缺少必填表头“${missing.map((key) => fieldLabel(type, key)).join('、')}”`,
    );
  return columns;
}

function normalizeRow(type, { row, fields, error }) {
  if (error) return { row, message: error };
  try {
    const identity = validateIdentity({
      ...fields,
      identityType: type,
      entryYear: fields.entryYear?.replace(/\s*级$/, ''),
      educationLevel: categories.get(fields.educationLevel) ?? fields.educationLevel,
      teacherType: categories.get(fields.teacherType) ?? fields.teacherType,
    });
    return { row, identity };
  } catch (problem) {
    if (!(problem instanceof RegistrationWhitelistError)) throw problem;
    return { row, message: problem.message };
  }
}

function alumniRows(rawRows) {
  const split = (value) => value.split(/\r\n|[\r\n、，,]/, MAX_ROWS + 1);
  // Check the expanded size before allocating a record for every enrollment.
  rawRows.reduce((total, { fields }) => {
    const count = fields
      ? Math.max(split(fields.educationLevel).length, split(fields.entryYear).length)
      : 1;
    if (total + count > MAX_ROWS)
      throw new RegistrationWhitelistError(`系友名单拆分后最多 ${MAX_ROWS} 条经历`);
    return total + count;
  }, 0);
  return rawRows.flatMap((input) => {
    if (input.error) return [input];
    const { row, fields } = input;
    const stages = split(fields.educationLevel).map((level) => level.trim());
    const years = split(fields.entryYear).map((year) => year.trim());
    if (stages.length !== years.length || stages.includes('') || years.includes(''))
      return [{ row, error: '培养阶段和入学年份须一一对应，数量相同且不能有空项' }];
    return stages.map((educationLevel, i) => ({
      row,
      fields: { fullName: fields.fullName, educationLevel, entryYear: years[i] },
    }));
  });
}

function workbookEntries(type, rawRows) {
  const records = type === 'alumni' ? alumniRows(rawRows) : rawRows;
  const rows = records.map((input) => normalizeRow(type, input));
  const identities = rows.map((item) => item.identity);
  const repeated = duplicateFields(identities);
  const errors = rows
    .flatMap(({ row, message }, i) => {
      if (message) return [{ row, message }];
      return repeated[i] ? [{ row, message: `${repeated[i]}在本批名单中重复` }] : [];
    })
    .slice(0, 30);
  if (errors.length)
    throw new RegistrationWhitelistError('工作簿存在错误，未导入任何记录', { errors });
  if (!identities.length)
    throw new RegistrationWhitelistError('工作簿中没有白名单记录，请从第二行填写');
  return { identities, rowNumbers: rows.map((item) => item.row) };
}

function worksheetColumns(type, sheet) {
  try {
    const header = sheet.getRow(1);
    return columnMapping(
      type,
      Array.from({ length: sheet.columnCount }, (_, i) =>
        cellText(header.getCell(i + 1)).toLowerCase(),
      ),
    );
  } catch (error) {
    if (error instanceof RegistrationWhitelistError) throw error;
    throw new RegistrationWhitelistError(`第一行表头无效，${error.message}`);
  }
}
function worksheetRows(type, sheet, columns) {
  const rows = Array.from({ length: sheet.rowCount - 1 }, (_, i) => i + 2);
  return rows.flatMap((row) => {
    const cells = sheet.getRow(row);
    if (!cells.hasValues) return [];
    try {
      const fields = Object.fromEntries(
        Object.entries(columns).map(([key, index]) => [
          key,
          cellText(cells.getCell(index), type === 'alumni' && key !== 'fullName'),
        ]),
      );
      return [{ row, fields }];
    } catch (error) {
      return [{ row, error: error.message }];
    }
  });
}

async function parseRegistrationWhitelist(buffer, type = 'student') {
  listType(type);
  validateXlsxArchive(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    const normalized = await normalizeSpreadsheetNamespaces(buffer);
    await workbook.xlsx.load(normalized, { ignoreNodes: ['drawing', 'picture', 'extLst'] });
  } catch {
    throw new RegistrationWhitelistError('无法读取工作簿，请重新保存为 Excel .xlsx 格式');
  }

  // Tab order is authoritative. A later copy may still have the template name.
  const [sheet] = workbook.worksheets;
  if (!sheet) throw new RegistrationWhitelistError('工作簿中没有工作表，请使用白名单模板');
  if (sheet.rowCount > MAX_ROWS + 1 || sheet.columnCount > 30) {
    throw new RegistrationWhitelistError(`白名单最多 ${MAX_ROWS} 行，工作表最多 30 列`);
  }
  if (
    Object.values(types).some(
      (label) => sheet.name.trim() === `${label}白名单` && label !== types[type],
    )
  )
    throw new RegistrationWhitelistError('第一张工作表与当前名单类别不符，请切换到相应名单');
  return {
    worksheetName: sheet.name,
    ...workbookEntries(type, worksheetRows(type, sheet, worksheetColumns(type, sheet))),
  };
}

module.exports = {
  createWhitelistTemplate,
  parseRegistrationWhitelist,
  validateXlsxArchive,
  XLSX_CONTENT_TYPE,
  MAX_FILE_BYTES,
};
