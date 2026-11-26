'use strict';

const { sql } = require('./_shared');

async function withPostTransaction(pool, operation) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await operation(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    try {
      await transaction.rollback();
    } catch (rollbackError) {
      console.error('[publish] No se pudo revertir la transacción:', rollbackError.message);
    }
    throw error;
  }
}

module.exports = { withPostTransaction };
