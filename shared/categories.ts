// Categorías de webs (apuestas y adultos) a partir de listas públicas de dominios.
// Cada lista se guarda como un archivo binario con los hashes FNV-1a de 64 bits de sus dominios, ordenados,
// para buscar rápido sin cargar cientos de miles de textos. La app de Android usa el mismo formato (Categories.kt).

export const CATEGORIES = {
  cat_adult: { label: 'Webs para adultos', file: 'adult.bin' },
  cat_gambling: { label: 'Webs de apuestas', file: 'gambling.bin' },
} as const;
export type CategoryId = keyof typeof CATEGORIES;
export const CATEGORY_IDS = Object.keys(CATEGORIES) as CategoryId[];

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

/** FNV-1a de 64 bits sobre el texto en UTF-8, como entero con signo (igual que un Long de Kotlin). */
export function fnv1a64(text: string): bigint {
  let h = OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= BigInt(byte);
    h = (h * PRIME) & MASK;
  }
  return BigInt.asIntN(64, h);
}

/** Conjunto ordenado de hashes con búsqueda binaria. */
export class HashSet64 {
  private readonly hashes: BigInt64Array;
  constructor(buffer: ArrayBuffer) { this.hashes = new BigInt64Array(buffer); }
  get size(): number { return this.hashes.length; }
  has(h: bigint): boolean {
    let lo = 0;
    let hi = this.hashes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = this.hashes[mid];
      if (v === h) return true;
      if (v < h) lo = mid + 1; else hi = mid - 1;
    }
    return false;
  }
}

/** El dominio y sus dominios padre (sin llegar al último nivel): a.b.ejemplo.com → [a.b.ejemplo.com, b.ejemplo.com, ejemplo.com]. */
export function domainAndParents(host: string): string[] {
  const parts = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i <= parts.length - 2; i++) out.push(parts.slice(i).join('.'));
  return out;
}

export type Classifier = (host: string) => CategoryId | null;

export function makeClassifier(sets: Partial<Record<CategoryId, HashSet64>>): Classifier {
  return (host) => {
    const candidates = domainAndParents(host).map(fnv1a64);
    for (const id of CATEGORY_IDS) {
      const set = sets[id];
      if (set && candidates.some((h) => set.has(h))) return id;
    }
    return null;
  };
}
