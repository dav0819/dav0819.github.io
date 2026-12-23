// Crea gli abbinamenti del Babbo Natale Segreto. Si esegue UNA volta, dal tuo computer:
//   npm install firebase-admin
//   node estrazione.js
// Servono, in questa cartella: serviceAccount.json e partecipanti.csv
// (colonne: nome,cognome,telefono,sesso).
const fs = require('fs');
const { randomInt } = require('crypto');

const shuffle = list => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// Mette tutti in un unico giro casuale in cui M e F si alternano il più possibile:
// ognuno regala a chi lo segue, quindi nessuno pesca sé stesso.
function abbina(people) {
  let few = shuffle(people.filter(p => p.sesso === 'M'));
  let many = shuffle(people.filter(p => p.sesso === 'F'));
  if (few.length > many.length) [few, many] = [many, few];
  let ring = many;
  if (few.length) {
    const blocks = few.map((p, i) => [p, many[i]]);
    many.slice(few.length).forEach(p => blocks[randomInt(blocks.length)].push(p));
    ring = blocks.flat();
  }
  return ring.map((giver, i) => [giver, ring[(i + 1) % ring.length]]);
}

function leggiLista(file) {
  const rows = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    .split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(1);
  const phones = new Set();
  return rows.map((row, i) => {
    const [nome, cognome, telefono, sesso] = row.split(/[,;]/).map(s => s.trim());
    const s = (sesso || '').toUpperCase();
    if (!nome || !/^\+\d{10,15}$/.test(telefono) || !['M', 'F'].includes(s)) {
      throw new Error('Riga ' + (i + 2) + ' non valida: ' + row);
    }
    if (phones.has(telefono)) throw new Error('Numero ripetuto: ' + telefono);
    phones.add(telefono);
    return { nome, cognome, telefono, sesso: s };
  });
}

async function main() {
  const admin = require('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(require('./serviceAccount.json')) });
  const db = admin.firestore();
  const people = leggiLista('partecipanti.csv');
  if (people.length < 2) throw new Error('Servono almeno due persone.');

  const redo = process.argv.includes('--rifai');
  if (!redo && !(await db.collection('matches').limit(1).get()).empty) {
    throw new Error('Gli abbinamenti esistono già. Per rifarli da zero: node estrazione.js --rifai');
  }

  // Riusa gli identificativi delle persone già presenti nel database
  const invites = new Map((await db.collection('invites').get()).docs.map(d => [d.id, d.data().poolId]));
  let next = 0;
  const used = new Set(invites.values());
  for (const p of people) {
    p.id = invites.get(p.telefono);
    if (p.id) continue;
    do p.id = 'p' + String(++next).padStart(2, '0'); while (used.has(p.id));
    used.add(p.id);
  }

  // Toglie dal database chi non è più nella lista
  const ids = new Set(people.map(p => p.id)), phones = new Set(people.map(p => p.telefono));
  const batch = db.batch();
  for (const name of ['pool', 'matches', 'invites']) {
    const keep = name === 'invites' ? phones : ids;
    (await db.collection(name).get()).docs.filter(d => !keep.has(d.id)).forEach(d => batch.delete(d.ref));
  }
  const pairs = abbina(people);
  const full = p => (p.nome + ' ' + p.cognome).trim();
  for (const [giver, receiver] of pairs) {
    batch.set(db.doc('pool/' + giver.id), { nome: giver.nome, cognome: giver.cognome, name: full(giver) });
    batch.set(db.doc('invites/' + giver.telefono), { poolId: giver.id });
    batch.set(db.doc('matches/' + giver.id), { receiverName: full(receiver) });
  }
  await batch.commit();
  const mixed = pairs.filter(([a, b]) => a.sesso !== b.sesso).length;
  console.log('Fatto: ' + people.length + ' persone, ' + mixed + ' abbinamenti misti.');
}

module.exports = { abbina, leggiLista };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
