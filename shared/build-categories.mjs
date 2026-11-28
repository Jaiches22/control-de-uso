// Genera los archivos de categorías (adult.bin y gambling.bin) a partir de las listas públicas de
// Block List Project (licencia MIT): https://github.com/blocklistproject/Lists
// Uso: node shared/build-categories.mjs <carpeta de salida> [<otra carpeta>...]
// Con CDU_CATEGORY_SOURCE=<carpeta> lee porn.txt y gambling.txt de esa carpeta en vez de descargarlas (pruebas).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SOURCES = {
  'adult.bin': 'https://raw.githubusercontent.com/blocklistproject/Lists/master/alt-version/porn-nl.txt',
  'gambling.bin': 'https://raw.githubusercontent.com/blocklistproject/Lists/master/alt-version/gambling-nl.txt',
};
const LOCAL = { 'adult.bin': 'porn.txt', 'gambling.bin': 'gambling.txt' };
const MIN_ENTRIES = { 'adult.bin': 100_000, 'gambling.bin': 20_000 };

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;
function fnv1a64(text) {
  let h = OFFSET;
  for (const byte of Buffer.from(text, 'utf8')) {
    h ^= BigInt(byte);
    h = (h * PRIME) & MASK;
  }
  return BigInt.asIntN(64, h);
}

const outDirs = process.argv.slice(2);
if (outDirs.length === 0) {
  console.error('Uso: node shared/build-categories.mjs <carpeta de salida> [...]');
  process.exit(1);
}
const sourceDir = process.env.CDU_CATEGORY_SOURCE;

for (const [file, url] of Object.entries(SOURCES)) {
  let text;
  if (sourceDir) {
    text = await readFile(path.join(sourceDir, LOCAL[file]), 'utf8');
  } else {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`No se pudo descargar ${url}: ${res.status}`);
    text = await res.text();
  }
  const domains = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().toLowerCase().replace(/^www\./, '');
    if (!line || line.startsWith('#') || !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(line)) continue;
    domains.add(line);
  }
  if (!sourceDir && domains.size < MIN_ENTRIES[file]) {
    throw new Error(`${file}: solo ${domains.size} dominios; la lista parece rota, no la uso.`);
  }
  const hashes = BigInt64Array.from(domains, fnv1a64).sort();
  // Sin duplicados, por si dos dominios distintos dieran el mismo hash.
  let n = 0;
  for (let i = 0; i < hashes.length; i++) if (i === 0 || hashes[i] !== hashes[n - 1]) hashes[n++] = hashes[i];
  const buf = Buffer.from(hashes.buffer, 0, n * 8);
  for (const dir of outDirs) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, file), buf);
  }
  console.log(`${file}: ${n} dominios`);
}
