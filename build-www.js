// Copie les fichiers de la PWA dans www/ (dossier lu par Capacitor).
// index.html et src/core/backup.js sont obligatoires ; les autres fichiers sont facultatifs.
const fs = require('fs');
const path = require('path');

const root = __dirname;
const out = path.join(root, 'www');

for (const f of ['index.html', 'src/core/backup.js']) {
  const p = path.join(root, f);
  if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
    console.error(`ERREUR : ${f} est absent ou vide.`);
    process.exit(1);
  }
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);

const copied = [];
const skipped = [];
const files = [
  'index.html', 'sw.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png',
  'icon-512.png', 'icon-maskable-512.png', 'confidentialite.html',
];
for (const f of files) {
  const src = path.join(root, f);
  if (fs.existsSync(src) && fs.statSync(src).size > 0) {
    fs.copyFileSync(src, path.join(out, f));
    copied.push(f);
  } else {
    skipped.push(f);
  }
}

fs.cpSync(path.join(root, 'src'), path.join(out, 'src'), { recursive: true });
copied.push('src/');

console.log('www/ prêt :', copied.join(', '));
if (skipped.length) console.log('Fichiers facultatifs absents ou vides (ignorés) :', skipped.join(', '));
