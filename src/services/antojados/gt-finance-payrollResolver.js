'use strict';

const { getPool, sql } = require('./_shared');

const expenseFields = [
  'expense_id', 'instance_id', 'expense_number', 'source_type', 'cfdi_uuid',
  'invoice_series', 'invoice_number', 'supplier_tax_id', 'supplier_name',
  'supplier_tax_regime', 'cfdi_use', 'cfdi_payment_method', 'cfdi_payment_form',
  'issued_at', 'due_date', 'paid_at', 'category_code', 'currency', 'exchange_rate',
  'subtotal_amount', 'discount_amount', 'transferred_tax_amount', 'withheld_tax_amount',
  'total_amount', 'status', 'payment_status', 'reviewed_by', 'reviewed_at',
  'rejection_reason', 'paid_by', 'xml_storage_key', 'pdf_storage_key', 'notes',
  'created_by', 'created_at', 'updated_at',
];

const expenseLineFields = [
  'expense_line_id', 'line_number', 'product_service_code', 'item_reference',
  'description', 'quantity', 'unit_code', 'unit_price', 'line_amount', 'discount_amount',
];

const expenseTaxFields = [
  'tax_id', 'line_number', 'tax_code', 'tax_scope', 'factor_type',
  'tax_base', 'rate_or_quota', 'tax_amount',
];

const payrollRunFields = [
  'payroll_run_id', 'period_id', 'instance_id', 'run_number', 'run_status', 'currency',
  'gross_total', 'employee_deductions_total', 'employer_contributions_total',
  'net_total', 'created_by', 'approved_by', 'approved_at', 'paid_by', 'paid_at',
  'created_at', 'updated_at',
];

function httpError(message, status, code) {
  return Object.assign(new Error(message), { status, code, expose: true });
}

function normalizeSqlError(error, procedure) {
  const number = Number(error?.number);
  const isPayroll = procedure.startsWith('sp_adm_');
  if (number >= 51100 && number <= 51112) {
    return httpError(error.message, 400, 'FINANCE_BUSINESS_RULE');
  }
  if (number === 51114 || number === 51115) {
    return httpError(error.message, 400, 'FINANCE_BUSINESS_RULE');
  }
  if ((number >= 51113 && number <= 51117) || (!isPayroll && [2601, 2627, 547].includes(number))) {
    return httpError(error.message, 409, 'FINANCE_STATE_CONFLICT');
  }
  if ([51200, 51203, 51204, 51205, 51206, 51210, 51211, 51212, 51213, 51214, 51220].includes(number)) {
    return httpError(error.message, 400, 'PAYROLL_BUSINESS_RULE');
  }
  if ([52102, 52103, 52122].includes(number)) {
    return httpError(error.message, 400, 'PAYROLL_BUSINESS_RULE');
  }
  if (number === 52123) {
    return httpError(error.message, 404, 'NOT_FOUND');
  }
  if ([52104, 52124].includes(number)) {
    return httpError(error.message, 409, 'PAYROLL_STATE_CONFLICT');
  }
  if ([51201, 51202, 51207, 51208, 51209, 51215, 51216, 51217, 51218, 51219, 2601, 2627, 547].includes(number)) {
    return httpError(error.message, 409, 'PAYROLL_STATE_CONFLICT');
  }
  console.error('[gt-finance-payroll] SQL procedure failed:', error?.message || error);
  return httpError('No fue posible procesar la solicitud de negocio.', 500, 'BUSINESS_OPERATION_FAILED');
}

async function execute(procedure, inputs) {
  const request = getPool('antojados').request();
  for (const [name, type, value] of inputs) {
    request.input(name, type, value === undefined ? null : value);
  }
  try {
    return await request.execute(`antojados_core.${procedure}`);
  } catch (error) {
    throw normalizeSqlError(error, procedure);
  }
}

function expenseFrom(result) {
  return {
    expense: result.recordsets?.[0]?.[0] || null,
    lines: result.recordsets?.[1] || [],
    taxes: result.recordsets?.[2] || [],
  };
}

function payrollRunFrom(result) {
  return {
    payroll_run: result.recordsets?.[0]?.[0] || null,
    employees: result.recordsets?.[1] || [],
    concepts: result.recordsets?.[2] || [],
  };
}

const nvarchar = (length) => sql.NVarChar(length);
const expenseCreateInputs = (payload) => [
  ['instance_id', nvarchar(64), payload.instance_id],
  ['expense_number', nvarchar(64), payload.expense_number],
  ['source_type', nvarchar(30), payload.source_type],
  ['cfdi_uuid', sql.UniqueIdentifier, payload.cfdi_uuid],
  ['invoice_series', nvarchar(25), payload.invoice_series],
  ['invoice_number', nvarchar(40), payload.invoice_number],
  ['supplier_tax_id', nvarchar(20), payload.supplier_tax_id],
  ['supplier_name', nvarchar(254), payload.supplier_name],
  ['supplier_tax_regime', nvarchar(3), payload.supplier_tax_regime],
  ['cfdi_use', nvarchar(3), payload.cfdi_use],
  ['cfdi_payment_method', nvarchar(3), payload.cfdi_payment_method],
  ['cfdi_payment_form', nvarchar(2), payload.cfdi_payment_form],
  ['issued_at', sql.DateTime2(7), payload.issued_at],
  ['due_date', sql.Date, payload.due_date],
  ['category_code', nvarchar(64), payload.category_code],
  ['currency', sql.Char(3), payload.currency || 'MXN'],
  ['exchange_rate', sql.Decimal(18, 6), payload.exchange_rate ?? 1],
  ['xml_storage_key', nvarchar(1000), payload.xml_storage_key],
  ['pdf_storage_key', nvarchar(1000), payload.pdf_storage_key],
  ['notes', nvarchar(1000), payload.notes],
  ['created_by', nvarchar(64), payload.created_by],
  ['lines_json', sql.NVarChar(sql.MAX), JSON.stringify(payload.lines || [])],
  ['taxes_json', sql.NVarChar(sql.MAX), JSON.stringify(payload.taxes || [])],
];

function mapExpenseLine(row) {
  return expenseLineFields.reduce((mapped, field) => ({ ...mapped, [field]: row[field] }), {});
}

function mapExpenseTax(row) {
  return expenseTaxFields.reduce((mapped, field) => ({ ...mapped, [field]: row[field] }), {});
}

function mapExpense(row) {
  return expenseFields.reduce((mapped, field) => ({ ...mapped, [field]: row[field] }), {});
}

async function createExpense(payload) {
  const result = await execute('sp_fin_expense_create', expenseCreateInputs(payload));
  return expenseFrom(result);
}

async function getExpense(instanceId, expenseId) {
  const result = await execute('sp_fin_expense_get', [
    ['instance_id', nvarchar(64), instanceId],
    ['expense_id', nvarchar(64), expenseId],
  ]);
  const data = expenseFrom(result);
  return data.expense ? data : null;
}

async function listExpenses(filters) {
  const result = await execute('sp_fin_expense_list', [
    ['instance_id', nvarchar(64), filters.instance_id],
    ['status', nvarchar(24), filters.status],
    ['payment_status', nvarchar(24), filters.payment_status],
    ['from_date', sql.Date, filters.from_date],
    ['to_date', sql.Date, filters.to_date],
    ['limit', sql.Int, filters.limit ?? 100],
    ['offset', sql.Int, filters.offset ?? 0],
  ]);
  return { items: (result.recordsets?.[0] || []).map(mapExpense), total: result.recordsets?.[1]?.[0]?.total || 0 };
}

async function submitExpense(instanceId, expenseId) {
  const result = await execute('sp_fin_expense_submit', [
    ['instance_id', nvarchar(64), instanceId],
    ['expense_id', nvarchar(64), expenseId],
  ]);
  return expenseFrom(result);
}

async function reviewExpense(instanceId, expenseId, payload) {
  const result = await execute('sp_fin_expense_review', [
    ['instance_id', nvarchar(64), instanceId],
    ['expense_id', nvarchar(64), expenseId],
    ['decision', nvarchar(10), payload.decision],
    ['reviewed_by', nvarchar(64), payload.reviewed_by],
    ['rejection_reason', nvarchar(1000), payload.rejection_reason],
  ]);
  return expenseFrom(result);
}

async function markExpensePaid(instanceId, expenseId, payload) {
  const result = await execute('sp_fin_expense_mark_paid', [
    ['instance_id', nvarchar(64), instanceId],
    ['expense_id', nvarchar(64), expenseId],
    ['paid_by', nvarchar(64), payload.paid_by],
    ['paid_at', sql.DateTime2(7), payload.paid_at],
  ]);
  return expenseFrom(result);
}

async function createEmployee(payload) {
  const result = await execute('sp_adm_employee_create', [
    ['instance_id', nvarchar(64), payload.instance_id],
    ['employee_number', nvarchar(64), payload.employee_number],
    ['display_name', nvarchar(200), payload.display_name],
    ['hired_on', sql.Date, payload.hired_on],
    ['job_title', nvarchar(160), payload.job_title],
    ['linked_user_id', nvarchar(64), payload.linked_user_id],
    ['created_by', nvarchar(64), payload.created_by],
  ]);
  return result.recordset?.[0] || null;
}

async function getEmployee(instanceId, employeeId) {
  const result = await execute('sp_adm_employee_get', [
    ['instance_id', nvarchar(64), instanceId],
    ['employee_id', nvarchar(64), employeeId],
  ]);
  return result.recordset?.[0] || null;
}

async function listEmployees(filters) {
  const result = await execute('sp_adm_employee_list', [
    ['instance_id', nvarchar(64), filters.instance_id],
    ['employment_status', nvarchar(20), filters.employment_status],
    ['limit', sql.Int, filters.limit ?? 100],
    ['offset', sql.Int, filters.offset ?? 0],
  ]);
  return { items: result.recordsets?.[0] || [], total: result.recordsets?.[1]?.[0]?.total || 0 };
}

async function updateEmployee(instanceId, employeeId, payload) {
  const result = await execute('sp_adm_employee_update', [
    ['instance_id', nvarchar(64), instanceId],
    ['employee_id', nvarchar(64), employeeId],
    ['display_name', nvarchar(200), payload.display_name],
    ['job_title', nvarchar(160), payload.job_title],
    ['linked_user_id', nvarchar(64), payload.linked_user_id],
  ]);
  return result.recordset?.[0] || null;
}

async function terminateEmployee(instanceId, employeeId, endedOn) {
  const result = await execute('sp_adm_employee_terminate', [
    ['instance_id', nvarchar(64), instanceId],
    ['employee_id', nvarchar(64), employeeId],
    ['ended_on', sql.Date, endedOn],
  ]);
  return result.recordset?.[0] || null;
}

async function createPayrollEnrollment(instanceId, employeeId, payload) {
  const result = await execute('sp_adm_payroll_enrollment_create', [
    ['instance_id', nvarchar(64), instanceId],
    ['employee_id', nvarchar(64), employeeId],
    ['relation_type', nvarchar(16), payload.relation_type],
    ['effective_from', sql.Date, payload.effective_from],
    ['amount', sql.Decimal(19, 6), payload.amount],
    ['amount_period', nvarchar(30), payload.amount_period],
    ['payment_periodicity', nvarchar(30), payload.payment_periodicity],
    ['tax_legal_basis', nvarchar(200), payload.tax_legal_basis],
    ['election_evidence', nvarchar(1000), payload.election_evidence],
    ['sbc_daily_amount', sql.Decimal(19, 6), payload.sbc_daily_amount],
    ['sbc_evidence', nvarchar(1000), payload.sbc_evidence],
  ]);
  if (!result.recordset?.[0]?.relation_id) throw httpError('Respuesta inválida del alta de nómina.', 500, 'BUSINESS_OPERATION_FAILED');
  return result.recordset[0];
}

async function getPayrollEnrollment(instanceId, employeeId, asOf) {
  const result = await execute('sp_adm_payroll_enrollment_get', [
    ['instance_id', nvarchar(64), instanceId],
    ['employee_id', nvarchar(64), employeeId],
    ['as_of', sql.Date, asOf],
  ]);
  if (!result.recordset?.[0]) throw httpError('Respuesta inválida de consulta de nómina.', 500, 'BUSINESS_OPERATION_FAILED');
  return result.recordset[0];
}

async function createPayrollPeriod(payload) {
  const result = await execute('sp_adm_payroll_period_create', [
    ['instance_id', nvarchar(64), payload.instance_id],
    ['period_code', nvarchar(40), payload.period_code],
    ['periodicity', nvarchar(20), payload.periodicity],
    ['starts_on', sql.Date, payload.starts_on],
    ['ends_on', sql.Date, payload.ends_on],
    ['pay_date', sql.Date, payload.pay_date],
    ['created_by', nvarchar(64), payload.created_by],
  ]);
  return result.recordset?.[0] || null;
}

async function listPayrollPeriods(filters) {
  const result = await execute('sp_adm_payroll_period_list', [
    ['instance_id', nvarchar(64), filters.instance_id],
    ['period_id', nvarchar(64), filters.period_id],
    ['period_status', nvarchar(16), filters.period_status],
    ['limit', sql.Int, filters.limit ?? 100],
    ['offset', sql.Int, filters.offset ?? 0],
  ]);
  return result.recordset || [];
}

async function setPayrollPeriodStatus(instanceId, periodId, newStatus) {
  const result = await execute('sp_adm_payroll_period_set_status', [
    ['instance_id', nvarchar(64), instanceId],
    ['period_id', nvarchar(64), periodId],
    ['new_status', nvarchar(16), newStatus],
  ]);
  return result.recordset?.[0] || null;
}

async function createPayrollRun(instanceId, periodId, createdBy) {
  const result = await execute('sp_adm_payroll_run_create', [
    ['instance_id', nvarchar(64), instanceId],
    ['period_id', nvarchar(64), periodId],
    ['created_by', nvarchar(64), createdBy],
  ]);
  return payrollRunFrom(result);
}

async function recordPayrollItem(instanceId, payrollRunId, payload) {
  const result = await execute('sp_adm_payroll_item_record', [
    ['instance_id', nvarchar(64), instanceId],
    ['payroll_run_id', nvarchar(64), payrollRunId],
    ['employee_id', nvarchar(64), payload.employee_id],
    ['lines_json', sql.NVarChar(sql.MAX), JSON.stringify(payload.lines || [])],
  ]);
  return payrollRunFrom(result);
}

async function setPayrollRunStatus(instanceId, payrollRunId, payload) {
  const result = await execute('sp_adm_payroll_run_set_status', [
    ['instance_id', nvarchar(64), instanceId],
    ['payroll_run_id', nvarchar(64), payrollRunId],
    ['new_status', nvarchar(16), payload.new_status],
    ['actor_user_id', nvarchar(64), payload.actor_user_id],
  ]);
  return payrollRunFrom(result);
}

async function getPayrollRun(instanceId, payrollRunId) {
  const result = await execute('sp_adm_payroll_run_get', [
    ['instance_id', nvarchar(64), instanceId],
    ['payroll_run_id', nvarchar(64), payrollRunId],
  ]);
  return result.recordsets?.[0]?.[0] ? payrollRunFrom(result) : null;
}

module.exports = {
  createExpense,
  getExpense,
  listExpenses,
  submitExpense,
  reviewExpense,
  markExpensePaid,
  createEmployee,
  getEmployee,
  listEmployees,
  updateEmployee,
  createPayrollEnrollment,
  getPayrollEnrollment,
  terminateEmployee,
  createPayrollPeriod,
  listPayrollPeriods,
  setPayrollPeriodStatus,
  createPayrollRun,
  recordPayrollItem,
  setPayrollRunStatus,
  getPayrollRun,
};
