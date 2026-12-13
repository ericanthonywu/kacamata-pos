const db = require('../config/database');
const penjualanRepo = require('../repositories/penjualan.repository');
const penjualanDetailRepo = require('../repositories/penjualan-detail.repository');
const pembayaranPenjualanRepo = require('../repositories/pembayaran-penjualan.repository');
const kasRepo = require('../repositories/kas.repository');
const komisiSalesRepo = require('../repositories/komisi-sales.repository');
const penjualanReturRepo = require('../repositories/penjualan-retur.repository');
const penjualanReturDetailRepo = require('../repositories/penjualan-retur-detail.repository');
const barangRepo = require('../repositories/barang.repository');
const salesRepo = require('../repositories/sales.repository');
const { buildKomisiRows } = require('../utils/komisi.helper');
const { todayStr } = require('../utils/date.helper');
const { auditLog } = require('../utils/audit-logger');

exports.getAll = function () { return penjualanRepo.findAll(); };
exports.getDatatablesData = function (params) { return penjualanRepo.getDatatablesData(params); };
exports.getPelunasanDpDatatables = function (params) { return penjualanRepo.getPelunasanDpDatatablesData(params); };

exports.getById = async function (id) {
  const penjualan = await penjualanRepo.findById(id);
  if (!penjualan) return null;
  const [detail, pembayaran] = await Promise.all([
    penjualanDetailRepo.findByPenjualanId(id),
    pembayaranPenjualanRepo.findByPenjualanId(id),
  ]);
  return { ...penjualan, detail, pembayaran };
};

exports.getByNoNota = async function (noNota) {
  const penjualan = await penjualanRepo.findByNoNota(noNota);
  if (!penjualan) return null;
  const res = await exports.getById(penjualan.id);
  if (!res) return null;
  return { ...res, store_name: 'OPTIK SENTRAL KETAPANG' };
};

exports.create = async function (data, userId, actor = null) {
  if (!data.items || data.items.length === 0)
    throw Object.assign(new Error('Minimal satu item harus diisi'), { status: 400 });

  const items = data.items.filter(i => i.barang_id || i.tipe === 'lain_lain');

  // --- Stock validation (batched in 1 query) ---
  const qtyMap = {};
  for (const item of items) {
    if (item.barang_id) {
      const id = parseInt(item.barang_id, 10);
      qtyMap[id] = (qtyMap[id] || 0) + (parseInt(item.jumlah, 10) || 1);
    }
  }

  const barangIds = Object.keys(qtyMap).map(id => parseInt(id, 10));
  const existingBarangList = barangIds.length > 0 ? await barangRepo.findByIds(barangIds) : [];
  const barangMap = new Map(existingBarangList.map(b => [b.id, b]));

  for (const barangId of barangIds) {
    if (!barangMap.has(barangId))
      throw Object.assign(new Error(`Barang dengan ID ${barangId} tidak ditemukan`), { status: 400 });
  }

  // --- Hitung subtotal + kumpulkan warning stok kosong ---
  let subtotal = 0;
  const warnings = [];
  for (const item of items) {
    subtotal += ((parseFloat(item.harga) || 0) - (parseFloat(item.diskon) || 0)) * (parseInt(item.jumlah, 10) || 1);
    const barang = item.barang_id ? barangMap.get(parseInt(item.barang_id, 10)) : null;
    if (barang && barang.qty <= 0)
      warnings.push(`Pemberitahuan: Stok barang "${barang.nama_barang}" saat ini sedang kosong (0). Transaksi tetap berhasil dicatat.`);
  }

  const bpjsAmount = parseFloat(data.bpjs) || 0;
  const total = subtotal - bpjsAmount;

  // Normalisasi status: DP yang sama dengan total tagihan otomatis menjadi lunas
  let statusBayar = data.status_bayar || 'lunas';
  let dpAmount = parseFloat(data.dp) || 0;
  if (statusBayar === 'dp') {
    if (dpAmount < 0)
      throw Object.assign(new Error('Jumlah DP tidak valid'), { status: 400 });
    if (dpAmount > total)
      throw Object.assign(new Error('Jumlah DP tidak boleh melebihi total tagihan'), { status: 400 });
    if (total > 0 && dpAmount === total) {
      statusBayar = 'lunas';
      dpAmount = 0;
    }
  }

  // Pre-fetch sales jika status lunas (minimasi durasi transaksi)
  let salesRecord = null;
  if (data.sales_id && statusBayar === 'lunas')
    salesRecord = await salesRepo.findById(data.sales_id);
  const no_nota = await penjualanRepo.generateNotaNumber(data.is_b2b);

  const penjualanData = {
    no_nota,
    pelanggan_id: data.pelanggan_id || null,
    sales_id: data.sales_id || null,
    created_by: userId === 0 ? null : userId,
    order_date: data.order_date || todayStr(),
    tanggal_selesai: data.tanggal_selesai || null,
    biaya: 0,
    subtotal,
    bpjs: bpjsAmount,
    total,
    status_bayar: statusBayar,
    dp: dpAmount,
    sph_r: data.sph_r || null,
    sph_l: data.sph_l || null,
    cyl_r: data.cyl_r || null,
    cyl_l: data.cyl_l || null,
    axis_r: data.axis_r || null,
    axis_l: data.axis_l || null,
    add_r: data.add_r || null,
    add_l: data.add_l || null,
    pd: data.pd || null,
    is_b2b: data.is_b2b || false,
    metode_bayar_id: data.metode_bayar || null,
  };

  const penjualan = await db.transaction(async (trx) => {
    // 1. Insert penjualan
    const createdPenjualan = await penjualanRepo.insert(trx, penjualanData);

    // 2. Insert detail items
    const detailRows = items.map(item => {
      let tipe = item.tipe || 'lain_lain';
      if ((!item.tipe || item.tipe === 'lain_lain') && item.barang_id && barangMap.has(parseInt(item.barang_id, 10))) {
        const b = barangMap.get(parseInt(item.barang_id, 10));
        if (b && b.kategori_nama) {
          const kn = b.kategori_nama.toLowerCase();
          if (kn.includes('frame')) tipe = 'frame';
          else if (kn.includes('lensa')) tipe = 'lensa';
          else if (kn.includes('softlens')) tipe = 'softlens';
          else if (kn.includes('aksesoris')) tipe = 'aksesoris';
          else tipe = kn.replace(/\s+/g, '_');
        }
      }
      return {
        penjualan_id: createdPenjualan.id,
        tipe: tipe,
        barang_id: item.barang_id,
        harga: item.harga || 0,
        diskon: item.diskon || 0,
        jumlah: item.jumlah || 1,
        keterangan: item.keterangan || null,
      };
    });
    await penjualanDetailRepo.insertMany(trx, detailRows);

    // 3. Decrement stock (grouped by unique barang)
    for (const [barangIdStr, totalQty] of Object.entries(qtyMap))
      await barangRepo.decrementQty(parseInt(barangIdStr, 10), totalQty, trx);

    // 4. Auto-create first payment + kas record
    if (penjualanData.status_bayar === 'lunas') {
      const pp = await pembayaranPenjualanRepo.insert(trx, {
        penjualan_id: createdPenjualan.id,
        tanggal_bayar: penjualanData.order_date,
        jumlah_bayar: penjualanData.total,
        keterangan: 'Pembayaran lunas',
        metode_bayar_id: penjualanData.metode_bayar_id,
      });
      await kasRepo.insert(trx, {
        tipe: 'masuk', kategori: 'pembayaran_lunas', jumlah: penjualanData.total,
        tanggal: penjualanData.order_date, referensi_id: pp.id, referensi_tipe: 'pembayaran_penjualan',
        penjualan_id: createdPenjualan.id, no_referensi: penjualanData.no_nota, keterangan: 'Pembayaran lunas',
        metode_bayar_id: penjualanData.metode_bayar_id,
      });
    } else if (penjualanData.status_bayar === 'dp' && penjualanData.dp > 0) {
      const pp = await pembayaranPenjualanRepo.insert(trx, {
        penjualan_id: createdPenjualan.id,
        tanggal_bayar: penjualanData.order_date,
        jumlah_bayar: penjualanData.dp,
        keterangan: 'Down Payment',
        metode_bayar_id: penjualanData.metode_bayar_id,
      });
      await kasRepo.insert(trx, {
        tipe: 'masuk', kategori: 'down_payment', jumlah: penjualanData.dp,
        tanggal: penjualanData.order_date, referensi_id: pp.id, referensi_tipe: 'pembayaran_penjualan',
        penjualan_id: createdPenjualan.id, no_referensi: penjualanData.no_nota, keterangan: 'Down Payment',
        metode_bayar_id: penjualanData.metode_bayar_id,
      });
    }

    // 5. Save komisi sales
    if (salesRecord) {
      const komisiRows = buildKomisiRows(createdPenjualan.id, salesRecord, detailRows);
      await komisiSalesRepo.insertMany(trx, komisiRows);
    }

    return createdPenjualan;
  });

  const result = await exports.getById(penjualan.id);
  result.warnings = warnings;

  await auditLog(
    'PENJUALAN_CREATE',
    actor || { user_id: userId ?? null },
    { entity: 'penjualan', id: penjualan.id, no_nota: penjualan.no_nota },
    {
      order_date: penjualan.order_date,
      total: parseFloat(penjualan.total),
      dp: parseFloat(penjualan.dp || 0),
      status_bayar: penjualan.status_bayar,
      is_b2b: Boolean(penjualan.is_b2b),
      item_count: items.length,
    }
  );

  return result;
};

exports.del = async function (id, actor = null) {
  const snapshot = await db.transaction(async (trx) => {
    const existing = await penjualanRepo.findByIdWithTrx(trx, id);
    if (!existing) return null;

    // 1. Revert and delete retur
    const returIds = await penjualanReturRepo.pluckIdsByPenjualanId(trx, id);
    if (returIds.length > 0) {
      const returDetails = await penjualanReturDetailRepo.findRawByReturIds(trx, returIds);
      for (const rd of returDetails) {
        if (rd.barang_id) {
          await barangRepo.decrementQty(rd.barang_id, rd.jumlah, trx);
        }
      }
      await penjualanReturDetailRepo.deleteByReturIds(trx, returIds);
      await penjualanReturRepo.deleteByIds(trx, returIds);
    }

    // 2. Revert and delete penjualan details
    const details = await penjualanDetailRepo.findRawByPenjualanId(id, trx);
    for (const d of details) {
      if (d.barang_id) {
        await barangRepo.incrementQty(d.barang_id, d.jumlah, trx);
      }
    }
    await penjualanDetailRepo.deleteByPenjualanId(trx, id);

    // 3. Delete related records and main record
    await komisiSalesRepo.deleteByPenjualanId(trx, id);
    await kasRepo.deleteByPenjualanId(trx, id);
    await pembayaranPenjualanRepo.deleteByPenjualanId(trx, id);
    await penjualanRepo.deleteById(trx, id);

    return { existing, deleted_retur_count: returIds.length, deleted_detail_count: details.length };
  });

  if (!snapshot) {
    await auditLog('PENJUALAN_DELETE_NOT_FOUND', actor, { entity: 'penjualan', id });
    return;
  }

  await auditLog(
    'PENJUALAN_DELETE',
    actor,
    { entity: 'penjualan', id: snapshot.existing.id, no_nota: snapshot.existing.no_nota },
    {
      order_date: snapshot.existing.order_date,
      total: parseFloat(snapshot.existing.total),
      dp: parseFloat(snapshot.existing.dp || 0),
      status_bayar: snapshot.existing.status_bayar,
      is_b2b: Boolean(snapshot.existing.is_b2b),
      deleted_retur_count: snapshot.deleted_retur_count,
      deleted_detail_count: snapshot.deleted_detail_count,
    }
  );
};

exports.updateMetodePembayaran = async function (id, metode_bayar_id, actor = null) {
  await db.transaction(async (trx) => {
    const val = metode_bayar_id || null;
    await penjualanRepo.update(trx, id, { metode_bayar_id: val });
    await pembayaranPenjualanRepo.updateMetodeBayarWhereNull(trx, id, val);
    await kasRepo.updateMetodeBayarWhereNull(trx, id, val);
  });

  await auditLog(
    'PENJUALAN_UPDATE_METODE',
    actor,
    { entity: 'penjualan', id },
    { metode_bayar_id: metode_bayar_id || null }
  );
};
