// Everything the window says, in Indonesian: what a tool call does, what
// changed, and what went wrong.

import type { Value } from "../activity-types";
import type { Call } from "./calls";

const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const short = (text: unknown, limit = 40) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + "…" : line;
};
const quote = (text: unknown) => `“${short(text)}”`;
/** "warna, ukuran, dan gaya teks" */
export const join = (parts: string[]) =>
  parts.length < 3 ? parts.join(" dan ") : `${parts.slice(0, -1).join(", ")}, dan ${parts[parts.length - 1]}`;

// ------------------------------------------------------------------ places

const known = (call: Call) => Object.values(call.layers);
/** The screen the call is about. */
export function screenIn(call: Call): string | undefined {
  const [first] = known(call);
  const name = first ? (first.screen ?? first.name) : (call.result?.root?.name ?? call.after?.name);
  return name && short(name);
}
const place = (call: Call) => screenIn(call) ?? call.page ?? "file ini";
const layerName = (call: Call, id: unknown) => short(call.layers[String(id)]?.name ?? "layer");

// ------------------------------------------------------------------ tokens

export interface TokenPlan {
  colors: Array<{ group: string; name: string; hex: string }>;
  numbers: number;
  others: number;
  textStyles: Array<{ name: string; size?: number; weight?: number | string }>;
  shadows: number;
}

function hexIn(value: unknown): string | undefined {
  if (typeof value === "string") return /^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%/]+\)$/i.test(value.trim()) ? value.trim() : undefined;
  if (typeof value !== "object" || value === null) return undefined;
  for (const part of Object.values(value)) {
    const hex = hexIn(part);
    if (hex) return hex;
  }
  return undefined;
}

export function tokensIn(params: any): TokenPlan {
  const plan: TokenPlan = { colors: [], numbers: 0, others: 0, textStyles: [], shadows: Object.keys(params?.effectStyles ?? {}).length };
  const color = (path: string, value: unknown, fallback: string) => {
    const hex = hexIn(value);
    const cut = path.lastIndexOf("/");
    if (hex) plan.colors.push({ group: cut > 0 ? path.slice(0, cut) : fallback, name: path.slice(cut + 1), hex });
    return !!hex;
  };
  for (const collection of list(params?.collections)) {
    for (const [name, value] of Object.entries(collection?.variables ?? {})) {
      if (color(name, value, String(collection.name ?? "Warna"))) continue;
      const plain = typeof value === "object" && value !== null ? Object.values(value)[0] : value;
      if (typeof plain === "number") plan.numbers++;
      else plan.others++;
    }
  }
  for (const [name, value] of Object.entries(params?.paintStyles ?? {})) if (!color(name, value, "Gaya warna")) plan.others++;
  for (const [name, style] of Object.entries<any>(params?.textStyles ?? {})) plan.textStyles.push({ name, size: style?.size, weight: style?.weight });
  return plan;
}

export function tokenCounts(params: any): string {
  const plan = tokensIn(params);
  const parts = ([[plan.colors.length, "warna"], [plan.numbers, "ukuran"], [plan.textStyles.length, "gaya teks"], [plan.shadows, "bayangan"], [plan.others, "token lain"]] as Array<[number, string]>)
    .filter(([count]) => count).map(([count, what]) => `${count} ${what}`);
  return parts.length ? join(parts) : "token";
}

// ------------------------------------------------------------- build specs

/** Layers a build_design spec makes: itself and everything in it. */
export const layersIn = (spec: any): number => 1 + list(spec?.children).reduce((sum, child) => sum + layersIn(child), 0);

export function specName(spec: any): string {
  const text = spec?.text ?? list(spec?.spans).map((span) => span?.text ?? "").join("");
  const kinds: Record<string, string> = { text: "Teks", rect: "Kotak", ellipse: "Lingkaran", line: "Garis", svg: "Ikon", instance: "Komponen", component: "Komponen" };
  return short(spec?.name || text || spec?.component || spec?.icon || kinds[spec?.type] || "Bagian");
}

/** The sections of a build, in the order they are made. `from` counts the layers made before each. */
export function partsOf(spec: any): Array<{ name: string; count: number; from: number }> {
  let root = spec;
  let from = 1;
  while (list(root?.children).length === 1 && list(root.children[0]?.children).length) {
    root = root.children[0];
    from++;
  }
  return list(root?.children).map((child) => {
    const part = { name: specName(child), count: layersIn(child), from };
    from += part.count;
    return part;
  });
}

// ------------------------------------------------------------------- tools

interface Tool {
  icon: string;
  /** Looking something up. It shows in the history, and by itself only while nothing else happened. */
  quiet?: true;
  title: (call: Call) => string;
  /** What came of it, in a word or two. */
  result?: (call: Call) => string | undefined;
}

const plural = (count: unknown, what: string) => (typeof count === "number" ? `${count} ${what}` : undefined);
const changed = (call: Call) => plural(call.total, "layer") ?? plural(list(call.result?.updated).length || undefined, "layer");
const NOTHING_FOUND = "tidak ada temuan";
export const findings = (call: Call): number | undefined => {
  const summary = call.result?.summary;
  return summary && Object.values(summary).reduce<number>((sum, count) => sum + (typeof count === "number" ? count : 0), 0);
};
const found = (call: Call) => {
  const count = findings(call);
  return count === undefined ? undefined : count ? `${count} temuan` : NOTHING_FOUND;
};

const TOOLS: Record<string, Tool> = {
  build_design: {
    icon: "frame",
    title: (call) => {
      const spec = call.params?.spec;
      if (!spec) return "Menyusun desain baru";
      const name = spec.name || spec.text ? specName(spec) : (call.result?.root?.name && short(call.result.root.name));
      if (spec.type === "component") return name ? `Membuat komponen ${name}` : "Membuat komponen";
      if (call.params.parentId && !call.page) return `Menambah ${name ?? "isi"}`;
      if (call.params.parentId && call.params.parentId in call.layers) return `Menambah ${name ?? "isi"} di ${place(call)}`;
      const screen = (spec.type ?? "frame") === "frame" && spec.width >= 320 && !(spec.height < 480);
      return name ? `Menyusun ${screen ? "layar " : ""}${name}` : "Menyusun desain baru";
    },
    result: (call) => plural(call.result?.nodeCount, "layer"),
  },
  update_nodes: {
    icon: "pencil",
    title: (call) => {
      const updates = list(call.params?.updates);
      if (updates.length && updates.every((update) => Object.keys(update?.props ?? {}).join() === "text")) return `Mengganti ${updates.length} teks di ${place(call)}`;
      const [only] = known(call);
      if (updates.length === 1 && only?.screen) return `Mengubah ${short(only.name)} di ${place(call)}`;
      return `Mengubah tampilan ${place(call)}`;
    },
    result: changed,
  },
  edit_layers: {
    icon: "copy",
    title: (call) => {
      const operations = list(call.params?.operations);
      const actions = new Set(operations.map((operation) => operation?.action));
      const verb = actions.size > 1 ? "Menata ulang" : actions.has("delete") ? "Menghapus" : actions.has("copy") ? "Menyalin" : "Memindahkan";
      const [only] = operations;
      const what = operations.length === 1 && call.layers[only.nodeId] ? layerName(call, only.nodeId) : `${operations.length || call.args.operations || ""} layer`.trim();
      const where = known(call)[0]?.screen ? place(call) : call.page;
      return `${verb} ${what}${where ? ` di ${where}` : ""}`;
    },
    result: (call) => plural(list(call.params?.operations).length || undefined, "layer"),
  },
  fill_from_data: {
    icon: "table-2",
    title: (call) => `Mengisi ${list(call.params?.records).length || ""} ${rowWord(call)} dengan data`.replace(/\s+/g, " "),
    result: (call) => plural(call.result?.rows, rowWord(call)),
  },
  sync_copy: {
    icon: "type",
    title: (call) => (call.command === "apply_copy" ? `Mengganti ${call.result?.changed ?? list(call.params?.entries).length} teks di ${place(call)}` : `Membaca teks di ${place(call)}`),
    result: (call) => plural(call.result?.changed, "teks"),
  },
  place_image: { icon: "image", title: (call) => `Memasang gambar ${short(call.params?.name ?? "")}`.trim(), result: () => "1 gambar" },
  fix_design: {
    icon: "wrench",
    title: (call) => (call.params?.dryRun || call.args.dryRun ? `Mencari yang bisa dibenahi di ${place(call)}` : call.result?.fixed ? `Membenahi ${call.result.fixed} temuan di ${place(call)}` : `Membenahi ${place(call)}`),
    result: (call) => plural(call.result?.fixed, "temuan"),
  },
  define_tokens: {
    icon: "swatch-book",
    title: (call) => (call.params?.dryRun ? `Mencoba rencana ${tokenCounts(call.params)}` : `Membuat ${tokenCounts(call.params)}`),
    result: (call) => {
      const plan = tokensIn(call.params);
      return plural(plan.colors.length + plan.numbers + plan.others + plan.textStyles.length + plan.shadows || undefined, "token");
    },
  },
  replace_usages: {
    icon: "replace",
    title: (call) => {
      const what = ({ variable: "token", style: "gaya", component: "komponen" } as Record<string, string>)[String(call.args.kind)] ?? "token";
      const where = typeof call.result?.replaced === "number" ? ` di ${call.result.replaced} layer` : "";
      return `Mengganti ${what} ${short(call.args.from ?? "")}${where}`;
    },
    result: (call) => plural(call.result?.replaced, "layer"),
  },
  create_component_set: {
    icon: "component",
    title: (call) => {
      const variants = list(call.params?.variants).length || Number(call.args.variants) || 0;
      return `Membuat komponen ${short(call.args.name ?? call.result?.component?.name ?? "")}${variants > 1 ? `, ${variants} varian` : ""}`.replace("komponen ,", "komponen,").trim();
    },
    result: (call) => plural(list(call.result?.variants).length || undefined, "varian"),
  },
  link_prototype: {
    icon: "workflow",
    title: (call) => {
      const links = list(call.params?.links);
      const screenOf = (id: unknown) => short(call.layers[String(id)]?.screen ?? call.layers[String(id)]?.name ?? "layar");
      if (links.length === 1 && links[0]?.to) return `Menyambungkan ${screenOf(links[0].from)} ke ${screenOf(links[0].to)}`;
      return `Menyambungkan ${links.length || ""} tautan antarlayar`.replace(/\s+/g, " ");
    },
    result: (call) => plural(list(call.result?.links).length || undefined, "tautan"),
  },
  prepare_handoff: { icon: "notebook-pen", title: (call) => `Menyiapkan ${place(call)} untuk developer`, result: (call) => plural(list(call.result?.notes).length || undefined, "catatan") },
  execute_code: { icon: "code", title: (call) => `Menjalankan skrip di ${place(call)}`, result: (call) => plural(call.total, "layer") },
  save_checkpoint: { icon: "bookmark", title: (call) => `Menyimpan versi ${quote(call.args.title ?? call.params?.title)}`, result: () => "di riwayat versi" },

  get_document_info: { icon: "eye", quiet: true, title: () => "Melihat isi file" },
  get_selection: { icon: "mouse-pointer-click", quiet: true, title: () => "Melihat layer yang Anda pilih" },
  get_node: { icon: "layers", quiet: true, title: (call) => `Membaca layer ${short(known(call)[0]?.name ?? "")}`.trim() },
  get_styles: { icon: "palette", quiet: true, title: () => "Melihat warna dan gaya teks" },
  get_components: { icon: "blocks", quiet: true, title: () => "Melihat daftar komponen" },
  get_changes: { icon: "history", quiet: true, title: () => "Melihat perubahan dari Anda", result: (call) => plural(call.result?.total || undefined, "layer") },
  get_code_context: { icon: "file-code", quiet: true, title: (call) => `Membaca ${place(call)} untuk dijadikan kode` },
  find_nodes: { icon: "search", quiet: true, title: (call) => `Mencari layer ${call.args.query ?? call.args.text ? quote(call.args.query ?? call.args.text) : ""}`.trim() },
  find_usages: { icon: "text-search", quiet: true, title: (call) => `Mencari pemakaian ${short(call.args.name ?? "")}` },
  show_in_figma: {
    icon: "locate-fixed",
    title: (call) => {
      const ids = list(call.params?.nodeIds);
      return `Menunjukkan ${ids.length === 1 ? layerName(call, ids[0]) : `${ids.length || ""} layer`} kepada Anda`.replace(/\s+/g, " ");
    },
  },
  select_file: { icon: "files", quiet: true, title: (call) => (call.args.file ? `Pindah ke file ${short(call.args.file)}` : "Memilih file") },
  get_status: { icon: "plug", quiet: true, title: () => "Memeriksa sambungan" },

  check_design: { icon: "scan-search", title: (call) => `Memeriksa layar ${place(call)}`, result: found },
  preview_design: {
    icon: "smartphone",
    title: (call) => {
      const widths = list(call.params?.widths);
      if (widths.length) return `Mencoba ${place(call)} di lebar ${join(widths.map(String))} px`;
      return `Mencoba ${place(call)} ${list(call.params?.modes).length ? "di mode lain" : call.params?.longText ? "dengan teks panjang" : "di ukuran lain"}`;
    },
    result: (call) => plural(list(call.result?.previews).length || undefined, "percobaan"),
  },
  export_node: { icon: "camera", title: (call) => `Memotret layar ${place(call)}` },
  audit_design_system: { icon: "list-checks", title: () => "Memeriksa seluruh token dan komponen" },

  get_skill: { icon: "book-open", quiet: true, title: (call) => `Membaca panduan ${short(call.args.name ?? "")}`.trim() },
  make_palette: { icon: "pipette", quiet: true, title: (call) => `Membuat palet${call.args.color ?? call.args.seed ? ` dari ${short(call.args.color ?? call.args.seed)}` : ""}` },
  list_fonts: { icon: "case-sensitive", quiet: true, title: (call) => `Mencari font ${call.args.query ? quote(call.args.query) : ""}`.trim() },
  find_icons: { icon: "shapes", quiet: true, title: (call) => `Mencari ikon ${call.args.query ? quote(call.args.query) : ""}`.trim() },

  export_assets: { icon: "image-down", title: (call) => `Menyimpan ${call.commands > 1 ? `${call.commands - (call.args.nodeIds ? 0 : 1) || 1} gambar` : "gambar"} ke folder proyek` },
  export_tokens: { icon: "folder-down", title: () => "Menyimpan warna dan ukuran ke folder proyek" },
  save_library_catalog: { icon: "library", title: (call) => `Menyimpan katalog ${short(call.args.name ?? call.result?.fileName ?? "")}`.trim() },
};

/** What a fill repeats. Most often a card. */
function rowWord(call: Call): string {
  return /\b(baris|row|item|list)/i.test(known(call)[0]?.name ?? "") ? "baris" : "kartu";
}

/** For servers that do not name the tool: the commands that go by another name. */
export const TOOL_OF: Record<string, string> = {
  library_snapshot: "save_library_catalog", get_tokens: "export_tokens", read_copy: "sync_copy", apply_copy: "sync_copy", export_asset: "export_assets",
};
export const TOOL_NAMES = Object.keys(TOOLS);

const toolOf = (call: Call): Tool => TOOLS[call.tool] ?? { icon: "code", title: () => `Menjalankan ${call.tool}` };
export const iconOf = (call: Call) => toolOf(call).icon;
export const isQuiet = (call: Call) => toolOf(call).quiet === true || (call.tool === "sync_copy" && call.queued === undefined);

export function titleOf(call: Call): string {
  try {
    return toolOf(call).title(call).replace(/\s+/g, " ").trim();
  } catch {
    // Its parameters were not checked yet.
    return `Menjalankan ${call.tool}`;
  }
}

export function resultOf(call: Call): string | undefined {
  try {
    return toolOf(call).result?.(call);
  } catch {
    return undefined;
  }
}

// ----------------------------------------------------------------- changes

const PROPS: Record<string, string> = {
  text: "Teks", fontSize: "Ukuran", font: "Font", textStyle: "Gaya teks", lineHeight: "Jarak baris", letterSpacing: "Jarak huruf", align: "Perataan",
  fill: "Latar", stroke: "Garis tepi", strokeWeight: "Tebal garis", radius: "Sudut", shadow: "Bayangan", opacity: "Opasitas", variant: "Varian", layout: "Susunan",
  gap: "Jarak isi", padding: "Jarak tepi", alignment: "Perataan", parent: "Tempat", visible: "Terlihat", name: "Nama", rotation: "Putaran",
  width: "Lebar", height: "Tinggi", x: "Posisi X", y: "Posisi Y",
};
export const propName = (prop: string, layerType: string) => (prop === "fill" && layerType === "TEXT" ? "Warna" : (PROPS[prop] ?? prop));

const VALUES: Record<string, Record<string, string>> = {
  layout: { NONE: "bebas", HORIZONTAL: "mendatar", VERTICAL: "menurun", GRID: "kisi" },
  align: { LEFT: "kiri", CENTER: "tengah", RIGHT: "kanan", JUSTIFIED: "rata" },
  alignment: { MIN: "awal", CENTER: "tengah", MAX: "akhir", SPACE_BETWEEN: "menyebar", BASELINE: "garis teks" },
  fill: { image: "gambar", gradient: "gradasi", video: "video" },
};
VALUES.stroke = VALUES.fill;

/** A value in words, with its color if it is one. */
export function valueOf(prop: string, value: Value | undefined): { text: string; color?: string } {
  if (value === undefined) return { text: "" };
  if (value === null) return { text: "tidak ada" };
  if (typeof value === "boolean") return { text: value ? "ya" : "tidak" };
  if (typeof value === "object") {
    if ("color" in value) return { text: value.token ?? value.color, color: value.color };
    if ("number" in value) return { text: `${value.number}, ${value.token}` };
    return { text: value.style || "tidak ada" };
  }
  if (prop === "text") return { text: String(value) };
  if (value === "mixed") return { text: "campuran" };
  if (value === "auto") return { text: "otomatis" };
  const words = VALUES[prop];
  return { text: words ? String(value).split(" ").map((part) => words[part] ?? part).join(", ") : String(value) };
}

export function layerIcon(type: string): string {
  const icons: Record<string, string> = {
    TEXT: "type", FRAME: "frame", COMPONENT: "component", INSTANCE: "component", COMPONENT_SET: "blocks", ELLIPSE: "circle", LINE: "minus", GROUP: "group", VECTOR: "pen-tool", SECTION: "frame",
  };
  return icons[type] ?? "square";
}

export function weightWord(weight: unknown): string {
  if (typeof weight === "string" && !/^\d+$/.test(weight)) return weight.toLowerCase();
  const value = Number(weight ?? 400);
  return value >= 600 ? "tebal" : value >= 500 ? "sedang" : value < 400 ? "tipis" : "biasa";
}

const RULES: Record<string, string> = {
  clipped: "terpotong", contrast: "warna teks kurang jelas", "default-name": "nama layer bawaan", "default-size": "ukuran masih bawaan",
  "duplicate-heading": "judul berulang", "focal-point": "tidak ada yang menonjol", grouping: "jarak antarkelompok", "icon-size": "ukuran ikon",
  "invisible-surface": "latar tidak kelihatan", "missing-font": "font belum terpasang", "mixed-formats": "format tidak seragam", "near-alignment": "hampir sejajar",
  "nested-radius": "sudut tidak pas", "non-text-contrast": "garis atau ikon kurang jelas", "off-palette": "warna di luar palet", "outside-parent": "di luar frame-nya",
  overflow: "keluar dari frame", "padding-eaten": "jarak tepi habis", "sibling-mismatch": "tidak seragam", "small-text": "teks terlalu kecil",
  "stale-variable": "warna dari mode lain", "target-size": "tombol terlalu kecil", "text-overflow": "teks tidak muat", "unlinked-token": "warna belum pakai token",
  "unlinked-number": "ukuran belum pakai token", "unstyled-text": "belum pakai gaya teks", "uppercase-labels": "huruf besar semua",
};
export const ruleWord = (rule: string) => RULES[rule] ?? rule.replace(/-/g, " ");

// ---------------------------------------------------------------- failures

export interface Failure {
  title: string;
  /** What it means for the file. */
  file?: string;
  /** What happens next, or what the user can do. */
  next: string;
  original: string;
}

export function failureOf(call: Call, agent: string): Failure {
  const error = call.error ?? "";
  const original = short(error.split(/\n/)[0], 220);
  const font = /font (?:family )?"([^"]+)"[^.]*not installed/i.exec(error) ?? /"([^"]+)" is not installed/i.exec(error);
  const own = `${agent} sudah menerima pesan ini dan biasanya memperbaikinya sendiri.`;
  const cases: Array<[RegExp | boolean, string, string]> = [
    [!!font, `Font ${font?.[1]} belum terpasang`, `${agent} sudah menerima pesan ini dan bisa memilih font lain. Kalau tetap mau ${font?.[1]}, pasang dulu di komputer ini.`],
    [/expired in the queue|still reading its files/i, "Terlalu lama menunggu giliran", `Perubahan lain masih berjalan, jadi perintah ini tidak dimulai. ${agent} bisa mencobanya lagi.`],
    [/window (is|was) (currently )?hidden|did not finish rendering|pauses rendering|Figma window visible/i, "Jendela Figma sedang tertutup", "Figma berhenti menggambar kalau jendelanya tidak terlihat. Biarkan jendelanya terbuka di layar, lalu minta agent mencoba lagi."],
    [/did not finish within|timed out/i, "Tidak selesai tepat waktu", `Pekerjaannya melewati batas waktu. ${agent} bisa mencoba lagi dengan bagian yang lebih kecil.`],
    [/cancelled/i, "Dibatalkan", `${agent} menghentikan perintah ini sebelum selesai.`],
    [/disconnected/i, "Sambungan terputus", `Plugin sempat terputus dari ${agent}. Jendela ini tersambung lagi sendiri.`],
    [/may have changed the (selection|page)|selection changed|page changed/i, "Pilihan layer sudah berubah", `Supaya tidak salah layer, perintah ini tidak dijalankan. ${agent} akan memeriksanya dulu.`],
    [/nothing is selected/i, "Belum ada layer yang dipilih", "Pilih layer yang dimaksud di Figma, lalu minta agent mencoba lagi."],
    [/no node with id|no longer exists|has been removed/i, "Layer yang dituju sudah tidak ada", `Mungkin sudah dihapus. ${agent} perlu membaca file ini lagi.`],
    [/setter has not settled/i, "Perubahan sebelumnya belum selesai", "Figma masih mengerjakan perubahan sebelumnya. Kalau ini tidak hilang, tutup jendela plugin lalu jalankan lagi."],
    [/safe cancellation is unavailable|plugin is outdated/i, "Versi server dan plugin berbeda", "Tutup jendela plugin lalu jalankan lagi, dan mulai ulang sesi agent."],
    [/^[\w.[\]"/ -]+: /, "Perintahnya belum tepat", own],
  ];
  const [, title, next] = cases.find(([test]) => (typeof test === "boolean" ? test : test.test(error))) ?? [true, "Perintah ini gagal", own];
  const file = call.queued === undefined ? undefined : call.left === "nothing" || /no changes were made|nothing was created/i.test(error) ? "Tidak ada yang berubah di file Anda."
    : call.left === "undone" ? "Perubahan yang sempat dibuat sudah dibatalkan. Lihat sekilas layarnya untuk memastikan."
    : "Sebagian perubahan mungkin tertinggal. Periksa layarnya sebelum lanjut.";
  return { title, file, next, original };
}
