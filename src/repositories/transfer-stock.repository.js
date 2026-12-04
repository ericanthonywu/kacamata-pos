const db = require('../config/database');

const HEADER_TABLE = 'transfer_stock_masuk';
const DETAIL_TABLE = 'transfer_stock_masuk_detail';

function formatDateOnly(val) {
  if (!val) return '';
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

exports.createIncomingRecord = async function (headerData, detailsData, trx) {
  const conn = trx || db;
  const [header] = await conn(HEADER_TABLE).insert(headerData).returning('*');

  if (Array.isArray(detailsData) && detailsData.length > 0) {
    const rows = detailsData.map((d) => ({
      ...d,
      transfer_stock_masuk_id: header.id,
    }));
    await conn(DETAIL_TABLE).insert(rows);
  }

  return header;
};

exports.findAllIncoming = async function () {
  const headers = await db(HEADER_TABLE)
    .select('*')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc');

  if (headers.length === 0) return [];

  const ids = headers.map((h) => h.id);
  const details = await db(DETAIL_TABLE)
    .select(
      `${DETAIL_TABLE}.*`,
      'barang.sph_r as b_sph_r',
      'barang.cyl_r as b_cyl_r',
      'barang.add_r as b_add_r',
      'barang.sph_l as b_sph_l',
      'barang.cyl_l as b_cyl_l',
      'barang.add_l as b_add_l'
    )
    .leftJoin('barang', `${DETAIL_TABLE}.barang_id`, 'barang.id')
    .whereIn(`${DETAIL_TABLE}.transfer_stock_masuk_id`, ids)
    .orderBy(`${DETAIL_TABLE}.id`, 'asc');

  const detailMap = new Map();
  for (const d of details) {
    if (!detailMap.has(d.transfer_stock_masuk_id)) {
      detailMap.set(d.transfer_stock_masuk_id, []);
    }
    detailMap.get(d.transfer_stock_masuk_id).push(d);
  }

  return headers.map((h) => ({
    ...h,
    tanggal: formatDateOnly(h.tanggal),
    items: detailMap.get(h.id) || [],
  }));
};
