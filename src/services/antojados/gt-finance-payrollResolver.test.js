'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const shared = require('./_shared');

test('finance and payroll resolvers call the expected procedures and preserve result sets', async (t) => {
  const calls = [];
  t.mock.method(shared, 'getPool', name => {
    assert.equal(name, 'antojados');
    const inputs = {};
    return {
      request() {
        return {
          input(key, _type, value) { inputs[key] = value; return this; },
          async execute(procedure) {
            calls.push({ procedure, inputs });
            if (procedure.endsWith('sp_fin_expense_create')) {
              return { recordsets: [[{ expense_id: 'expense-1' }], [{ line_number: 1 }], []] };
            }
            if (procedure.endsWith('sp_adm_payroll_item_record')) {
              return { recordsets: [[{ payroll_run_id: 'run-1' }], [{ employee_id: 'employee-1' }], [{ amount: 10 }]] };
            }
            if (procedure.endsWith('sp_fin_expense_list')) {
              return { recordsets: [[{ expense_id: 'expense-1', total_amount: 10 }], [{ total: 1 }]] };
            }
            throw new Error('Unexpected procedure');
          },
        };
      },
    };
  });
  delete require.cache[require.resolve('./gt-finance-payrollResolver')];
  const resolver = require('./gt-finance-payrollResolver');
  t.after(() => delete require.cache[require.resolve('./gt-finance-payrollResolver')]);

  const expense = await resolver.createExpense({
    instance_id: 'instance-1', expense_number: 'expense-1', source_type: 'manual',
    supplier_name: 'Proveedor', issued_at: '2026-11-14', category_code: 'general',
    lines: [{ line_number: 1, description: 'Servicio', quantity: 1, unit_price: 10, discount_amount: 0 }],
  });
  assert.equal(expense.expense.expense_id, 'expense-1');
  assert.equal(expense.lines.length, 1);
  assert.equal(calls[0].procedure, 'antojados_core.sp_fin_expense_create');
  assert.equal(JSON.parse(calls[0].inputs.lines_json)[0].unit_price, 10);
  assert.deepEqual(JSON.parse(calls[0].inputs.taxes_json), []);

  const list = await resolver.listExpenses({ instance_id: 'instance-1' });
  assert.equal(list.total, 1);
  assert.equal(list.items[0].total_amount, 10);
  assert.equal(calls[1].inputs.limit, 100);

  const run = await resolver.recordPayrollItem('instance-1', 'run-1', {
    employee_id: 'employee-1',
    lines: [{ line_number: 1, concept_code: 'salary', concept_name: 'Salario', line_type: 'earning', quantity: 1, amount: 10 }],
  });
  assert.equal(calls[2].procedure, 'antojados_core.sp_adm_payroll_item_record');
  assert.equal(JSON.parse(calls[2].inputs.lines_json)[0].amount, 10);
  assert.equal(run.payroll_run.payroll_run_id, 'run-1');
  assert.equal(run.employees[0].employee_id, 'employee-1');
  assert.equal(run.concepts[0].amount, 10);
});

test('duplicate payroll identifiers return a payroll conflict', async (t) => {
  t.mock.method(shared, 'getPool', () => ({
    request: () => ({
      input() { return this; },
      async execute() { throw Object.assign(new Error('duplicate'), { number: 2627 }); },
    }),
  }));
  delete require.cache[require.resolve('./gt-finance-payrollResolver')];
  const resolver = require('./gt-finance-payrollResolver');
  t.after(() => delete require.cache[require.resolve('./gt-finance-payrollResolver')]);
  await assert.rejects(resolver.createEmployee({
    instance_id: 'instance-1', employee_number: '1', display_name: 'Ejemplo', hired_on: '2026-01-01',
  }), { status: 409, code: 'PAYROLL_STATE_CONFLICT' });
});

test('enrollment overlap is returned as a conflict', async (t) => {
  t.mock.method(shared, 'getPool', () => ({
    request: () => ({
      input() { return this; },
      async execute() { throw Object.assign(new Error('Existe una relación vigente.'), { number: 52104 }); },
    }),
  }));
  delete require.cache[require.resolve('./gt-finance-payrollResolver')];
  const resolver = require('./gt-finance-payrollResolver');
  t.after(() => delete require.cache[require.resolve('./gt-finance-payrollResolver')]);
  await assert.rejects(resolver.createPayrollEnrollment('i1', 'e1', {}), {
    status: 409, code: 'PAYROLL_STATE_CONFLICT', message: 'Existe una relación vigente.',
  });
});

test('employee user links must be managed in GT security', async (t) => {
  t.mock.method(shared, 'getPool', () => ({
    request: () => ({
      input() { return this; },
      async execute() {
        throw Object.assign(new Error('El usuario GT se relaciona desde seguridad, no desde empleados.'), { number: 51220 });
      },
    }),
  }));
  delete require.cache[require.resolve('./gt-finance-payrollResolver')];
  const resolver = require('./gt-finance-payrollResolver');
  t.after(() => delete require.cache[require.resolve('./gt-finance-payrollResolver')]);
  await assert.rejects(resolver.updateEmployee('instance-1', 'employee-1', {
    display_name: 'Ejemplo', linked_user_id: 'social-user',
  }), { status: 400, code: 'PAYROLL_BUSINESS_RULE' });
});

test('payroll lookup reports overlapping effective dates as a conflict', async (t) => {
  t.mock.method(shared, 'getPool', () => ({
    request: () => ({
      input() { return this; },
      async execute() { throw Object.assign(new Error('Vigencias superpuestas.'), { number: 52124 }); },
    }),
  }));
  delete require.cache[require.resolve('./gt-finance-payrollResolver')];
  const resolver = require('./gt-finance-payrollResolver');
  t.after(() => delete require.cache[require.resolve('./gt-finance-payrollResolver')]);
  await assert.rejects(resolver.getPayrollEnrollment('i1', 'e1', '2026-11-16'), {
    status: 409, code: 'PAYROLL_STATE_CONFLICT',
  });
});
