// Icons by name, from the Lucide set that ships with this server (ISC license).
// Works offline; the plugin itself has no network access.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

interface IconSet {
  /** hidden: withdrawn by Lucide, such as brand logos. Still works by name. */
  icons: Record<string, { body: string; hidden?: boolean }>;
  aliases?: Record<string, { parent: string }>;
  width: number;
  height: number;
}

let loaded: IconSet | undefined;

function iconSet(): IconSet {
  if (!loaded) {
    const path = createRequire(import.meta.url).resolve("@iconify-json/lucide/icons.json");
    loaded = JSON.parse(readFileSync(path, "utf8")) as IconSet;
  }
  return loaded;
}

/** What people call things, in English and Indonesian, against what Lucide calls them. */
export const SYNONYMS: Record<string, string[]> = {
  account: ["user"], akun: ["user"], pengguna: ["user", "users"], profil: ["user"], profile: ["user"], person: ["user"], people: ["users"], avatar: ["circle-user", "user"],
  cari: ["search"], find: ["search"], pencarian: ["search"],
  hapus: ["trash", "trash-2"], delete: ["trash", "trash-2"], remove: ["trash", "minus", "x"], sampah: ["trash"],
  tambah: ["plus"], add: ["plus"], new: ["plus"], buat: ["plus"], kurang: ["minus"],
  edit: ["pencil", "square-pen"], ubah: ["pencil"], tulis: ["pencil"],
  pengaturan: ["settings"], setelan: ["settings"], gear: ["settings"], preferences: ["settings", "sliders-horizontal"],
  beranda: ["house"], rumah: ["house"], home: ["house"],
  keluar: ["log-out"], logout: ["log-out"], masuk: ["log-in"], login: ["log-in"], signin: ["log-in"],
  notifikasi: ["bell"], notification: ["bell"], keranjang: ["shopping-cart"], cart: ["shopping-cart"], belanja: ["shopping-bag", "shopping-cart"],
  bayar: ["credit-card", "wallet"], pembayaran: ["credit-card"], payment: ["credit-card"], uang: ["banknote"], money: ["banknote", "coins"], dompet: ["wallet"], tagihan: ["receipt"], invoice: ["receipt"],
  kalender: ["calendar"], jadwal: ["calendar"], tanggal: ["calendar"], date: ["calendar"], waktu: ["clock"], jam: ["clock"], time: ["clock"], riwayat: ["history"],
  unduh: ["download"], unggah: ["upload"], kunci: ["lock", "key"], password: ["lock", "key-round"], sandi: ["lock", "key-round"], keamanan: ["shield"], security: ["shield"],
  surel: ["mail"], email: ["mail"], pesan: ["message-circle", "mail"], chat: ["message-circle"], message: ["message-circle"], telepon: ["phone"], call: ["phone"], ponsel: ["smartphone"], mobile: ["smartphone"],
  lokasi: ["map-pin"], location: ["map-pin"], alamat: ["map-pin"], address: ["map-pin"], peta: ["map"],
  gambar: ["image"], foto: ["image", "camera"], photo: ["image", "camera"], picture: ["image"], kamera: ["camera"], berkas: ["file"], dokumen: ["file-text"], document: ["file-text"], folder: ["folder"],
  simpan: ["save", "bookmark"], favorit: ["heart", "star"], favorite: ["heart", "star"], suka: ["heart", "thumbs-up"], like: ["heart", "thumbs-up"], bintang: ["star"], rating: ["star"],
  peringatan: ["triangle-alert"], warning: ["triangle-alert"], alert: ["triangle-alert", "circle-alert"], error: ["circle-x", "circle-alert"], gagal: ["circle-x"], berhasil: ["circle-check"], success: ["circle-check"], selesai: ["check", "circle-check"], done: ["check", "circle-check"], centang: ["check"],
  informasi: ["info"], bantuan: ["circle-help", "life-buoy"], help: ["circle-help", "life-buoy"], question: ["circle-help"],
  tutup: ["x"], close: ["x"], cancel: ["x"], batal: ["x"], lainnya: ["ellipsis"], more: ["ellipsis", "ellipsis-vertical"], hamburger: ["menu"], saring: ["funnel", "list-filter"], filter: ["funnel", "list-filter"], urutkan: ["arrow-up-down"], sort: ["arrow-up-down"],
  bagikan: ["share", "share-2"], salin: ["copy"], tautan: ["link"], url: ["link"], kembali: ["arrow-left", "chevron-left"], back: ["arrow-left", "chevron-left"], lanjut: ["arrow-right", "chevron-right"], next: ["arrow-right", "chevron-right"], dropdown: ["chevron-down"], buka: ["external-link"],
  lihat: ["eye"], show: ["eye"], view: ["eye"], sembunyikan: ["eye-off"], hide: ["eye-off"], muat: ["refresh-cw", "loader"], refresh: ["refresh-cw"], reload: ["refresh-cw"], loading: ["loader-circle", "loader"],
  grafik: ["chart-line", "chart-column"], chart: ["chart-line", "chart-column"], statistik: ["chart-column"], analytics: ["chart-line"], laporan: ["file-chart-column"], report: ["file-chart-column"],
  toko: ["store"], shop: ["store"], pengiriman: ["truck"], delivery: ["truck"], paket: ["package"], order: ["package", "receipt"], pesanan: ["package"], diskon: ["badge-percent", "tag"], promo: ["badge-percent", "ticket"], discount: ["badge-percent"], hadiah: ["gift"],
  gelap: ["moon"], dark: ["moon"], terang: ["sun"], light: ["sun"], bahasa: ["languages", "globe"], language: ["languages", "globe"], tim: ["users"], team: ["users"], perusahaan: ["building-2"], company: ["building-2"], pekerjaan: ["briefcase"], work: ["briefcase"], kirim: ["send"], play: ["play"], mikrofon: ["mic"], suara: ["volume-2"], ide: ["lightbulb"], idea: ["lightbulb"], ai: ["sparkles", "bot"], kode: ["code"], api: ["code", "webhook"],
};

/** Follows Lucide's own old names: "home" is now "house". */
function canonical(name: string): string | undefined {
  const set = iconSet();
  let current = name.trim().toLowerCase().replace(/^lucide[:/-]/, "").replace(/[\s_]+/g, "-");
  for (let depth = 0; depth < 5; depth++) {
    if (set.icons[current]) return current;
    const alias = set.aliases?.[current];
    if (!alias) return undefined;
    current = alias.parent;
  }
  return undefined;
}

export function iconSvg(name: string): string | undefined {
  const found = canonical(name);
  if (!found) return undefined;
  const set = iconSet();
  const { body } = set.icons[found];
  const size = `width="${set.width}" height="${set.height}" viewBox="0 0 ${set.width} ${set.height}"`;
  // One <g> around everything only carries the stroke settings; on the <svg> itself
  // they work the same and Figma does not make an extra layer for them.
  const group = /^<g ([^>]*)>((?:(?!<g[ >])[\s\S])*)<\/g>$/.exec(body);
  return group
    ? `<svg xmlns="http://www.w3.org/2000/svg" ${size} ${group[1]}>${group[2]}</svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" ${size} fill="none">${body}</svg>`;
}

export function searchIcons(query: string, limit: number): { total: number; names: string[] } {
  const set = iconSet();
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const phrase = words.join("-");
  const scores = new Map<string, number>();
  const add = (name: string, score: number) => scores.set(name, Math.max(scores.get(name) ?? 0, score));

  for (const word of [phrase, ...words]) {
    (Object.hasOwn(SYNONYMS, word) ? SYNONYMS[word] : []).forEach((name, i) => {
      const found = canonical(name);
      if (found) add(found, 90 - i);
    });
  }
  const names: Array<[string, string]> = Object.keys(set.icons).filter((name) => !set.icons[name].hidden).map((name) => [name, name]);
  for (const alias of Object.keys(set.aliases ?? {})) {
    const target = canonical(alias);
    if (target && !set.icons[target].hidden) names.push([alias, target]);
  }
  for (const [name, target] of names) {
    if (name === phrase) {
      add(target, 100);
      continue;
    }
    const parts = name.split("-");
    let score = 0;
    let all = true;
    for (const word of words) {
      if (parts.includes(word)) score += 30;
      else if (word.length > 2 && parts.some((part) => part.startsWith(word))) score += 15;
      else all = false;
    }
    // Shorter names are the plainer icon: "bell" before "bell-electric".
    if (score > 0) add(target, score / words.length + (all ? 20 : 0) - parts.length);
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0])).map(([name]) => name);
  return { total: ranked.length, names: ranked.slice(0, limit) };
}

/** Replaces `icon: "search"` with its markup everywhere in a build_design spec. */
export function resolveSpecIcons(spec: unknown, path = "spec"): unknown {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return spec;
  const node = spec as Record<string, unknown>;
  let out = node;
  if (node.type === "svg" && node.icon !== undefined) {
    if (node.svg !== undefined) throw new Error(`${path}.icon: use either "icon" or "svg", not both`);
    if (typeof node.icon !== "string") throw new Error(`${path}.icon: must be an icon name such as "search"`);
    const svg = iconSvg(node.icon);
    if (!svg) {
      const { names } = searchIcons(node.icon, 6);
      throw new Error(`${path}.icon: there is no Lucide icon "${node.icon}".${names.length ? ` Similar: ${names.join(", ")}.` : ""} Search with find_icons`);
    }
    const { icon, ...rest } = node;
    out = { name: `Icon / ${canonical(icon as string)}`, ...rest, svg };
  }
  if (Array.isArray(node.children)) {
    out = { ...out, children: node.children.map((child, i) => resolveSpecIcons(child, `${path}.children[${i}]`)) };
  }
  return out;
}
