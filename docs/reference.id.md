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
2. Di Figma: `Plugins` → `Development` → `Figma MCP Bridge`. Jendela plugin harus tetap terbuka; statusnya berubah jadi **Connected to MCP server**.
3. Minta agent mendesain, misalnya "buat layar login mobile di Figma memakai komponen dan warna file ini, lalu periksa hasilnya".

## Setelah update

Setelah menarik versi baru dan menjalankan `bun run build`:

1. Tutup jendela plugin di Figma, lalu jalankan lagi.
2. Kalau Anda mengimpor plugin dari folder Windows, salin ulang `manifest.json`, `code.js`, dan `ui.html` lebih dulu.
3. Restart sesi agent, atau sambungkan ulang MCP server (`/mcp` di Claude Code).

Kalau versi plugin dan server berbeda, setiap tool menampilkan peringatan.

## Tools

| Kelompok | Tool | Fungsi |
| --- | --- | --- |
| Membaca | `get_status` | Koneksi, file, halaman, selection, dan apakah jendela Figma terlihat |
| | `get_document_info` | Daftar halaman dan node tingkat atas di halaman aktif |
| | `get_selection` / `get_node` | Detail node yang dipilih, atau satu node berdasarkan id |
| | `find_nodes` | Cari layer berdasarkan nama, isi teks, atau tipe, di satu node, halaman ini, atau semua halaman; `fullText` untuk teks utuh |
| | `get_changes` | Apa yang Anda (atau rekan) ubah sejak agent terakhir melihat |
| Design system | `get_styles` | Style lokal (warna, teks, efek) dan variable; opsional variable library tim dan style dari katalog |
| | `define_tokens` | Buat atau perbarui variable (dengan mode Light/Dark) dan style dari satu spec |
| | `get_components` | Komponen dan component set beserta properti dan variant-nya, komponen library yang sudah dipakai, dan isi katalog library |
| | `create_component_set` | Gabungkan layer jadi komponen dengan variant, dan pasang properti teks, boolean, dan swap |
| | `find_usages` / `replace_usages` | Cari di mana token, style, atau komponen dipakai, dan ganti A dengan B di semua tempat |
| | `audit_design_system` | Token tak terpakai, nilai dobel, komponen tanpa deskripsi atau state |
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
| | `preview_design` | Coba layar di beberapa lebar, mode Dark, dan teks panjang, tanpa mengubah file |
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
- Hanya ekstensi di tabel yang diterima, dan pesan error tidak pernah mengutip isi berkas. Jadi path yang salah ketik tidak bisa membawa berkas lain (misalnya `.env`) ke Figma.
- `dataPath` tidak menggeser nomor baris pada pesan error sintaks, dan panggilan tetap satu langkah undo.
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
- **Ukuran:** angka, `"fill"`, atau `"hug"`. Builder mengurus urutan yang diwajibkan Figma, misalnya `layoutMode` sebelum anak ditempel, `FIXED` sebelum resize, dan `FILL` sesudah node masuk ke parent.
- **Font:** dimuat otomatis, termasuk font lama saat teks diubah. Bobot boleh angka (`600`) atau nama style.
- **Validasi:** seluruh spec diperiksa sebelum ada node dibuat. Error menyebut lokasinya, misalnya `spec.children[2].fill: "blue-500" is not a color`, dan menyarankan nama properti yang benar (`backgroundColor` → `fill`).
- **Penempatan:** tanpa `parentId`, hasil ditaruh di ruang kosong di kanan konten yang ada; dengan `parentId` (dan opsional `index`), hasil disisipkan ke frame itu.
- **Layer bebas:** `absolute: true` dengan `x`, `y` mengeluarkan node dari alur auto layout. `constraints` (`left`/`right`/`center`/`stretch`/`scale` dan `top`/`bottom`/…) mengatur cara node mengikuti parent saat ukurannya berubah, misalnya `{ "horizontal": "stretch", "vertical": "bottom" }` untuk bar di tepi bawah.

### Token, komponen, dan data

- **`define_tokens`** mencocokkan berdasarkan nama. Menjalankannya lagi hanya mengubah yang berbeda, tidak membuat dobel, dan tidak menghapus apa pun. Nilai bisa berupa warna, angka, alias (`"{blue/500}"`), atau satu nilai per mode. Paket Figma yang hanya mengizinkan satu mode tetap jalan: mode yang tidak bisa dibuat dilaporkan di `skippedModes`.
- **`replace_usages`** mengubah layer biasa dan komponen utama dulu, lalu token yang mengambil nilainya dari sana, lalu override di instance. `dryRun: true` hanya melaporkan.
- **`fill_from_data`** mencocokkan kolom dengan nama layer atau properti komponen, dan mengisi `{{kolom}}` di dalam teks. Kolom bernilai true/false menampilkan atau menyembunyikan layer. Batasnya 200 baris. CSV dari Excel dengan pemisah titik koma juga terbaca.
- **`sync_copy`** menyimpan teks asli di samping teks baru. Teks yang berubah di Figma sejak diekspor dilaporkan sebagai konflik, bukan ditimpa. Dengan `copyName`, hasilnya masuk ke salinan layar, misalnya untuk bahasa lain. Di CSV, id diawali `#` supaya Excel tidak mengubahnya jadi jam.
- **`preview_design`** bekerja pada salinan sementara yang dibatalkan lagi setelahnya. File dan riwayat undo tidak berubah.

### File yang ditulis ke project

`export_tokens`, `export_assets`, dan `sync_copy` menulis ke disk. Path relatif dihitung dari folder tempat agent berjalan. File yang sudah ada dan isinya berbeda tidak ditimpa kecuali diminta (`overwrite: true`). Pengecualiannya hasil `export_tokens` sendiri, yang ditandai di baris pertamanya dan boleh diperbarui.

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
| `design-direction` | Merancang layar: pahami tugasnya, baca design system file, rencanakan, bangun dengan `build_design`, lalu tinjau. Termasuk daftar kebiasaan yang membuat desain terlihat generik |
| `design-system` | Menyusun variable (primitives → semantic dengan mode Light/Dark, spacing, radius), text/effect style, dan komponen dengan variant dan properti, lalu mengaudit dan merapikannya |
| `accessibility` | WCAG 2.2 AA saat mendesain: kontras, ukuran teks dan target, state fokus/error, warna bukan satu-satunya penanda, catatan handoff, dan cara audit tanpa mengedit |
| `ux-writing` | Teks antarmuka: tombol, label, error, empty state, konfirmasi, format angka/tanggal Indonesia dan Inggris, dan pola yang terdengar seperti tulisan mesin |

Skill tersedia lewat tiga jalur:

- **Tool `get_skill`:** agent membacanya sendiri sebelum mulai. Instruksi server mengarahkan agent ke skill yang sesuai.
- **Resource MCP:** `skill://figma-bridge/<nama>`, bisa dilampirkan manual.
- **Prompt MCP:** perintah siap pakai yang menyertakan skill terkait.

| Prompt | Fungsi |
| --- | --- |
| `design_screen` | Rancang layar dari brief (argumen `brief`, opsional `platform`) |
| `audit_design` | Tinjau frame tanpa mengedit: aksesibilitas, copy, konsistensi token |
| `setup_design_system` | Buat atau perluas variable, style, dan komponen |
| `review_copy` | Usulkan perbaikan teks; diterapkan setelah disetujui |

Di Claude Code, prompt muncul sebagai perintah `/mcp__figma-bridge__design_screen` dan seterusnya. Di Claude Desktop, prompt ada di menu lampiran (+) bagian figma-bridge.

Teks skill ditulis untuk project ini. Sumber ide dan lisensinya tercantum di [skills/NOTICE.md](../skills/NOTICE.md).

### Pemeriksaan desain

`check_design` memeriksa sebuah frame beserta isinya. Setiap temuan menyebut id node, jalur layer, dan saran perbaikan.

| Tingkat | Aturan |
| --- | --- |
| error | teks tidak muat di kotaknya; font tidak terpasang |
| warning | konten terpotong oleh frame yang meng-clip; anak keluar dari parent auto layout; layer berada sepenuhnya di luar frame-nya; frame auto layout masih 100px bawaan; kontras teks di bawah WCAG AA; border dan ikon kontrol di bawah 3:1; target sentuh di bawah 24px; warna sama dengan token tapi tidak terhubung; salinan yang masih menampilkan warna mode variable lain (`stale-variable`) |
| info | warna di luar palet file; teks tanpa text style; nama layer bawaan ("Frame 12"); target sentuh di bawah 44px di layar ponsel |

Kontrol (tombol, input, link, dan sejenisnya) dikenali dari nama layer, nama komponen, atau link prototipenya.

`fix_design` memperbaiki empat aturan yang jawabannya bisa pasti: warna yang cocok dengan tepat satu token (`unlinked-token`), teks yang cocok dengan tepat satu text style (`unstyled-text`), kotak teks yang terlalu pendek (`text-overflow`), dan `stale-variable`. Sisanya dikembalikan di `needsDecision` beserta pilihannya.

Tool yang mengubah desain otomatis menjalankan pemeriksaan ini dan melaporkan error dan warning di field `check`, jadi agent bisa langsung memperbaikinya. Isi instance diperiksa di komponen utamanya. Aturan `stale-variable` hanya jalan di `check_design`, karena Figma baru menyimpan warna hasil variable sesaat setelah sebuah panggilan selesai.

Catatan teknis untuk `stale-variable`: di Figma, node hasil `clone()` yang langsung dipindah ke frame bermode lain tetap menyimpan warna mode asalnya, baik di `fills` maupun di layar, walau ikatan variable-nya utuh. Memasang ulang paint yang sama tidak membantu. Menyetel mode eksplisit lalu mengembalikannya membuat Figma menghitung ulang seluruh isi node; itulah yang dilakukan `h.refreshVariables`.

### Keamanan

- Setiap panggilan yang mengubah dokumen menjadi **satu langkah undo** (Ctrl+Z di Figma). Panggilan yang tidak mengubah apa pun tidak menambah langkah. Pengecualiannya properti komponen dan status Dev Mode: Figma menutup langkah undo setiap kali salah satunya diubah, jadi `create_component_set` bisa menjadi beberapa langkah. Kalau panggilannya gagal, semua langkah itu tetap dibatalkan.
- Kalau panggilan gagal atau melewati batas waktu, **semua perubahannya dibatalkan otomatis**. Langkah sebelumnya, termasuk editan manual Anda, tidak ikut terbatalkan.
- Kode yang masih menunggu saat itu (`await`, cabang lain dari `Promise.all`, timer) **ikut dihentikan**, jadi tidak bisa lagi mengubah file setelah pembatalan. Ada dua pengecualian: panggilan API Figma yang sedang berjalan tidak bisa ditarik kembali, dan listener dari `figma.on` tidak ikut dilepas.
- Perubahan dijalankan satu per satu, jadi dua panggilan tidak saling menyela.
- Kode yang memanggil `figma.commitUndo()`, `figma.triggerUndo()`, atau `figma.closePlugin()` ditolak sebelum dijalankan.
- Agent diminta memanggil `save_checkpoint` sebelum mengubah desain yang sudah ada.
- `edit_layers` menolak menghapus komponen yang masih punya instance, kecuali diminta dengan `evenIfUsed: true`.
- Link Dev Mode dari `prepare_handoff` disimpan Figma di luar riwayat file, jadi tidak ikut undo. Di sebagian paket Figma menolaknya; penolakan itu dilaporkan dan bagian lain tetap jadi.

Catatan teknis: di Figma, `triggerUndo()` membatalkan perubahan yang belum di-commit **ditambah** satu langkah ter-commit sebelumnya, bahkan saat tidak ada perubahan baru. Karena itu rollback memasang satu perubahan penanda, meng-commit, baru membatalkan (lihat `plugin/src/mutation.ts`).

JavaScript tidak bisa dihentikan dari luar, tapi kode yang menunggu hanya bisa bangun lewat callback. Karena itu setiap callback promise dan timer milik sebuah panggilan dibungkus, lalu diabaikan begitu panggilannya dibatalkan (lihat `plugin/src/run.ts`). Mekanisme ini bergantung pada target build ES2016, yang mengubah `await` menjadi callback; jangan dinaikkan ke ES2017.

## Masalah umum

- **Plugin terus "Waiting for MCP server…"**: agent belum berjalan, atau Windows tidak bisa menjangkau `localhost:3055` di WSL. Untuk kasus kedua, aktifkan `networkingMode=mirrored` di `%UserProfile%\.wslconfig` lalu `wsl --shutdown`.
- **`export_node` atau `screenshot` gagal karena jendela tersembunyi**: Figma berhenti me-render saat jendelanya diminimize atau tertutup penuh oleh jendela lain. Taruh Figma berdampingan dengan terminal. Tool lain tetap jalan di latar belakang, kecuali pindah halaman (`figma.setCurrentPageAsync`), yang menunggu sampai jendela terlihat lagi.
- **"the Figma plugin is version X but this MCP server is Y"**: ikuti langkah [Setelah update](#setelah-update).
- **Error izin `teamlibrary`**: plugin masih memakai manifest lama. Salin ulang `manifest.json` (atau import ulang manifest), lalu jalankan ulang plugin.
- **"Port 3055 is already in use"**: ada sesi agent lain yang menjalankan server ini. Tutup salah satunya.
- **Ganti port**: ubah di tiga tempat, yaitu env `FIGMA_BRIDGE_PORT`, `WS_URL` di `plugin/ui.html`, dan `devAllowedDomains` di `plugin/manifest.json`.

## Pengembangan

```bash
bun run test        # build, lalu tes end-to-end di Bun
bun run test:node   # tes yang sama di Node, memakai `node --test`
```

Setiap berkas tes punya port sendiri. `TEST_PORT_OFFSET=100` menggeser semuanya, supaya Bun dan Node bisa diuji bersamaan.

Tes menjalankan MCP client sungguhan → `dist/server.js` → WebSocket → `plugin/code.js`, dengan API Figma tiruan di `test/mock-figma.mjs`. Mock itu meniru aturan Figma yang sering bikin error: font harus dimuat, `FILL`/`HUG` hanya di tempat yang valid, dynamic page loading, dan semantik undo yang diamati di Figma asli.

| Bagian | Lokasi |
| --- | --- |
| Server MCP dan tool dasar | `src/server.ts` |
| Tool lain, per kelompok | `src/tools/` |
| Baca/tulis file, CSV, dan berkas spec/kode/data | `src/files.ts` |
| Format token (CSS, Tailwind, JSON) | `src/token-format.ts` |
| Ikon Lucide dan pencariannya | `src/icons.ts` |
| Jembatan WebSocket | `src/bridge.ts` |
| Protokol bersama dan versi | `src/protocol.ts` |
| Skema spec untuk agent | `src/spec-schema.ts` |
| Katalog library | `src/catalog.ts` |
| Plugin: loop pesan | `plugin/src/code.ts` |
| Plugin: builder | `plugin/src/builder.ts` |
| Plugin: pencarian variable/style/komponen | `plugin/src/library.ts` |
| Plugin: pemeriksaan, perbaikan, preview | `plugin/src/checks.ts`, `fix.ts`, `preview.ts` |
| Plugin: token, pemakaian, audit | `plugin/src/tokens.ts`, `usages.ts`, `audit.ts` |
| Plugin: layer, komponen, data, teks | `plugin/src/layers.ts`, `components.ts`, `data.ts`, `copy.ts` |
| Plugin: konteks kode, handoff, prototipe | `plugin/src/code-context.ts`, `handoff.ts` |
| Plugin: perubahan oleh pengguna | `plugin/src/changes.ts` |
| Plugin: undo dan rollback | `plugin/src/mutation.ts` |
| Plugin: menghentikan kode yang masih menunggu | `plugin/src/run.ts` |
| Skill bawaan (dimuat oleh `src/skills.ts`) | `skills/` |

## Batasan

- Figma harus terbuka dan plugin harus berjalan; tidak bisa headless.
- Hanya file yang sedang dibuka. Kalau plugin berjalan di beberapa file, perintah dikirim ke yang terakhir terhubung, atau ke file yang dipilih dengan `select_file`.
- `get_changes` hanya memantau halaman yang dibuka selama plugin berjalan. Editan Anda yang jatuh tepat saat agent sedang mengubah file (sampai 0,4 detik sesudahnya) bisa terlewat, karena Figma tidak membedakan keduanya.
- Satu sesi agent pada satu waktu (satu port).
- Komentar, membaca version history, dan daftar file/project tidak tersedia (itu hanya ada di REST API).
