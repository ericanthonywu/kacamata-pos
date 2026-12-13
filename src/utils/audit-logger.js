const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '..', '..', 'logs');
const AUDIT_LOG_PATH = path.join(LOG_DIR, 'audit.log');

function getJakartaTimestamp() {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return wib.toISOString().replace('Z', '+07:00');
}

function getActorFromReq(req) {
  if (!req) return null;
  const user = req.session?.user || null;
  const forwarded = req.headers?.['x-forwarded-for'];
  const ip = typeof forwarded === 'string' && forwarded.length > 0
    ? forwarded.split(',')[0].trim()
    : (req.ip || req.socket?.remoteAddress || null);

  return {
    user_id: user?.id ?? null,
    username: user?.username ?? null,
    nama: user?.nama ?? null,
    hak_akses: user?.hak_akses ?? null,
    ip,
    user_agent: req.get ? req.get('user-agent') || null : null,
  };
}

async function auditLog(action, actor, target = {}, details = {}) {
  const entry = {
    timestamp: getJakartaTimestamp(),
    action,
    actor: actor || null,
    target,
    details,
  };
  const line = JSON.stringify(entry);
  console.log(`[AUDIT] ${line}`);

  try {
    await fs.promises.mkdir(LOG_DIR, { recursive: true });
    await fs.promises.appendFile(AUDIT_LOG_PATH, line + '\n', 'utf8');
  } catch (err) {
    console.error('[AUDIT_LOG_WRITE_ERROR]', err.message);
  }
}

module.exports = {
  auditLog,
  getActorFromReq,
  AUDIT_LOG_PATH,
};
