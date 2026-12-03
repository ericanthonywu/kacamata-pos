/**
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
  await knex.schema.createTable('transfer_stock_masuk', (t) => {
    t.increments('id').primary();
    t.date('tanggal').notNullable();
    t.string('time', 20);
    t.string('source', 100).notNullable().defaultTo('Gudang KL');
    t.text('notes');
    t.integer('total_items').notNullable().defaultTo(0);
    t.integer('total_qty').notNullable().defaultTo(0);
    t.timestamp('created_at').defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('transfer_stock_masuk_detail', (t) => {
    t.increments('id').primary();
    t.integer('transfer_stock_masuk_id')
      .notNullable()
      .references('id')
      .inTable('transfer_stock_masuk')
      .onDelete('CASCADE');
    t.integer('barang_id');
    t.string('nama_barang', 255).notNullable();
    t.integer('qty').notNullable();
    t.integer('old_qty');
    t.integer('new_qty');
  });
};

/**
 * @param { import("knex").Knex } knex
 */
exports.down = async function (knex) {
  await knex.schema.dropTableIfExists('transfer_stock_masuk_detail');
  await knex.schema.dropTableIfExists('transfer_stock_masuk');
};
