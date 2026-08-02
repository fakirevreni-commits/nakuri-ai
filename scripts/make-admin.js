const db = require('../services/db');
const config = require('../services/config');

const usage = () => {
  console.log('Kullanım:');
  console.log('  node scripts/make-admin.js <email> [owner|admin]');
  console.log('  Örnek: node scripts/make-admin.js dmcaron@gmail.com owner');
  process.exit(1);
};

const email = process.argv[2];
const role = (process.argv[3] || 'admin').toLowerCase();
if (!email) usage();
if (!['owner', 'admin'].includes(role)) usage();

const user = db.findUserByEmail(email);
if (!user) {
  console.log(`Kullanıcı bulunamadı: ${email}`);
  process.exit(1);
}

const target = role === 'owner' ? 'owner' : 'admin';

if (user.role === 'owner' && target !== 'owner') {
  console.log('Bu kullanıcı zaten owner; rolü düşürülemez.');
  process.exit(1);
}

db.setUserRole(user.id, target);
db.logAudit({ userId: user.id, action: 'set_role', detail: `${email} -> ${target} (make-admin scripti)` });
console.log(`✓ ${email} kullanıcısı "${target}" rolüne atandı`);
