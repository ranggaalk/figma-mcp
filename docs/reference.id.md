# Referensi

Rincian lengkap [Figma MCP Bridge](../README.id.md). [English](reference.md)

[Rincian setup](#rincian-setup) · [Setelah update](#setelah-update) · [Tools](#tools) · [Masalah umum](#masalah-umum) · [Pengembangan](#pengembangan) · [Batasan](#batasan)

## Rincian setup

1. Pasang [Bun](https://bun.sh), lalu dari folder repo:

   ```bash
   bun run setup
   ```

   Perintah ini menjalankan `bun install`, `bun run build`, dan `bun link`. `bun link` memasang perintah global `figma-mcp-bridge` di `~/.bun/bin` (Windows: `%USERPROFILE%\.bun\bin`) yang menunjuk ke repo ini, jadi build berikutnya langsung terpakai tanpa link ulang.

2. Pasang plugin di **Figma desktop**: buka file desain → `Plugins` → `Development` → `Import plugin from manifest…` → pilih `plugin/manifest.json`.

   Dari Windows, folder repo di WSL terlihat sebagai `\\wsl.localhost\<distro>\<path repo>\plugin\`, misalnya `\\wsl.localhost\Ubuntu-24.04\home\nama\Projects\figma-mcp\plugin\`. Kalau Figma tidak mau membaca path itu, salin `manifest.json`, `code.js`, dan `ui.html` ke folder Windows lalu import dari sana.

3. Daftarkan MCP server ke agent. Konfigurasinya cukup nama perintah `figma-mcp-bridge`, tanpa path, jadi sama di macOS, Linux, WSL, dan Windows. `.mcp.json` di repo ini sudah memakainya. Supaya tersedia di semua project:

   ```bash
   claude mcp add figma-bridge -s user -- figma-mcp-bridge
   ```

   Syaratnya, `~/.bun/bin` ada di PATH (installer Bun menambahkannya ke profil shell). Kalau agent dibuka dari aplikasi desktop dan perintahnya tidak ketemu, pakai path lengkapnya, misalnya `/Users/nama/.bun/bin/figma-mcp-bridge`.

## Pemakaian

1. Jalankan agent (MCP server ikut menyala).
2. Di Figma: `Plugins` → `Development` → `Figma MCP Bridge`. Jendela plugin harus tetap terbuka; setelah agent tersambung, namanya muncul sebagai tab.
3. Minta agent mendesain, misalnya "buat layar login mobile di Figma memakai komponen dan warna file ini, lalu periksa hasilnya".

## Setelah update

Setelah menarik versi baru dan menjalankan `bun run build`:

1. Tutup jendela plugin di Figma, lalu jalankan lagi.
2. Kalau Anda mengimpor plugin dari folder Windows, salin ulang `manifest.json`, `code.js`, dan `ui.html` lebih dulu.
3. Restart sesi agent, atau sambungkan ulang MCP server (`/mcp` di Claude Code).

Perbarui server dan plugin bersama. Bandingkan `protocolVersion` di `get_status` dengan `bridge.protocolVersion` karena versi aplikasi pada dua build lokal bisa sama. Jika protokolnya berbeda atau tidak mendukung pembatalan aman, pembacaan tetap tersedia dan `get_status` memberi peringatan. Plugin baru menolak perubahan dari server lama, dan server baru menolak perubahan melalui plugin lama. Ini juga berlaku untuk `preview_design` karena membuat salinan sementara.

## Tools

| Kelompok | Tool | Fungsi |
| --- | --- | --- |
| Membaca | `get_status` | Koneksi, file, halaman, selection, dan apakah jendela Figma terlihat |
| | `get_document_info` | Daftar halaman dan node tingkat atas di halaman aktif |
| | `get_selection` / `get_node` | Detail node yang dipilih, atau satu node berdasarkan id |
| | `find_nodes` | Cari layer berdasarkan nama, isi teks, atau tipe, di satu node, halaman ini, atau semua halaman; `fullText` untuk teks utuh |
| | `get_changes` | Apa yang Anda, rekan, atau agent lain ubah sejak agent terakhir melihat |
| Design system | `get_styles` | Style lokal (warna, teks, efek) dan variable; opsional variable library tim dan style dari katalog |
| | `define_tokens` | Buat atau perbarui variable (dengan mode Light/Dark) dan style dari satu spec |
| | `get_components` | Komponen dan component set beserta properti dan variant-nya, komponen library yang sudah dipakai, dan isi katalog library |
| | `create_component_set` | Gabungkan layer jadi komponen dengan variant, dan pasang properti teks, boolean, dan swap |
| | `find_usages` / `replace_usages` | Cari di mana token, style, atau komponen dipakai, dan ganti A dengan B di semua tempat |
| | `audit_design_system` | Token tak terpakai, nilai dobel, komponen tanpa deskripsi atau state |
| | `make_palette` | Dari satu warna merek, buat peran warna untuk Light dan Dark dengan kontras terukur, siap untuk `define_tokens`; bisa juga CSS, tangga warna, atau cek kontras. Tidak mengubah apa pun di Figma |
| | `list_fonts` / `find_icons` | Cari font yang tersedia, dan ikon Lucide (offline, bahasa Inggris atau Indonesia) |
| | `save_library_catalog` | Simpan key komponen dan style file library ini, supaya bisa dipakai dari file lain |
| Mendesain | `build_design` | Buat frame beserta seluruh isinya dari satu spec JSON, langsung (`spec`) atau dari berkas (`specPath`) |
| | `update_nodes` | Ubah properti node yang sudah ada dengan format yang sama |
| | `edit_layers` | Hapus, pindah, salin, dan urutkan layer |
| | `fill_from_data` | Ulang satu kartu atau baris dengan data JSON/CSV |
| | `sync_copy` | Ekspor semua teks layar ke file, lalu terapkan versi revisi atau terjemahannya |
| | `place_image` | Masukkan file PNG/JPEG/GIF sebagai rectangle baru atau sebagai fill node |
| | `link_prototype` | Hubungkan tombol ke layar tujuan di prototipe |
| | `execute_code` | Jalankan kode Plugin API untuk hal yang tidak dicakup tool lain; kode dan datanya bisa dari berkas (`codePath`, `dataPath`) |
| Memeriksa | `check_design` | Temukan teks terpotong, konten terpotong, kontras rendah, target sentuh kecil, warna di luar token, dan lainnya |
| | `fix_design` | Perbaiki temuan `check_design` yang jawabannya pasti |
| | `preview_design` | Uji lebar, mode Dark dan teks panjang menggunakan salinan sementara |
| | `export_node` | Render node ke PNG supaya agent bisa melihat hasilnya |
| Ke kode | `get_code_context` | CSS dengan nama token, struktur, komponen, teks, dan aset sebuah layar |
| | `export_tokens` | Tulis token ke file CSS, tema Tailwind v4, atau JSON |
| | `export_assets` | Simpan layer sebagai SVG, PNG, JPG, atau PDF ke folder project |
| | `prepare_handoff` | Catatan Dev Mode, status "Ready for dev", dan link ke file kode |
| Bekerja bersama | `show_in_figma` | Pilih dan zoom ke layer yang sedang dibahas |
| | `select_file` | Pilih file mana yang menerima perintah saat plugin berjalan di beberapa file |
| | `save_checkpoint` | Simpan versi bernama ke version history file |
| Pengetahuan | `get_skill` | Baca skill desain bawaan (lihat di bawah) |

Tool yang mengubah desain umumnya menerima `screenshot: true` untuk langsung mengembalikan PNG hasilnya.

### Masukan dari berkas

Spec atau data yang besar tidak perlu diketik agent sebagai argumen tool. Agent menulisnya ke berkas dengan tool miliknya sendiri, lalu memberi path-nya:

| Tool | Opsi | Isi berkas |
| --- | --- | --- |
| `build_design` | `specPath` (pengganti `spec`) | Satu spec dalam `.json`, diperiksa sama seperti spec langsung |
| `execute_code` | `codePath` (pengganti `code`) | Isi fungsi async dalam `.js`, `.mjs`, atau `.ts` |
| `execute_code` | `dataPath` | Data dalam `.json`; hasil parse-nya tersedia di kode sebagai `data` |

```js
// execute_code dengan dataPath: "/tmp/screens.json"
for (const spec of data.screens) await h.build(spec);
return data.screens.length;
```

- Path mengikuti aturan `place_image`: `~/…`, path relatif, dan path Windows (`C:\…`, dibaca lewat `/mnt/c`). Batas ukuran 20 MB per berkas.
- Satu permintaan lewat stdio dibatasi 10 MiB, termasuk pembungkus JSON-RPC dan baris baru. Permintaan yang lebih panjang tidak dijalankan. Klien menerima balasan kesalahan yang menyebut batasnya, sedangkan koneksi, edit yang sedang berjalan dan panggilan berikutnya tetap jalan. Bila ID permintaan tidak terbaca dari byte awal atau akhir, hanya log server (stderr) yang mencatatnya. Gunakan `codePath`, `dataPath` atau `specPath` untuk input besar. Batas berkas di atas tetap berlaku.
- Hanya ekstensi di tabel yang diterima, dan pesan error tidak pernah mengutip isi berkas. Jadi path yang salah ketik tidak bisa membawa berkas lain (misalnya `.env`) ke Figma.
- `dataPath` tidak menggeser nomor baris pada pesan kesalahan sintaks.
- Opsi ini hanya ada di server. Plugin tidak berubah, jadi cukup `bun run build` lalu sambungkan ulang MCP server.

### Builder (`build_design` / `update_nodes`)

Satu spec menggambarkan satu pohon node:

```json
{"type":"frame","name":"Card","width":360,"padding":24,"gap":12,"fill":"#FFFFFF","radius":16,"children":[
  {"type":"text","text":"Upgrade to Pro","size":20,"weight":600},
  {"type":"text","text":"Unlimited projects.","width":"fill","color":"#475569","lineHeight":1.5},
  {"type":"line","fill":"#E2E8F0"}
]}
```

- **Tipe node:** `frame` (auto layout vertikal bawaan), `component`, `text`, `rect`, `ellipse`, `line` (garis pembatas), `svg` (ikon, dengan nama Lucide lewat `icon: "search"` atau markup lewat `svg`), dan `instance` (komponen).
- **Grid:** `"layout": "grid"` dengan `columns` (jumlah kolom, atau ukuran seperti `[240, "fill"]`), opsional `rows`, `gap`, dan `rowGap`. Anak mengisi sel berurutan; `columnSpan` dan `rowSpan` membuatnya melebar atau meninggi. Anak yang tidak muat di sisa baris turun ke baris berikutnya, seperti di CSS.
- **Ukuran:** angka, `"fill"`, atau `"hug"`. Builder mengurus urutan yang diwajibkan Figma, misalnya `layoutMode` sebelum anak ditempel, `FIXED` sebelum resize, dan `FILL` sesudah node masuk ke parent. Sisi yang tidak disebut tetap berperilaku seperti semula: kalau hanya lebar yang diganti, tinggi yang mengikuti isi tetap mengikuti isinya.
- **Font:** dimuat otomatis, termasuk font lama saat teks diubah. Bobot boleh angka (`600`) atau nama style.
- **Ikon:** `width` menskalakan seluruh gambar, termasuk garisnya. `strokeWeight` menyetel tebal garis pada ukuran akhir itu, jadi `{ "type": "svg", "icon": "search", "width": 16, "strokeWeight": 1.5 }` bergaris 1,5px. `update_nodes` melakukan hal yang sama pada ikon yang sudah ada (gambar sampai 64px tanpa layout sendiri), dan `color` mengganti warnanya. Di dalam instance, ukuran dan garis ditolak dan error-nya menyebut komponen utama yang perlu diubah; `color` tetap bisa.
- **Huruf besar/kecil:** `textCase` berisi `none`, `upper`, `lower`, atau `title`, untuk seluruh teks atau sebagian lewat `spans`. Karakternya tetap seperti yang diketik. `textStyle` sudah mengaturnya, jadi keduanya tidak bisa dipakai bersama.
- **Validasi:** seluruh spec diperiksa sebelum ada node dibuat. Error menyebut lokasinya, misalnya `spec.children[2].fill: "blue-500" is not a color`, dan menyarankan nama properti yang benar (`backgroundColor` → `fill`).
- **Penempatan:** tanpa `parentId`, hasil ditaruh di ruang kosong di kanan konten yang ada; dengan `parentId` (dan opsional `index`), hasil disisipkan ke frame itu.
- **Layer bebas:** `absolute: true` dengan `x`, `y` mengeluarkan node dari alur auto layout. `constraints` (`left`/`right`/`center`/`stretch`/`scale` dan `top`/`bottom`/…) mengatur cara node mengikuti parent saat ukurannya berubah, misalnya `{ "horizontal": "stretch", "vertical": "bottom" }` untuk bar di tepi bawah.

### Token, komponen, dan data

- **`define_tokens`** mencocokkan berdasarkan nama. Menjalankannya lagi hanya mengubah yang berbeda, tidak membuat dobel, dan tidak menghapus apa pun. Nilai bisa berupa warna, angka, alias (`"{blue/500}"`), atau satu nilai per mode. Paket Figma yang hanya mengizinkan satu mode tetap jalan: mode yang tidak bisa dibuat dilaporkan di `skippedModes`.
- **`replace_usages`** memeriksa layer dan komponen utama, lalu token dan override instance. Jika ada `withinNodeId` atau `allPages: false`, token dan style global tetap utuh kecuali Anda memilih `inTokens: true`. Dengan `allPages: false` tanpa `withinNodeId`, targetnya adalah halaman aktif saat plugin menerima perintah. Pada instance library dan turunannya, penggantian variable atau style memerlukan bukti override langsung. Pratinjau memisahkan kandidat yang mungkin diwarisi dalam `possibleInherited`. Sebelum menghapus token, periksa `find_usages` dengan `insideInstances: true`. Untuk seluruh file, nilai bawaan `inTokens` tetap `true`. Gunakan `dryRun: true` untuk meninjau kandidat perubahan. Jumlah akhir bisa berbeda jika instance mengikuti perubahan komponen utama.
- **`fill_from_data`** mencocokkan kolom dengan nama layer atau properti komponen, dan mengisi `{{kolom}}` di dalam teks. Kolom bernilai true/false menampilkan atau menyembunyikan layer. `nodeId` wajib diisi. Batasnya 200 baris. CSV dari Excel dengan pemisah titik koma juga terbaca. Opsi `replaceSiblings: true` memeriksa semua layer sederajat yang nama dan tipenya sama sebelum menghapusnya. Proses berhenti jika ada komponen yang masih dipakai di luar seluruh kelompok layer yang akan dihapus.
- **`sync_copy`** menyimpan teks asli di samping teks baru. Teks yang berubah di Figma sejak diekspor dilaporkan sebagai konflik, bukan ditimpa. Dengan `copyName`, hasilnya masuk ke salinan layar, misalnya untuk bahasa lain. Di CSV, id diawali `#` supaya Excel tidak mengubahnya jadi jam.
- **`preview_design`** membuat salinan sementara dan menghapusnya langsung. Jika Figma memisahkan pembuatan dan penghapusan ke langkah berbeda, menekan Undo dapat memunculkan kembali salinan. Jangan edit salinan itu. Jika plugin mendeteksi salinan berpindah induk atau berisi layer baru, plugin membiarkannya untuk diperiksa. Perubahan isi pada layer yang sudah ada bisa luput dari pemeriksaan ini.

### File yang ditulis ke project

`export_tokens`, `export_assets`, dan `sync_copy` menulis ke disk. Path relatif dimulai dari folder kerja agent. Untuk mengganti isi file yang berbeda, gunakan `overwrite: true`. Hasil `export_tokens` boleh diperbarui jika masih memiliki header CSS atau `$description` JSON tingkat teratas dari generator. Simpan perubahan manual di file terpisah. Jika dua variable menghasilkan nama CSS atau Tailwind yang sama, ekspor berhenti sebelum file ditulis. Ubah nama variable atau nama kode web salah satunya di Figma.

### Kode Plugin API

`execute_code` tetap tersedia untuk hal yang butuh logika. Kodenya diturunkan ke ES2016 di server, jadi agent boleh memakai sintaks modern atau TypeScript. Di dalamnya, objek `h` menyediakan builder yang sama: `h.build`, `h.apply`, `h.setText`, `h.font`, `h.paint`, dan `h.color`. Tiga helper lain menutup jebakan Figma yang sering kena:

- `h.clone(node, { parent, index })`: menyalin node. Pakai ini, bukan `node.clone()`, saat salinan masuk ke frame dengan mode variable lain (misalnya dari layar Dark ke layar Light). Salinan biasa tetap membawa warna mode asalnya.
- `h.refreshVariables(node)`: meminta Figma menghitung ulang warna yang terikat variable pada node dan isinya. Ini perbaikan untuk temuan `stale-variable`.
- `h.annotate(node, "catatan **markdown**", "Development")`: menambah anotasi Dev Mode tanpa menghapus yang sudah ada.

Untuk menghapus, memindah, menyalin, atau mengurutkan layer, pakai `edit_layers`; aturan mode warna di atas sudah termasuk.

### Design system

Spec bisa memakai token dan komponen file, alih-alih nilai mentah:

```json
{"type":"frame","fill":{"variable":"color/surface"},"gap":{"variable":"spacing/4"},"effectStyle":"Shadow/Card","children":[
  {"type":"text","text":"Pengaturan","textStyle":"Heading/H2"},
  {"type":"instance","component":"Button","variant":{"Size":"Large"},"props":{"Label":"Simpan"}}
]}
```

- **Variable:** `{ "variable": "nama" }` untuk warna (fill, stroke, warna teks) dan angka (gap, padding, radius, strokeWeight). Nama boleh `Koleksi/nama`, id, atau key library.
- **Style:** `{ "style": "nama" }` untuk paint style, `textStyle` untuk teks, `effectStyle` untuk bayangan.
- **Instance:** `type: "instance"` dengan `component` (nama, id, atau key), `variant`, `props` (properti teks/boolean/swap), dan `texts` (override layer teks berdasarkan nama). `update_nodes` bisa mengganti variant dan properti instance yang sudah ada.
- **Gambar:** `place_image` mengembalikan `imageHash` yang bisa dipakai lagi sebagai `fill: { "image": "<hash>" }`.
- **Pesan error:** kesalahan menyebut pilihan yang tersedia, misalnya opsi variant, daftar properti, atau nama variable yang mirip.

#### Library tim

Plugin API tidak bisa melihat isi library, tapi bisa mengimpor berdasarkan key.

- **Variable library:** langsung bisa dipakai lewat nama (izin `teamlibrary`).
- **Komponen dan style library:**
  1. Buka file library sekali, jalankan plugin di sana, lalu minta agent memanggil `save_library_catalog`.
  2. Katalog disimpan di `~/.figma-mcp-bridge/libraries/` (bisa diubah dengan `FIGMA_BRIDGE_DATA_DIR`).
  3. Di file lain, `get_components` dan `get_styles` menampilkan isinya beserta key, dan builder mengimpornya saat dipakai.

  Hanya item yang sudah dipublish yang bisa diimpor.
- **Komponen library yang sudah dipakai di file** langsung terdeteksi dari instance-nya.

### Skill bawaan

Server membawa pengetahuan desain dalam bentuk skill (`skills/<nama>/SKILL.md`), ditulis khusus untuk tool di bridge ini:

| Skill | Isi |
| --- | --- |
| `ui-design` | Apa yang didesain, di Figma maupun kode: membedakan desain baru, perombakan, dan perapian; mencari satu ide dari subjeknya; memilih huruf dan warna; menyusun; menguji keadaan ekstrem; menilai gambarnya. Tujuh file lain berisi rinciannya: arah, angka dasar, jenis layar, perombakan, penilaian, Figma, web |
| `design-direction` | Merencanakan, membangun, dan meninjau layar dengan design system di file. Termasuk uji tata letak responsif, bekerja bersama agent lain, dan memeriksa edit yang terputus |
| `polish-screen` | Merapikan layar yang sudah jadi supaya tidak terlihat generik: bekerja pada salinan di sebelah aslinya, mengukur, mengerjakan lima tahap (jarak, sudut, perataan dan ikon, tipografi, isi), lalu membandingkan sekali dengan aslinya. Informasi tidak boleh hilang |
| `design-system` | Membangun dan mengaudit variable, style, serta komponen. Lima referensi membahas arsitektur dan format token, state dan mutu komponen, dokumentasi, tata kelola, serta migrasi dengan cakupan terbatas |
| `accessibility` | Menerapkan WCAG 2.2 saat mendesain. Mengaudit tanpa mengedit, memeriksa kontras dan target, serta merinci fokus, input, pemulihan dari kesalahan, dan pengujian di produk |
| `ux-writing` | Teks antarmuka: tombol, label, error, empty state, konfirmasi, format angka/tanggal Indonesia dan Inggris, dan pola yang terdengar seperti tulisan mesin. Satu file lain membahas penerjemahan |
| `copywriting` | Teks yang harus meyakinkan: landing page, headline, harga, promo, iklan, app store, pesan. Pesannya dulu baru kata-katanya, dan hanya klaim yang ada sumbernya. Empat file lain: klaim (dengan Etika Pariwara Indonesia dan UU Perlindungan Konsumen), urutan dan panjang per tempat, suara brand untuk tim, bahasa Indonesia |
| `data-visualization` | Memilih grafik yang aksesibel, memeriksa metrik dan skala, menangani data kosong, dan membangun tabel dengan `fill_from_data` |
| `usability-review` | Menilai layar atau alur tanpa mengedit: menelusuri tugas, sepuluh heuristik Nielsen, tingkat keparahan 0–4, pola menipu, dan laporannya |
| `design-handoff` | Menyiapkan catatan dan tautan dengan `prepare_handoff`, menghubungkan dan memeriksa alur prototipe dengan `link_prototype`, lalu membandingkan hasil implementasi dengan desain |

Skill tersedia lewat tiga jalur:

- **Tool `get_skill`:** agent membacanya sendiri sebelum mulai. Instruksi server dan deskripsi `build_design` mengarahkan agent ke skill yang sesuai. Agent tetap memutuskan sendiri apakah mengikutinya; kalau tidak, minta agent membaca `ui-design` dulu. Parameter `file` membuka file yang dirujuk skill.
- **Resource MCP:** `skill://figma-bridge/<nama>`, dan `skill://figma-bridge/<nama>/references/<file>.md` untuk file milik sebuah skill, bisa dilampirkan manual.
- **Prompt MCP:** perintah siap pakai yang menyertakan skill terkait.

| Prompt | Fungsi |
| --- | --- |
| `design_screen` | Rancang layar dari brief (argumen `brief`, opsional `platform`) |
| `polish_screen` | Rapikan layar yang sudah jadi pada salinan di sebelah aslinya (opsional `nodeId` dan `notes`) |
| `audit_design` | Tinjau frame tanpa mengedit: usability, aksesibilitas, copy, konsistensi token |
| `setup_design_system` | Buat atau perluas variable, style, dan komponen |
| `review_copy` | Usulkan perbaikan teks; diterapkan setelah disetujui |

Di Claude Code, prompt muncul sebagai perintah `/mcp__figma-bridge__design_screen` dan seterusnya. Di Claude Desktop, prompt ada di menu lampiran (+) bagian figma-bridge.

`ui-design` juga bisa dipakai tanpa server ini, misalnya untuk halaman web. Untuk memasangnya sebagai skill pribadi, salin foldernya: `cp -R skills/ui-design ~/.claude/skills/` untuk Claude Code, `~/.agents/skills/` untuk Codex. Salin lagi setelah ada pembaruan.

Teks skill ditulis untuk project ini. Sumber ide dan lisensinya tercantum di [skills/NOTICE.md](../skills/NOTICE.md).

### Pemeriksaan desain

`check_design` memeriksa sebuah frame beserta isinya. Setiap temuan menyebut id node, jalur layer, dan saran perbaikan.

| Tingkat | Aturan |
| --- | --- |
| error | teks tidak muat di kotaknya, atau kata-katanya terpotong menjadi beberapa huruf per baris karena kotaknya terlalu sempit; font tidak terpasang |
| warning | konten terpotong oleh frame yang meng-clip; anak keluar dari parent auto layout; layer berada sepenuhnya di luar frame-nya; frame auto layout masih 100px bawaan; kontras teks di bawah WCAG AA; border dan ikon kontrol di bawah 3:1; target sentuh di bawah 24px; warna sama dengan token tapi tidak terhubung; salinan yang masih menampilkan warna mode variable lain (`stale-variable`); isi lebih panjang dari ruang di dalam padding frame-nya (`padding-eaten`); baris yang teksnya mulai beberapa piksel di luar garis baris lain (`near-alignment`) |
| info | warna di luar palet file; teks tanpa text style; nama layer bawaan ("Frame 12"); target sentuh di bawah 44px di layar ponsel; aturan kerapian di bawah |

Aturan kerapian mengukur hal-hal yang membuat layar terlihat ceroboh atau generik. Tingkatnya info, karena masing-masing bisa saja disengaja:

| Aturan | Yang ditemukan |
| --- | --- |
| `nested-radius` | Sudut yang lebih bulat daripada yang dimungkinkan sudut di luarnya (radius luar dikurangi jaraknya) |
| `grouping` | Kelompok yang jaraknya tidak lebih jauh daripada jarak isi di dalamnya |
| `sibling-mismatch` | Kartu sejenis yang padding, gap, atau radiusnya beda beberapa piksel |
| `icon-size` | Ikon dalam satu daftar dengan ukuran berbeda |
| `focal-point` | Dua teks terbesar di layar hampir sama besar |
| `small-text` | Teks di bawah 12px |
| `uppercase-labels` | Tiga atau lebih label kecil berhuruf kapital dan renggang |
| `invisible-surface` | Fill yang tidak bisa dibedakan dari yang ada di belakangnya |
| `duplicate-heading` | Dua bagian dengan judul yang sama |
| `mixed-formats` | Tahun ditulis dengan dua cara (`2026` dan `26`) |
| `unlinked-number` | Gap, padding, atau radius yang sama dengan variable angka tapi tidak terhubung |

Aturan ini membandingkan layar dengan dirinya sendiri dan dengan variable di file, bukan dengan satu gaya tertentu: tidak ada warna, font, atau skala jarak yang dianggap salah. Laporan lengkap juga berisi `measured`, yaitu gap, padding, radius, ukuran teks, dan ukuran ikon yang dipakai beserta jumlahnya. Temuan untuk beberapa layer mencantumkan layer lainnya di `alsoNodeIds`.

Kontrol (tombol, input, link, dan sejenisnya) dikenali dari nama layer, nama komponen, atau link prototipenya.

`fix_design` memperbaiki enam aturan yang jawabannya bisa pasti: warna atau angka yang cocok dengan tepat satu token (`unlinked-token`, `unlinked-number`; untuk angka, nama atau scope token juga harus menyebut kegunaannya, misalnya `space/16` atau `radius/md`), teks yang cocok dengan tepat satu text style (`unstyled-text`), kotak teks yang terlalu pendek (`text-overflow`; yang terlalu sempit diserahkan kepada Anda), sudut yang seharusnya mengikuti sudut di luarnya (`nested-radius`), dan `stale-variable`. Sisanya dikembalikan di `needsDecision` beserta pilihannya, misalnya sudut pada deretan kartu yang harus tetap seragam.

Tool yang mengubah desain otomatis menjalankan pemeriksaan ini dan melaporkan error dan warning di field `check`, jadi agent bisa langsung memperbaikinya. Isi instance diperiksa di komponen utamanya. Aturan `stale-variable` hanya jalan di `check_design`, karena Figma baru menyimpan warna hasil variable sesaat setelah sebuah panggilan selesai.

Catatan teknis untuk `stale-variable`: di Figma, node hasil `clone()` yang langsung dipindah ke frame bermode lain tetap menyimpan warna mode asalnya, baik di `fills` maupun di layar, walau ikatan variable-nya utuh. Memasang ulang paint yang sama tidak membantu. Menyetel mode eksplisit lalu mengembalikannya membuat Figma menghitung ulang seluruh isi node; itulah yang dilakukan `h.refreshVariables`.

### Keamanan

- Tunggu `select_file` berhasil sebelum mengirim perintah untuk file tersebut, termasuk pembacaan. Konfirmasikan koneksi aktif melalui `get_status`. Target dikunci sejak potongan pertama pesan diterima. Panggilan paralel dapat masih memakai file sebelumnya atau ditolak bila koneksi aktif berubah.
- Plugin mengantrekan perubahan dokumen. Figma dapat memisahkan satu panggilan menjadi beberapa langkah atau menggabungkan edit pengguna dengan edit bridge. Hindari mengedit dokumen bersamaan. Periksa dokumen sesudah kegagalan atau pembatalan.
- Sejak protokol 4, plugin meminta izin mulai setelah giliran tiba. Server hanya memberi izin sekali untuk permintaan yang masih aktif pada koneksi asal, dengan sisa durasi setelah pengiriman dan antrean. Plugin juga menghitung waktu tunggu izin. Jam server dan plugin boleh berbeda. Protokol 5 menambahkan pemeriksaan tumpang tindih di bawah ini. Edit memerlukan protokol yang sama di kedua sisi, jadi perbarui server, kode plugin, dan `ui.html` bersama.
- Edit yang dikirim bersamaan sampai ke plugin sesuai urutan tibanya, walaupun edit sebelumnya masih membaca berkas atau dikompilasi. Urutan ini berlaku per file, waktu tunggunya memotong batas waktu panggilan itu sendiri, dan pembacaan tidak ikut menunggu.
- Plugin menangkap target implisit saat menerima perintah. Bersama setiap edit, server juga mengirim daftar edit lain pada koneksi yang sama yang sedang berjalan atau dikirim sejak potongan pertama pesan MCP-nya diterima hingga edit itu dikirim, termasuk selama pembacaan berkas dan kompilasi. Sebelum skrip dimulai, plugin membandingkan halaman dan seleksi dengan keadaan sebelum edit pertama dalam daftar itu. Halaman yang berubah membuat skrip ditolak. Seleksi yang berubah membuat skrip ditolak jika skrip mungkin membacanya. Edit yang tidak mengubah keduanya tidak pernah menyebabkan penolakan. Hal yang sama berlaku untuk tindakan pengguna selama skrip menunggu, sejauh teramati plugin: klik tidak menghentikan skrip yang memakai ID node eksplisit.
- Perintah lain yang tidak menyebut target memakai daftar yang sama. `prepare_handoff`, `fix_design`, `preview_design` dan `sync_copy` dengan `copyName` melewati pilihan otomatis build dalam daftar itu dan memakai seleksi sebelumnya. Jika seleksi berubah karena hal lain, misalnya klik pengguna atau `show_in_figma`, perintah ditolak sebelum mengubah apa pun. `build_design`, `place_image` dan `replace_usages` pada halaman aktif ditolak jika halamannya berubah. Panggilan yang baru tiba setelah build dijawab dianggap dikirim sesudahnya, juga bila tertahan di belakang pesan berukuran beberapa MB. Dengan ID eksplisit, semua ini tidak berlaku.
- Build memilih hasilnya, kecuali ada skrip menunggu atau tampilan berubah. Pilihan itu dikembalikan untuk skrip yang dikirim sebelum build selesai, jadi setelah panggilan paralel seperti ini frame baru tidak terpilih. `show_in_figma` menunggu, paling lama 30 detik, skrip yang dikirim sebelumnya dan mungkin memakai seleksi atau halaman aktif. Skrip menunggu `show_in_figma` yang sedang berjalan. Perpindahan halaman yang belum diselesaikan Figma tidak bisa ditarik kembali. Karena itu, setelah `show_in_figma` dibatalkan, skrip yang memakai halaman menunggu sampai perpindahan itu selesai, lalu menolak dimulai karena halamannya berubah. Perpindahan halaman yang dimulai skrip sendiri tanpa `await` tidak dilacak.
- Apa yang mungkin dilakukan skrip dinilai dari teks hasil kompilasi. Kunci dinamis, `Object.entries`, spread, `JSON.stringify`, `eval` dan sejenisnya dihitung sebagai membaca seleksi. Penghitung angka, `id` dan `type` layer, serta kunci pada objek yang ditulis skrip itu sendiri tidak dihitung. Ini bukan analisis atas apa yang dilakukan kode, dan kode yang sengaja menyembunyikan akses masih bisa lolos. Server tidak mengetahui niat klien, dan tidak melihat klik pengguna sebelum plugin menerima perintah. Event yang digabung juga dapat menyembunyikan perubahan sementara. Gunakan ID node eksplisit untuk panggilan paralel.
- Skrip yang teksnya tidak memuat apa pun yang bisa mengubah dokumen tidak membuka langkah undo, sehingga kegagalannya tidak bisa ikut menghapus edit pengguna. Panggilan yang tidak dikenal pemeriksaan dianggap mengubah dokumen. Skrip yang mungkin mengubah sesuatu tetap mendapat satu undo saat gagal, juga bila gagal sebelum perubahan pertamanya, dan undo itu bisa mencakup edit pengguna pada saat yang sama. Penulisan lewat kunci dinamis, seperti `n[c.type] = c.value`, selalu dihitung sebagai perubahan, kecuali pada objek yang ditulis skrip itu sendiri. `edit_layers` menelusuri seluruh batch sebelum menerapkan operasi pertama, termasuk komponen dan instance yang dipindahkan di dalamnya, sehingga kesalahan yang dapat dikenali pada operasi berikutnya tidak mengubah apa pun. Instance yang dibuat oleh salinan dalam batch yang sama baru dihitung kemudian, dan Figma masih bisa menolak operasi karena alasannya sendiri.
- Setelah gangguan, cocokkan `Command ID` di pesan kesalahan dengan `get_status.recentCancellations[].id`. Klien yang membatalkan sendiri bisa kehilangan balasan server. Untuk itu, lihat `bridge.recentInterruptions` di `get_status`, atau `recentInterruptions` di tingkat teratas saat terputus. Server menyimpan hingga 10 gangguan edit dengan ID koneksi, perintah, alasan dan waktu `observedAt`. Riwayat plugin menyimpan 10 pembatalan teramati beserta `cancelledAt` dan dapat mencocokkan pembatalan terlambat untuk 32 perintah terakhir yang selesai. Waktu ISO berasal dari jam masing-masing. Utamakan ID dan pastikan dokumennya benar.
- `lastCancellation` menunjuk pembatalan terakhir. Edit bisa `committed` sebelum screenshot selesai. `preview complete` berarti salinan sudah dihapus secara eksplisit. `unconfirmed` berarti hasil akhir harus diperiksa, termasuk jika ada bukti percobaan undo.
- `undo` mencatat `not attempted` jika undo dilewati, `unverified` jika percobaan tidak dapat diverifikasi, atau `marker removed` jika penanda sudah tidak terbaca setelah undo. Hilangnya penanda tidak membuktikan edit mana yang dipulihkan. Perubahan awal bisa tertinggal dan perubahan lain dalam langkah yang sama bisa ikut hilang.
- Saat gagal, bridge menunggu setter style dan reaksi yang dilacak hingga satu detik. Jika `get_status.writeLock` masih ada, tunggu hingga setter selesai atau gagal dan periksa lagi. `setters: "settled"` dan `settersSettledAt` hanya menandakan promise sudah selesai, termasuk jika ditolak. Periksa nilai layer yang terpengaruh.
- Koneksi ulang pada sesi plugin yang sama mempertahankan kunci. Bila setter macet permanen, tidak ada cara aman untuk memaksa pelepasan kunci. Memulai ulang plugin menghapus kunci dan riwayat lokal, sementara operasi lama mungkin masih berjalan. Jangan menganggap sesi baru sebagai bukti aman untuk mengulang. Periksa dokumen, konfirmasi target di `get_status`, dan pilih kembali koneksi bila perlu. Tunda edit jika hasilnya masih meragukan.
- Gunakan `await` untuk semua pekerjaan. Kode sinkron tidak dapat diinterupsi. Pembatalan setelah pemberian izin bisa terlambat. Panggilan API Figma yang sudah berjalan, termasuk panggilan langsung dari skrip, bisa selesai sesudah undo. Listener `figma.on` tetap terdaftar. Saat ekspor aset, token, atau teks dibatalkan, penulisan yang sudah dimulai bisa selesai. File yang telah ditulis tetap ada.
- Kode yang memanggil `figma.commitUndo()`, `figma.triggerUndo()`, atau `figma.closePlugin()` ditolak sebelum dijalankan.
- Agent diminta memanggil `save_checkpoint` sebelum mengubah desain yang sudah ada.
- `edit_layers` menolak menghapus komponen yang masih punya instance, kecuali diminta dengan `evenIfUsed: true`.
- Link Dev Mode dari `prepare_handoff` disimpan Figma di luar riwayat file, jadi tidak ikut undo. Di sebagian paket Figma menolaknya; penolakan itu dilaporkan dan bagian lain tetap jadi.

Bridge tidak menelusuri riwayat sampai penanda awal. `preview_design`, `prepare_handoff`, `create_component_set` dan `save_checkpoint` melewati undo otomatis. Status, catatan, properti dan perubahan sebagian bisa tetap ada.

- Jika target atau input ternyata salah sebelum fase tulis, `build_design`, `update_nodes`, `edit_layers`, `link_prototype`, `fill_from_data`, `fix_design`, `place_image`, `replace_usages`, `define_tokens` dan `sync_copy` tidak membuka langkah undo atau memanggil undo. `edit_layers` dan `link_prototype` memeriksa ID satu batch lebih dulu. `define_tokens` memeriksa seluruh spesifikasi, termasuk style dan font, sebelum penulisan pertama. Penempatan dan reaksi masih bergantung pada keadaan saat masing-masing operasi berjalan. Kegagalan sesudah penulisan dimulai bisa memicu satu percobaan undo, yang dapat mengenai edit pengguna sejak saat itu.
- `create_component_set` memeriksa target properti, konflik tipe, font, pilihan dan nilai awal swap sebelum konversi. Pencarian kunci pustaka dapat mengimpor komponen saat pemeriksaan. Figma masih dapat menolak penggabungan atau pengikatan. Periksa ID asal dan hasil pada pesan kesalahan. Konversi yang berhasil bisa mengganti ID walaupun keseluruhan panggilan gagal. Jika API gagal sebelum mengembalikan ID, periksa struktur dokumen langsung.
- Penulisan status Dev Mode dan perubahan properti komponen menutup langkah undo Figma lebih awal. Jika teks skrip menyebut salah satunya (`devStatus`, `addComponentProperty`, `editComponentProperty`, `deleteComponentProperty`) dan tampak menulis lewat nama itu, kegagalan melewati undo otomatis, karena satu undo lagi bisa mengenai edit sebelumnya. Perubahan skrip bisa tertinggal. Pembacaan, serta loop atau penulisan dinamis tanpa nama tersebut, tetap mendapat undo otomatis. Nama yang baru dirangkai saat skrip berjalan tidak dikenali. Skrip itu mendapat satu undo seperti biasa. Pada mock, undo tersebut menghapus perubahan sesudah penulisan status dan membiarkan langkah pengguna sebelumnya.
- Untuk kegagalan biasa setelah fase tulis dimulai, bridge mencoba paling banyak satu undo setelah menutup langkah dengan penanda miliknya. Mock menunjukkan langkah tersebut bisa memuat edit pengguna yang belum ditutup. Periksa hasil sebelum mengulang operasi atau menekan Undo.

JavaScript tidak bisa dihentikan dari luar, tapi kode yang menunggu hanya bisa bangun lewat callback. Karena itu setiap callback promise dan timer milik sebuah panggilan dibungkus, lalu diabaikan begitu panggilannya dibatalkan (lihat `plugin/src/run.ts`). Mekanisme ini bergantung pada target build ES2016, yang mengubah `await` menjadi callback; jangan dinaikkan ke ES2017.

## Masalah umum

- **Jendela plugin terus menampilkan "Belum ada agent yang tersambung"**: agent belum berjalan, atau Windows tidak bisa menjangkau `localhost:3055` di WSL. Untuk kasus kedua, aktifkan `networkingMode=mirrored` di `%UserProfile%\.wslconfig` lalu `wsl --shutdown`.
- **`export_node` atau `screenshot` gagal karena jendela tersembunyi**: Figma berhenti me-render saat jendelanya diminimize atau tertutup penuh oleh jendela lain. Taruh Figma berdampingan dengan terminal. Tool lain tetap jalan di latar belakang, kecuali pindah halaman (`figma.setCurrentPageAsync`), yang menunggu sampai jendela terlihat lagi.
- **"the Figma plugin is version X but this MCP server is Y"**: ikuti langkah [Setelah update](#setelah-update).
- **Error izin `teamlibrary`**: plugin masih memakai manifest lama. Salin ulang `manifest.json` (atau import ulang manifest), lalu jalankan ulang plugin.
- **"Ports 3055 to 3064 are all in use"**: sepuluh sesi agent sedang menjalankan server ini. Tutup salah satunya. Saat sebuah sesi berakhir, servernya menyelesaikan edit yang sudah diterima, melepas port, lalu berhenti. Server yang dimulai sebelum perilaku ini ditambahkan tetap memegang port sampai prosesnya dihentikan.
- **Agent kedua bilang plugin tidak tersambung**: jendela plugin dibuka oleh versi lama yang hanya mengenal port 3055. Tutup, lalu jalankan lagi pluginnya.
- **Ganti port**: ubah di tiga tempat, yaitu env `FIGMA_BRIDGE_PORT` (satu port, atau rentang seperti `3055-3064`), `DEFAULT_PORT` dan `LAST_PORT` di `src/protocol.ts` (lalu jalankan `bun run build`), dan `devAllowedDomains` di `plugin/manifest.json`.

## Beberapa agent sekaligus

Setiap sesi agent menjalankan servernya sendiri, di port kosong pertama dari 3055 sampai 3064. Jendela plugin tersambung ke semuanya dan menampilkan tiap agent dengan folder dan portnya. Sesi yang terbuka tapi diam juga tampil. Sesi baru muncul dalam beberapa detik.

- **Edit berjalan bergiliran.** Figma punya satu riwayat undo dan satu thread plugin, jadi plugin mengerjakan satu edit pada satu waktu, sesuai urutan datang. Pembacaan tetap jalan. Waktu tunggu ikut dihitung dalam batas waktu edit; pesan kesalahannya menyebut agent yang ditunggu.
- **`get_status`** mencantumkan agent lain di `otherAgents`, dan hanya pembatalan milik agent yang bertanya.
- **`get_changes`** menyimpan daftar per agent. Perubahan dari pengguna menjadi berita untuk semua agent. Perubahan dari agent lain dicantumkan terpisah di `byOtherAgents`.
- **Tampilan pengguna tidak berpindah.** Selama agent lain yang masih tersambung mengedit dalam satu menit terakhir, hasil build tidak dipilih dan tidak digulir ke layar.
- **Perintah tanpa layer yang jelas** ditolak jika agent lain mungkin memindahkan selection atau halaman dalam satu menit terakhir tanpa diketahui pemanggil. Panggil `get_status` atau `get_selection` dulu, lalu ulangi.

Tidak ada yang mencegah dua agent mengubah layer yang sama secara berurutan. Beri tiap agent layarnya sendiri. Saat sebuah edit gagal, undo-nya masih bisa mengenai edit Anda sejak saat itu, seperti sebelumnya; edit agent lain berada di langkah undo yang terpisah.

## Jendela plugin

Jendela ini menampilkan pekerjaan agent selama Anda melihat file.

- **Tab**: satu untuk tiap agent yang tersambung, dengan port dan keadaannya: *bekerja*, *menunggu* giliran, atau *siap*. Kalau ada dua agent atau lebih, tab *Semua* menampilkan semuanya.
- **Gambar**: layar yang sedang dikerjakan, dengan kursor agent di layer yang diubahnya. Gambar dibuat di dalam plugin dan tidak keluar dari jendelanya.
- **Kegiatan**: apa yang sedang dilakukan agent dengan kata sehari-hari, dan nama tool-nya kecil di bawahnya.
- **Perubahan**: tiap layer dengan nilai sebelum dan sesudahnya, serta tombol *Sebelum* dan *Sesudah* untuk melihat layarnya. Tombol bidik memilih layer itu di kanvas. Ukuran dan posisi hanya ditulis kalau memang diminta agent, atau kalau tidak ada hal lain yang berubah.
- **Riwayat**: panggilan sebelumnya sejak jendela dibuka. Klik salah satu untuk melihatnya lagi; edit berikutnya mengembalikan jendela ke kegiatan terbaru.
- **Kegagalan**: apa yang terjadi, apakah ada yang berubah di file, dan pesan aslinya.
- **Jendela kecil**: tombol dua panah mengecilkannya menjadi satu baris per agent. Plugin mengingat pilihan ini. Selama kecil, tidak ada gambar yang dibuat.

Sebuah edit menunggu gambar "sebelum" paling lama 0,3 detik. Di file nyata, satu perubahan memakan sekitar 30 ms, atau sekitar 120 ms tepat sesudah skrip. Agent dengan server versi lama juga tampil, dengan nama perintah yang dikirimnya, bukan tool yang dipanggilnya.

### Kursor agent di kanvas

Tiap agent punya kursor bernama di kanvas, di layer yang terakhir diubahnya. Tombol panah di jendela plugin menyembunyikan atau menampilkannya, dan pilihan itu diingat.

Figma tidak menyediakan kursor untuk plugin, jadi kursor ini layer sungguhan: grup terkunci bernama `Kursor …`. Akibatnya:

- Kursor hanya berpindah saat agent mengubah file. Saat agent membaca atau memeriksa, kursornya diam.
- Rekan yang membuka file yang sama ikut melihatnya, dan ekspor satu halaman penuh ikut memuatnya. Ekspor frame tidak.
- Sekali undo membatalkan edit beserta perpindahan kursornya.
- Tool lain melewatinya. Selama skrip `execute_code` yang mengubah file berjalan, atau versi disimpan, semua kursor di halaman itu dilepas dulu. Skrip yang hanya membaca masih bisa melihatnya.
- Kursor hilang lima menit setelah edit terakhir agent itu, sepuluh detik setelah agent terputus, dan saat jendela plugin ditutup. Kalau Figma tertutup mendadak, sisanya dibersihkan saat plugin dijalankan lagi.

## Pengembangan

```bash
bun run test        # build, lalu tes end-to-end di Bun
bun run test:node   # tes yang sama di Node, memakai `node --test`
```

Setiap berkas tes punya port sendiri. `TEST_PORT_OFFSET=100` menggeser semuanya, supaya Bun dan Node bisa diuji bersamaan.

Tes menjalankan MCP client sungguhan → `dist/server.js` → WebSocket → `plugin/code.js` (dan untuk jendela plugin juga `plugin/ui.html`), dengan API Figma tiruan di `test/mock-figma.mjs`. Mock itu meniru aturan Figma yang sering bikin error: font harus dimuat, `FILL`/`HUG` hanya di tempat yang valid, dynamic page loading, dan semantik undo yang diamati di Figma asli.

| Bagian | Lokasi |
| --- | --- |
| Server MCP dan tool dasar | `src/server.ts` |
| Tool lain, per kelompok | `src/tools/` |
| Baca/tulis file, CSV, dan berkas spec/kode/data | `src/files.ts` |
| Format token (CSS, Tailwind, JSON) | `src/token-format.ts` |
| Ikon Lucide dan pencariannya | `src/icons.ts` |
| Warna untuk `make_palette` | `src/palette.ts`, `skills/ui-design/scripts/palette.mjs` |
| Jembatan WebSocket, urutan panggilan | `src/bridge.ts` |
| Pesan masuk: batas ukuran, urutan, akhir sesi | `src/stdio.ts` |
| Apa yang mungkin dilakukan skrip, dinilai dari teksnya | `src/script-effects.ts` |
| Protokol bersama dan versi | `src/protocol.ts` |
| Skema spec untuk agent | `src/spec-schema.ts` |
| Katalog library | `src/catalog.ts` |
| Plugin: loop pesan | `plugin/src/code.ts` |
| Plugin: builder | `plugin/src/builder.ts` |
| Plugin: pencarian variable/style/komponen | `plugin/src/library.ts` |
| Plugin: pemeriksaan, perbaikan, preview | `plugin/src/checks.ts`, `fix.ts`, `preview.ts` |
| Plugin: aturan kerapian, angka dan token | `plugin/src/craft.ts`, `numbers.ts` |
| Plugin: isi di belakang layer, membaca layer sekali saja, ikon | `plugin/src/surfaces.ts`, `reader.ts`, `icons.ts` |
| Plugin: token, pemakaian, audit | `plugin/src/tokens.ts`, `usages.ts`, `audit.ts` |
| Plugin: layer, komponen, data, teks | `plugin/src/layers.ts`, `components.ts`, `data.ts`, `copy.ts` |
| Plugin: konteks kode, handoff, prototipe | `plugin/src/code-context.ts`, `handoff.ts` |
| Plugin: perubahan oleh pengguna | `plugin/src/changes.ts` |
| Plugin: antrean, undo dan rollback | `plugin/src/mutation.ts` |
| Plugin: halaman dan seleksi selama skrip menunggu | `plugin/src/view.ts` |
| Plugin: menghentikan kode yang masih menunggu | `plugin/src/run.ts` |
| Plugin: apa yang ditampilkan jendela tentang sebuah edit, beserta gambarnya | `plugin/src/activity.ts`, `activity-types.ts` |
| Jendela plugin: sambungan, kata-kata, tata letak | `plugin/src/ui/` |
| Kursor agent di kanvas | `plugin/src/cursors.ts` |
| Membangun `plugin/code.js` dan `plugin/ui.html` | `scripts/build-plugin.mjs` |
| Skill bawaan (dimuat oleh `src/skills.ts`) | `skills/` |

## Batasan

- Figma harus terbuka dan plugin harus berjalan; tidak bisa headless.
- Tanpa pilihan eksplisit, perintah dikirim ke plugin yang terakhir terhubung. `select_file` mempertahankan pilihan jika koneksi sesi plugin yang sama pulih. Setelah server atau plugin dijalankan ulang, gunakan `get_status` lalu pilih ulang nomor koneksi dengan `select_file`. Nama yang sama bisa merujuk ke dokumen lain. Input berupa angka saja selalu dianggap ID koneksi. Untuk dokumen bernama angka, gunakan ID yang ditampilkan `get_status`.
- Jika hasil `get_changes` memuat `omitted`, ulangi panggilan dengan `keep: false` untuk membaca sisanya. Dengan `keep: true`, daftar perubahan tetap tersedia.
- `get_changes` hanya memantau halaman yang dibuka selama plugin berjalan. Editan Anda yang jatuh tepat saat agent sedang mengubah file (sampai 0,4 detik sesudahnya) bisa terlewat, karena Figma tidak membedakan keduanya.
- Paling banyak sepuluh sesi agent sekaligus, satu per port. Editnya bergiliran.
- Komentar, membaca version history, dan daftar file/project tidak tersedia (itu hanya ada di REST API).
