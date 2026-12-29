<h1 align="center">Figma MCP Bridge</h1>

<p align="center">
  <strong>Agent AI Anda mendesain layer asli yang bisa diedit, langsung di file Figma yang sedang terbuka.</strong><br>
  Server MCP dan plugin Figma kecil yang berbicara lewat localhost. Tanpa REST API, tanpa access token.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/MCP-server-15181E" alt="Server MCP">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Bun-15181E?logo=bun&logoColor=white" alt="Bun">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16794A" alt="Lisensi: MIT"></a>
</p>

<p align="center">
  <a href="#mulai-cepat">Mulai cepat</a> ·
  <a href="#tools">Tools</a> ·
  <a href="docs/reference.id.md">Referensi</a> ·
  <a href="#kalau-ada-masalah">Kalau ada masalah</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" alt="Ilustrasi: agent diminta membuat kartu pesanan, memanggil get_styles, build_design, check_design, dan preview_design, lalu kartunya berdiri di kanvas Figma sebagai layer bernama" width="100%">
</p>

## Kenapa memakainya

- **Bekerja di file Anda.** Agent membuat frame auto layout, teks, komponen, dan variable yang bisa Anda edit seperti buatan sendiri.
- **Memakai design system Anda.** Warna, jarak, text style, dan komponen dihubungkan lewat nama, dan token baru bisa punya nilai Light dan Dark.
- **Memeriksa hasilnya sendiri.** `check_design` menemukan teks terpotong, kontras rendah, target sentuh kecil, warna dan jarak di luar token, serta cacat kecil yang membuat layar terlihat generik, seperti baris yang sedikit meleset atau sudut yang tidak pas. `preview_design` mencoba lebar lain, mode Dark, dan teks lebih panjang di salinan sementara.
- **Beberapa agent bisa berbagi satu file.** Sampai sepuluh sesi, misalnya Claude Code dan Codex, bisa tersambung sekaligus. Editnya bergiliran, dan tiap agent punya tab sendiri di jendela plugin serta kursor sendiri di kanvas.
- **Periksa edit yang terputus.** Bridge mengelompokkan edit untuk undo bila memungkinkan. Perubahan sebagian bisa tertinggal jika operasi gagal.
- **Berujung ke kode.** Token menjadi CSS, tema Tailwind v4, atau JSON; layer menjadi file SVG, PNG, JPG, atau PDF di project Anda.
- **Membawa pengetahuan desain.** Sepuluh skill bawaan mencakup apa yang didesain, cara membangunnya di Figma, merapikan layar yang sudah jadi, design system sampai tingkat perusahaan, aksesibilitas, teks antarmuka, copywriting, grafik data, tinjauan usability, dan serah terima ke developer.

## Mulai cepat

Anda butuh [Bun](https://bun.sh), aplikasi Figma desktop, dan agent AI yang bisa menjalankan server MCP lokal, misalnya Claude Code atau Codex.

**1. Pasang server**

```bash
git clone https://github.com/ranggaalk/figma-mcp.git
cd figma-mcp
bun run setup
```

Perintah ini mem-build proyek dan memasang perintah global `figma-mcp-bridge`.

**2. Tambahkan plugin ke Figma**

Di Figma desktop, buka file desain, pilih **Plugins → Development → Import plugin from manifest…**, lalu pilih `plugin/manifest.json` dari folder ini.

**3. Sambungkan agent**

Di Claude Code:

```bash
claude mcp add figma-bridge -s user -- figma-mcp-bridge
```

Untuk agent lain, daftarkan perintah `figma-mcp-bridge` tanpa argumen:

```json
{
  "mcpServers": {
    "figma-bridge": { "command": "figma-mcp-bridge" }
  }
}
```

**4. Mulai mendesain**

Jalankan agent, lalu di Figma pilih **Plugins → Development → Figma MCP Bridge**. Biarkan jendela plugin terbuka. Setelah muncul tab dengan nama agent Anda, silakan minta sesuatu. Jendela itu lalu menampilkan apa yang sedang dikerjakan agent dan apa yang diubahnya, dan tiap agent punya kursor sendiri di kanvas. [Selengkapnya tentang jendela ini](docs/reference.id.md#jendela-plugin).

Untuk Windows dan WSL, atau kalau perintahnya tidak ditemukan, lihat [rincian setup](docs/reference.id.md#rincian-setup).

## Contoh permintaan

> Buat layar login mobile memakai komponen dan warna file ini, lalu periksa hasilnya.

> Siapkan token warna, spacing, dan radius dengan mode Light dan Dark, lalu buat Button dengan variant ukuran dan state.

> Tinjau aksesibilitas layar ini dan sebutkan apa yang perlu diperbaiki. Jangan ubah apa pun dulu.

> Isi kartu produk ini dengan baris dari `products.csv`.

> Ekspor token sebagai tema Tailwind dan berikan struktur layar ini supaya bisa saya buat di kode.

## Cara kerja

```mermaid
flowchart LR
    A["Agent AI"] <-->|"MCP lewat stdio"| B["figma-mcp-bridge"]
    B <-->|"WebSocket<br/>localhost:3055–3064"| C["Plugin Figma"]
    C <-->|"Plugin API"| D["File yang terbuka"]
```

Server hanya mendengarkan di `127.0.0.1`, dan manifest plugin tidak mengizinkan alamat selain `localhost`, port 3055 sampai 3064. Isi file yang dibaca agent dikirim ke penyedia AI yang Anda pakai, sama seperti tool lain.

Satu spec JSON menggambarkan satu pohon layer. Bridge memeriksa seluruhnya sebelum membuat apa pun, memuat font, dan menerapkan aturan ukuran Figma dengan urutan yang benar:

```json
{
  "type": "frame", "name": "Kartu pesanan",
  "width": 360, "padding": 24, "gap": 16, "radius": 20, "fill": "#FFFFFF",
  "children": [
    { "type": "text", "text": "Pesanan 2048", "size": 20, "weight": 600 },
    { "type": "text", "text": "Dua bungkus Gayo Natural, giling untuk filter.",
      "width": "fill", "color": "#4B5563", "lineHeight": 1.5 },
    { "type": "line", "fill": "#E5E7EB" },
    { "type": "instance", "component": "Button",
      "variant": { "Size": "Large" }, "props": { "Label": "Lacak pengiriman" } }
  ]
}
```

Anda tidak perlu menulisnya sendiri; agent yang melakukannya. Di file yang punya design system, `"fill"` bisa berisi `{ "variable": "color/surface" }`, bukan warna mentah. Selengkapnya ada di [referensi](docs/reference.id.md#builder-build_design--update_nodes).

## Tools

37 tool dalam tujuh kelompok. Fungsi masing-masing dijelaskan di [referensi](docs/reference.id.md#tools).

| Kelompok | Tool |
| --- | --- |
| **Membaca** | `get_status` `get_document_info` `get_selection` `get_node` `find_nodes` `get_changes` |
| **Design system** | `get_styles` `make_palette` `define_tokens` `get_components` `create_component_set` `find_usages` `replace_usages` `audit_design_system` `list_fonts` `find_icons` `save_library_catalog` |
| **Mendesain** | `build_design` `update_nodes` `edit_layers` `fill_from_data` `sync_copy` `place_image` `link_prototype` `execute_code` |
| **Memeriksa** | `check_design` `fix_design` `preview_design` `export_node` |
| **Ke kode** | `get_code_context` `export_tokens` `export_assets` `prepare_handoff` |
| **Bekerja bersama** | `show_in_figma` `select_file` `save_checkpoint` |
| **Pengetahuan** | `get_skill` |

Ada juga lima prompt siap pakai: `design_screen`, `polish_screen`, `audit_design`, `setup_design_system`, dan `review_copy`. Di Claude Code, prompt muncul sebagai `/mcp__figma-bridge__design_screen` dan seterusnya.

## Keamanan

- **Hindari edit bersamaan.** Figma bisa menggabungkan edit manual dan edit bridge dalam satu langkah. Satu percobaan undo otomatis pun bisa mengenai keduanya. Preview menghapus salinan sementara secara langsung dan dapat menambah langkah riwayat.
- **Batas waktu mencakup antrean.** Plugin melewati perintah yang sudah kedaluwarsa. Setelah timeout atau koneksi terputus, periksa dokumen sebelum mencoba lagi.
- **Simpan checkpoint.** Agent diminta menyimpan versi bernama sebelum mengubah desain yang sudah ada. Penghapusan komponen yang masih punya instance memerlukan izin eksplisit.
- **Ekspor melindungi file yang sudah ada.** Penggantian isi memerlukan izin, kecuali untuk file token yang masih memiliki penanda ekspor.

Kasus khususnya ada di [referensi](docs/reference.id.md#keamanan).

## Batasan

- Figma desktop harus terbuka dan plugin harus berjalan. Tidak ada mode headless.
- Agent hanya bekerja di file yang terbuka. Komentar, version history, dan daftar project hanya ada di REST API Figma.
- Paling banyak sepuluh sesi agent sekaligus, satu per port. Editnya bergiliran, jadi beri tiap agent layarnya sendiri. [Selengkapnya tentang beberapa agent](docs/reference.id.md#beberapa-agent-sekaligus).
- Screenshot butuh jendela Figma yang terlihat. Tool lain tetap jalan di latar belakang, kecuali pindah halaman.

## Kalau ada masalah

| Yang terlihat | Yang dilakukan |
| --- | --- |
| Jendela plugin terus menampilkan **Belum ada agent yang tersambung** | Jalankan agent. Di WSL, Windows mungkin tidak bisa menjangkau `localhost:3055`: lihat [masalah umum](docs/reference.id.md#masalah-umum) |
| **Ports 3055 to 3064 are all in use** | Sepuluh sesi agent sedang menjalankan server ini. Tutup salah satunya |
| Agent kedua bilang plugin tidak tersambung | Tutup jendela plugin lalu jalankan lagi; versi lama hanya mengenal port 3055 |
| **The plugin is version X but this MCP server is Y** | [Perbarui keduanya](docs/reference.id.md#setelah-update) |
| Screenshot gagal karena jendela tersembunyi | Taruh Figma di samping terminal; Figma tidak me-render saat diminimize atau tertutup penuh |

## Pengembangan

```bash
bun run test        # build, lalu tes end-to-end di Bun
bun run test:node   # tes yang sama di Node
```

Tes menjalankan MCP client sungguhan terhadap server dan kode plugin yang asli, dengan API Figma tiruan yang meniru aturan yang sering menimbulkan error. Peta berkas sumbernya ada di [referensi](docs/reference.id.md#pengembangan).

## Lisensi dan kredit

[MIT](LICENSE). Ikon berasal dari [Lucide](https://lucide.dev) (ISC). Sumber di balik skill tercantum di [skills/NOTICE.md](skills/NOTICE.md).

Proyek ini tidak berafiliasi dengan atau didukung oleh Figma, Inc. Figma adalah merek dagang Figma, Inc.
