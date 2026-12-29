# Verifikasi lokal Figma MCP Bridge

26 Desember 2026 · Basis `b8d4bc0` · macOS arm64 · Bun 1.4.2 · Node.js 24.24.0 · TypeScript 7.0.2

## Perbaikan sesudah review kedua — kunci dinamis, target implisit dan komponen yang dipindah

"Sebelum" adalah hasil bagian berikutnya, "Sesudah" adalah perbaikannya. Protokol tetap versi 5. Pengujian di salinan sementara dengan API Figma tiruan. **Tidak ada yang diuji di Figma nyata.**

| Temuan | Sebelum | Sesudah |
| --- | --- | --- |
| [Skrip yang menulis lewat `n[c.type]` atau `n[c.id]`](../test/safety.test.mjs) lalu gagal | Perubahan tertinggal, pesannya menyebut skrip tidak mengubah apa pun | Dipulihkan. Bila sukses, menjadi langkah undo sendiri |
| [`prepare_handoff` tanpa `nodeId`](../test/order.test.mjs) sesudah build dan skrip dari `codePath` 300 KB, dikirim bersamaan | 20/20 mengenai hasil build | 0/20, memakai pilihan pengguna |
| [`edit_layers` memindahkan komponen terpakai keluar dari frame](../test/layers.test.mjs), lalu menghapus frame itu | Ditolak | Berjalan |
| Komponen terpakai dipindahkan ke frame yang lalu dihapus | Gagal sesudah menulis | Ditolak sebelum menulis |

- Node.js dan Bun masing-masing lulus **519/519** pada 12 berkas. Kedua typecheck, build server dan bundel plugin ES2016 lulus.
- Tes yang sama terhadap source sebelumnya: 22 gagal pada lima berkas yang berubah.
- Dari 17 pelemahan pada perbaikan ini, 16 tertangkap pada putaran pertama. Celah terakhir ditutup dengan tes tambahan.
- Satu asersi lama berubah: edit selain skrip kini juga mengirim daftar tumpang tindih.
- Jumlah tes di bagian berikutnya dibetulkan dari 480 dan 361 menjadi 496 dan 362 sesuai hitungan ulang. Angka 66 kegagalan, 61/62 pelemahan, 24.000 batch dan matriks 3 × 3 di bagian itu tidak diulang.

Batas yang masih ada:

- Pesan beberapa MB yang ditulis langsung dalam panggilan masih bisa menahan panggilan di belakangnya sampai build selesai dijawab. Pada skrip 3 MB, 9/20 mengenai hasil build di Node dan 0/20 di Bun. Gunakan `codePath` atau ID eksplisit.
- Skrip yang melaporkan `devStatus` sekaligus menulis lewat loop kunci dinamis dianggap memecah riwayat. Kegagalannya tidak dibatalkan otomatis, dan 6 layer tertinggal sesudah dua kali gagal.
- Selama perpindahan halaman menggantung, skrip yang memakai halaman juga menahan semua edit di belakangnya sampai batas waktunya.
- `fill_from_data` dengan nilai yang bukan true atau false untuk satu-satunya kolom boolean baru gagal sesudah menulis, dengan pesan bahwa tidak ada kolom yang cocok.

## Perbaikan sesudah review independen — urutan panggilan, skrip eksplisit dan edit pengguna

"Sebelum" adalah source yang direview, "Sesudah" adalah perbaikannya. Protokol tetap versi 5. Semua build dan tes berjalan di salinan sementara dengan dependensi yang sudah ada, server melalui stdio, WebSocket di loopback, dan API Figma tiruan. **Tidak ada yang diuji di Figma nyata.**

### Hasil

| Temuan | Sebelum | Sesudah |
| --- | --- | --- |
| 1. [Skrip yang mengosongkan halaman dan `build_design`](../test/order.test.mjs) dikirim bersamaan | Frame baru terhapus 10/10, skrip kecil dan build tertukar 20/20 | 0/10 dan 0/20 |
| 2. `show_in_figma` saat skrip dengan `clone()` berjalan | Salinan mendarat di halaman lain | Tetap di halaman asal |
| 3. [Skrip dengan ID eksplisit](../test/handoff.test.mjs) bersama `show_in_figma` atau klik pengguna | Ditolak 20/20 | Berjalan 20/20. Skrip yang membaca seleksi tetap ditolak. |
| 4. [Skrip yang melaporkan `devStatus`](../test/safety.test.mjs) sebagai data, gagal dua kali | 6 layer tertinggal | 0 layer |
| 5. Edit pengguna saat skrip baca-saja gagal, atau saat [batch `edit_layers`](../test/layers.test.mjs) atau `fill_from_data` ternyata salah | Edit hilang | Edit bertahan, tanpa commit atau undo |
| 6. [`show_in_figma` dibatalkan](../test/view.test.mjs) saat Figma masih berpindah halaman | Halaman berpindah di bawah skrip berikutnya | Skrip menunggu, lalu menolak dimulai |
| 7. [stdin berakhir](../test/order.test.mjs) | Server terus berjalan dan memegang port | Edit diselesaikan, port dilepas, proses berhenti |
| 8. [Pesan terlalu besar](../test/bridge.test.mjs) dengan ID berisi tanda kutip atau diikuti objek | Tanpa balasan | Balasan `-32600` |

### Cara kerja dan alasannya

- **Urutan.** Setiap panggilan mendapat giliran per file saat [pesannya tiba](../src/stdio.ts). Giliran dilepas saat panggilan mengirim perintah pertamanya, dijawab, atau dibatalkan. Edit menunggu semua giliran sebelumnya, pembacaan tidak.
- **Skrip menunggu.** Halaman dan seleksi diperiksa [terpisah](../plugin/src/view.ts). Halaman yang berubah menghentikan semua skrip. Seleksi yang berubah hanya menghentikan skrip yang mungkin membacanya.
- **Teks skrip.** [Pemeriksaan](../src/script-effects.ts) kini mengenali penghitung angka, `id` dan `type` layer, serta objek buatan skrip sendiri. Skrip dianggap baca-saja hanya bila semua panggilan dan penugasannya dikenal aman.
- **`edit_layers`.** Seluruh batch ditelusuri dengan induk yang akan dimiliki tiap layer sebelum operasi pertama ditulis. Pada 24.000 batch acak, plugin sebelum dan sesudah selalu sepakat mana yang berhasil dan apa hasilnya. Delapan batch masih gagal sesudah menulis, semuanya karena instance baru dari salinan.

### Batas yang tersisa

- Skrip yang bisa menulis tetapi gagal sebelum penulisan pertamanya tetap mendapat satu undo, yang bisa mengenai edit pengguna pada saat yang sama. API Figma tidak memberi tahu plugin milik siapa sebuah langkah undo.
- Analisis teks tetap bukan analisis JavaScript. Tebakan yang meleset pada spread, `JSON.stringify` atau `Object.entries` hanya berakibat penolakan bila seleksi memang berubah.
- Skrip yang tumpang tindih dengan lebih dari 256 edit ditolak, karena plugin hanya mengingat 256 edit.
- Perpindahan halaman yang dimulai skrip sendiri lalu dibatalkan masih bisa selesai belakangan.
- Panggilan yang dikirim bersama `select_file` tetap memakai file sebelumnya atau ditolak.
- Instance yang lahir dari salinan dalam batch yang sama baru dihitung saat komponennya dihapus, sesudah penulisan dimulai.
- Selama Figma belum menyelesaikan perpindahan halaman, misalnya karena jendelanya tersembunyi, skrip yang memakai halaman menunggu sampai batas waktunya.

### Pemeriksaan

- Node.js dan Bun masing-masing lulus **496/496** pada 12 berkas. Typecheck, build server dan bundel plugin ES2016 lulus. Hasilnya sama saat tiga suite Node dan tiga suite Bun berjalan sekaligus.
- 421 tes lama tetap ada. Sebelas di antaranya ditulis ulang dengan nama baru karena perilaku yang diharapkan berubah.
- Tes yang sama terhadap source sebelumnya: 66 dari 362 pada enam berkas yang berubah gagal.
- Dari 62 pelemahan pengaman, **61** tertangkap. Satu yang lolos hanya menahan memori untuk skrip yang sudah selesai dan tidak mengubah perilaku. Putaran pertama menemukan tujuh celah tes, yang sudah ditutup.
- Tes waktu "clock offsets" dan sesudahnya kadang gagal di bawah beban, juga pada source sebelumnya, karena tes tidak menunggu server mencatat koneksi yang ditutup. Kini tes menunggu.
- Matriks 3 × 3 (basis Git, build di workspace, hasil perbaikan) pada Node dan Bun: semua pasangan bisa membaca, dan edit hanya berjalan pada protokol yang sama.

## Verifikasi protokol 5 — undo skrip, target seleksi, batas stdin dan fase tulis

Perbandingan memakai source lokal protokol 4 sebelum revisi ini ("Sebelum") dan sesudahnya. Semua build dan tes berjalan di salinan sementara dengan dependensi yang sudah ada, server hasil build melalui stdio, WebSocket di loopback, dan API Figma tiruan. **Tidak ada yang diuji di Figma nyata.** Bagian sesudah ini adalah catatan historis, dan nomor baris pada tautannya merujuk keadaan saat itu.

### Hasil

| Kasus | Sebelum | Sesudah |
| --- | --- | --- |
| [30 skrip biasa](../test/safety.test.mjs), masing-masing gagal dua kali | 17 skrip meninggalkan total 36 layer | 0 layer tertinggal, layer pengguna bertahan |
| Empat skrip baca paralel, 10 putaran | 10/40 ditolak | 0/40 ditolak |
| [Skrip seleksi](../test/view.test.mjs) bersama skrip yang memindahkan seleksi, 10 cara akses | 4/20 mengenai layer yang salah | 0/20 salah. Node: 11 mengenai layer yang benar, 9 ditolak. Bun: 7 dan 13. Pembagiannya bergantung pada urutan tiba. |
| Skrip seleksi bersama `build_design` | 1/20 salah, 16/20 ditolak | 20/20 mengenai layer yang benar |
| [Pesan stdio](../test/bridge.test.mjs) 10 MiB + 1 byte | Tanpa balasan, panggilan berikutnya ikut mati | Balasan `-32600` dengan batas dan saran. Edit yang berjalan dan panggilan berikutnya selesai. Tepat 10 MiB tetap dijalankan. |
| Edit pengguna saat [`place_image`](../test/layers.test.mjs), [`replace_usages`, `define_tokens`](../test/tokens.test.mjs) atau `sync_copy` gagal atau dibatalkan sebelum menulis | Edit hilang | Edit bertahan, tanpa commit atau undo |
| Menghapus layer dua kali, atau induk lalu anaknya, dalam satu `edit_layers`; `startAt` di dalam layar | Ditolak dengan benar, tetapi tidak dijaga tes | Dijaga tes |

### Cara kerja dan alasannya

- **Seleksi.** Server tidak lagi menebak dari teks. Server mengirim ID edit yang tumpang tindih, dan [plugin](../plugin/src/view.ts) membandingkan halaman serta seleksi dengan keadaan sebelum edit pertama. Analisis teks hanya menentukan apakah perubahan seleksi itu penting bagi skrip, sehingga boleh berlebihan tanpa menolak skrip yang tidak terganggu.
- **Undo.** Undo otomatis hanya dilewati bila teks skrip menyebut API yang memecah riwayat. Nama yang dirangkai saat berjalan tidak dikenali. Pada mock, satu undo menghapus bagian sesudah pemecahan, statusnya tertinggal, dan langkah pengguna sebelumnya bertahan.
- **Protokol 5.** Pasangan dengan protokol 4 menolak edit, karena server lama tidak mengirim daftar tumpang tindih.

### Batas yang tersisa

- Analisis teks bukan analisis JavaScript. Skrip yang luput dari pemeriksaan seleksi masih bisa mengenai seleksi baru jika skrip lain memindahkannya.
- Perintah lain tanpa `nodeId` atau `parentId` memakai halaman dan seleksi saat plugin menerimanya. Perubahan antara pesan tiba di server dan di plugin, misalnya selama pembacaan `specPath`, tidak diperiksa.
- Skrip yang membaca seleksi ditolak bila pengguna mengubah seleksi selama edit lain berjalan, walaupun pengguna memang menginginkan seleksi baru. Mengulang setelah edit itu selesai cukup.
- Setelah penulisan dimulai, satu undo tetap bisa mengenai edit pengguna dalam langkah yang sama. Tidak ada atomisitas.
- Pesan terlalu besar yang ID-nya tidak terbaca hanya tercatat di stderr.

### Pemeriksaan

- Node.js dan Bun masing-masing lulus **421/421** pada 11 berkas dengan nama tes identik. Typecheck, build server dan bundel plugin ES2016 lulus.
- Tes yang sama terhadap source sebelumnya: 70 gagal, dan berkas `bridge` berhenti pada batas waktu karena pesan terlalu besar tidak dijawab.
- Dari 36 pelemahan pengaman pada putaran pertama, 5 lolos dan 1 tidak terkompilasi. Satu yang lolos adalah kode mati dan dihapus. Empat lainnya mendapat tes baru. Setelah itu **37/37** variasi tertangkap, dan kontrol tanpa perubahan lulus. Angka ini hanya berlaku untuk variasi yang dicoba.
- Matriks 3 × 3 (basis Git, protokol 4, protokol 5) pada Node dan Bun: semua pasangan bisa membaca, dan edit hanya berjalan pada versi yang sama.

## Iterasi protokol 4 sebelumnya — undo skrip, seleksi paralel dan pemeriksaan ID

Reproduksi menggunakan source lokal sebelum dan setelah revisi ini. Semua tes berjalan di salinan sementara dengan dependensi yang tersedia, SDK MCP melalui stdio, WebSocket loopback terisolasi dan API Figma tiruan. Bagian sesudahnya adalah catatan historis.

### Hasil reproduksi

| Kasus | Sebelum | Sesudah |
| --- | --- | --- |
| [Skrip spread](../test/safety.test.mjs#L96) gagal dua kali | Tersisa 3 lalu 6 layer. Pada salinan basis tersisa 0 lalu 0. | Tersisa 0 lalu 0. Layer pengguna sebelumnya bertahan. |
| Penulisan map, salinan fills dan loop padding | Masing-masing menyisakan 6 layer. Padding menjadi 8. | Masing-masing menyisakan 0 layer. Padding kembali ke 0. |
| Klasifikasi 14 pola umum tanpa pemisahan langkah undo | 10 salah positif | 1 salah positif. Indeks bertingkat `grid[y][x]` dengan penerima dan kunci tak diketahui masih dianggap berisiko. |
| [Panggilan paralel](../test/handoff.test.mjs#L445) | Dua loop baca ditolak 5/10, empat skrip baca 14/20, build bersama loop 5/10 | Penolakan berturut-turut 0/10, 0/20 dan 0/10 |
| Skrip paralel yang mengubah seleksi, kode langsung atau `dataPath` | 0/60 salah sasaran | 0/60 salah sasaran. Setidaknya satu panggilan ditolak di setiap pasangan. |
| [Edit manual saat pencarian ID gagal](../test/layers.test.mjs#L506) | Edit hilang pada `build_design`, `link_prototype`, `fill_from_data`, `fix_design` dan ID kedua pada `edit_layers` | Edit bertahan tanpa undo. Pengujian juga mencakup pembatalan saat pencarian dan kegagalan sesudah pemindahan. |

Satu probe paralel lain menyiapkan ID sebelum menghapus semua layer pada awal setiap pengulangan. Kelima `update_nodes` ditolak karena ID hilang. Pada kontrol yang memakai ID baru setiap kali, semua 15 panggilan baca, update dan loop berhasil.

### Trade-off dan keterbatasan

- [Pemeriksaan efek skrip](../src/script-effects.ts#L81) melewati helper yang diletakkan esbuild sebelum fungsi skrip. Pemeriksaan mengenali beberapa koleksi lokal dan kunci biasa. Tes mencakup penugasan destructuring, pemanggilan melalui Reflect, kode dalam template dan akses dinamis. Ketika status atau properti komponen dapat memisahkan riwayat, melewati undo dapat menyisakan layer yang pada mock bisa hilang dengan satu undo. Tidak ada bukti langkah itu hanya berisi perubahan bridge di Figma nyata. Risiko edit pengguna tercampur tetap ada pada satu percobaan undo biasa.
- Dari 35 contoh efek undo dan 21 contoh seleksi, tersisa tiga salah positif termasuk kata `selection` di template dan nama variabel lokal. Tidak ada salah negatif dalam daftar terbatas tersebut. Analisis teks bukan pemeriksaan semantik JavaScript lengkap. Alias, refleksi, penamaan, sintaks baru dan perubahan keluaran esbuild bisa mengubah hasil.
- Tunggu `select_file` berhasil. Pada pengulangan terakhir, 10/10 pembacaan informasi dokumen yang dikirim bersamaan masih membaca file lama. Sebanyak 6/10 build dan 8/10 skrip paralel ditolak. Setelah menunggu, 10/10 build mengenai file yang dimaksud. Jumlah penolakan bergantung pada urutan eksekusi.
- [Tes stdio](../test/bridge.test.mjs#L294) menjalankan server dari hasil build, menghubungkan file kedua di tengah pesan dan memeriksa panggilan berikutnya. Tes terpisah mencakup pemotongan UTF-8, beberapa baris dalam satu potongan, penerusan error dan pelepasan listener. Pada salinan basis dan revisi ini, ping 11 MiB dan ping berikutnya tidak mendapat balasan selama jendela pengamatan, walaupun proses tetap hidup. Batas buffer SDK yang terpasang 10 MiB. Gunakan `codePath`, `dataPath` atau `specPath`.
- Pemeriksaan ID tidak membuat operasi atomik. Status layer bisa berubah sesudah pemeriksaan. Impor pustaka, setter native yang sudah berjalan, dan perubahan pengguna yang tercampur dalam satu langkah tetap perlu ditinjau. Lihat [batas keamanan](reference.id.md#keamanan).

### Pemeriksaan akhir

- Node.js dan Bun masing-masing lulus **339/339** pada 10 berkas, dengan 339 nama tes identik. Kedua typecheck `--noEmit`, build server dan bundel ES2016 plugin lulus. Suite mencakup pembatalan, izin mulai, identitas koneksi dan halaman, target kosong, penggantian terbatas serta override pustaka.
- Sebelum perbaikan, 25 dari 46 tes terarah awal gagal. Dalam eksperimen terpisah, **22/22** pelemahan pengaman terpilih memicu kegagalan asersi Node, termasuk 14 variasi yang luput dari pengujian sebelumnya. Beberapa variasi disesuaikan dengan pemindahan kode. Ini bukan ukuran cakupan semua perubahan yang mungkin.
- Matriks 6 × 6 terdiri dari basis, protokol 1, 2, 3, serta dua revisi protokol 4. Semua 36 pasangan berhasil membaca status dan informasi dokumen. Semua 26 pasangan beda protokol menolak kedua mutasi uji dengan petunjuk pembaruan. Empat pasangan protokol 4 menerima mutasi dan mempertahankan alias global saat penggantian terbatas. Server basis dengan dua plugin lawas tetap mengubah alias tersebut. Gunakan server, kode plugin dan UI yang diperbarui bersama.
- Build asli dan layanan pengguna tidak dipakai sebagai sasaran pengujian. Hasil mock ini tidak membuktikan perilaku undo, setter native atau penggabungan event di Figma nyata.

## Iterasi protokol 4 sebelumnya — konversi, seleksi dan kegagalan sebelum penulisan

Semua hasil di bagian ini berasal dari salinan sementara, dependensi lokal, MCP melalui stdio, WebSocket loopback dan API Figma tiruan. Perbandingan awal memakai source lokal protokol 4 sebelum iterasi ini, termasuk perubahan yang belum masuk Git. Bagian sesudahnya mencatat iterasi terdahulu.

### Bukti dan batas

| Kasus | Hasil pengujian |
| --- | --- |
| [Komponen](../test/layers.test.mjs) | Sebelumnya default swap keliru, bentrok tipe, dan kegagalan font dapat mengonversi frame. Tes sekarang menghitung nol konversi, membandingkan ID serta tipe frame dan mencoba ulang dengan input benar. Termasuk opsi swap, sumbu varian dan layer sumber ganda. Pencarian melalui kunci pustaka bisa mengimpor komponen. |
| Penolakan setelah konversi | Ketika mock menolak penggabungan, dua frame berubah menjadi komponen. Error sekarang memuat kedua pasangan ID asal dan hasil. Tes juga memeriksa kegagalan pada konversi kedua, pembuatan properti dan pemeriksaan hasil. Tidak ada undo otomatis. Jika API gagal sebelum mengembalikan ID, periksa dokumen langsung. |
| [Status Dev Mode](../test/safety.test.mjs) | Dua skrip gagal yang membaca `devStatus` semula meninggalkan enam layer tambahan, sekarang nol. Tes membedakan pembacaan, string dan komentar dari penulisan, kunci dinamis, `Object.assign`, `Reflect.set` dan pemanggilan metode. Analisis teks terkompilasi bisa salah pada alias, refleksi, template, ekspresi reguler dan indeks dinamis. |
| [Seleksi](../test/bridge.test.mjs) | Probe dua `execute_code` paralel menguji input langsung dan `dataPath` berukuran 0 sampai 1.000 KB. Pada pengulangan awal 33/60 mengenai layer yang salah. Pengulangan terakhir mencatat 0/60 salah sasaran dan 59 penolakan. Urutan kompilasi memengaruhi jumlah penolakan. Build tertahan di file A tidak menghalangi penulisan ke seleksi file B. |
| [Pesan terpotong](../src/stdio.ts) | Satu tes Node masih gagal sesudah pengaman kompilasi ditambahkan. Pada 2/30 percobaan terpisah balasan `show_in_figma` masuk di tengah pesan 1 MB. Server kini menyimpan koneksi dan konflik sejak potongan pertama. Tes menyisipkan balasan dan perubahan koneksi di tengah pesan, lalu memeriksa pesan berikutnya pada potongan yang sama. Server tidak tahu niat klien sebelum menerima pesan. Klik pengguna sebelum perintah tiba di plugin juga dapat luput. Gunakan ID eksplisit. |
| ID tidak ditemukan | Pada probe awal, edit pengguna hilang saat `update_nodes` atau `edit_layers` gagal mencari ID. Kini edit bertahan. Tes juga membatalkan saat pencarian berlangsung lalu menyelesaikan pencarian. Sebelum penulisan, jumlah commit dan undo tetap. Kegagalan setelah operasi pertama dalam `edit_layers` masih dapat memicu satu upaya undo. |
| [Preview dan handoff](../test/handoff.test.mjs) | Penghapusan yang tidak berefek dilaporkan dengan ID salinan. Salinan yang berpindah induk atau mendapat layer baru dibiarkan untuk diperiksa. Perubahan isi pada layer yang sudah ada bisa luput. Bila langkah riwayat terpisah, Undo manual dapat memunculkan salinan kembali. Tes handoff memeriksa catatan ganda dan batas langkah setelah status ditolak. |

**Tidak ada jaminan atomisitas.** Satu upaya undo masih dapat mengenai edit pengguna dalam langkah yang sama. Pembatalan tidak dapat menarik kembali operasi native yang sedang berjalan. Periksa dokumen, ID perintah, `recentCancellations` dan `writeLock` sebelum mencoba kembali. Lihat [keamanan](reference.id.md#keamanan).

### Verifikasi akhir

- TypeScript `--noEmit` untuk server dan plugin, build server serta bundel plugin ES2016 lulus. Node dan Bun masing-masing lulus **292/292** pada 10 berkas. Daftar nama tes yang dijalankan identik. Cakupan mencakup izin mulai dan pembatalan, restart dan urutan koneksi, halaman aktif, target kosong saat `replaceSiblings`, penggantian terbatas serta override pustaka.
- Pada uji pembanding awal, 30 dari 39 tes terarah gagal pada revisi sebelumnya. Angka ini mencakup beberapa asersi untuk satu masalah dan perubahan ekspektasi pelaporan.
- Pada 18 salinan dengan satu pengaman dilemahkan per salinan, **18/18** tes Node terpilih gagal melalui asersi. Termasuk penutupan langkah gagal, penghapusan preview tanpa efek, sumber varian yang sama, catatan ganda, isolasi antarfile dan potongan pertama pesan. Hasil ini hanya berlaku untuk variasi yang diuji.
- Matriks 6 × 6 mencakup basis Git, protokol 1, 2, 3 dan dua revisi protokol 4. Semua pasangan membaca status dan informasi dokumen. Sebanyak 26 pasangan beda protokol menolak `execute_code` dan `replace_usages` dengan anjuran memperbarui server serta plugin. Keempat pasangan protokol 4 mengizinkan mutasi dan mempertahankan alias global pada penggantian terbatas. Dua pasangan dengan server basis dan plugin protokol 1 masih mengubah alias global. Kesamaan protokol tidak menyamakan pengaman implementasi. Perbarui server, plugin dan UI bersama.
- Build workspace tetap memakai protokol 1. Semua pemeriksaan di atas memakai salinan, tanpa pemasangan paket atau pengujian di Figma nyata.

## Iterasi protokol 4 sebelumnya — undo dan seleksi

Verifikasi lokal ini memakai salinan sementara, dependensi yang sudah ada, MCP melalui stdio, WebSocket di loopback serta API Figma tiruan. Tidak ada pengujian pada dokumen Figma nyata. Bagian setelah verifikasi ini adalah catatan historis. Status dan kebijakan undo yang berlaku dijelaskan di [referensi](reference.id.md#keamanan).

### Bukti perilaku

| Pemeriksaan | Hasil pada mock |
| --- | --- |
| [Preview](../test/handoff.test.mjs#L489) | Probe `u1` menahan ekspor lalu membuat layer dan mengganti nama layer lain. Sebelumnya kedua edit hilang sesudah preview sukses, baik dengan langkah terbuka maupun tertutup. Kini keduanya bertahan. Tes juga membatalkan saat salinan aktif, memeriksa ID layer tersisa dan menghitung pemanggilan undo. Saat penghapusan gagal, peringatan menyebut kemungkinan sisa salinan. |
| [Handoff](../test/handoff.test.mjs#L448) | Sebelumnya pembatalan saat menulis link menghilangkan layer pengguna. Kini layer serta penggantian nama bertahan di dua kondisi riwayat. Status Dev Mode dan link yang sudah diterapkan juga tetap ada. Hasilnya `unconfirmed`. |
| [Komponen](../test/layers.test.mjs#L250) | Target properti yang hilang terdeteksi sebelum konversi. Bila pemuatan font gagal sesudah properti pertama dibuat, perubahan pengguna tetap ada dan konversi bisa tertinggal. Tidak ada panggilan undo. |
| [Seleksi](../test/handoff.test.mjs#L398) | Probe `u2` semula mengubah opasitas hasil build. Pengaman plugin saja belum cukup karena build dapat selesai selama kompilasi. Server kini menolak konflik sejak persiapan skrip. Tes memeriksa opasitas setiap calon target, kelanjutan skrip independen dan penolakan setelah klik pengguna. |
| [Riwayat](../test/safety.test.mjs#L500) dan [setter](../test/tokens.test.mjs#L664) | Tes mencakup kegagalan menutup langkah, penanda tidak terbaca atau tetap ada, undo yang melempar error, serta pembatalan skrip Dev Mode dengan setter tertunda. Kunci menahan edit dan pembacaan layer tetap berjalan. |
| [ID pembatalan](../test/bridge.test.mjs#L220) | Probe `u3` mencocokkan ID pada pembatalan lokal, timeout dan putus koneksi. Tes 12 pembatalan mengganti koneksi aktif setelah pengiriman lalu memeriksa batas 10 entri, koneksi asal, waktu dan ID. Baca serta dry run yang dibatalkan tidak menggeser riwayat edit. |

### Hasil pengujian dan kompatibilitas

Build server dan plugin ES2016 serta kedua pemeriksaan TypeScript `--noEmit` lulus. Suite Node dan Bun masing-masing lulus **248/248** pada 10 berkas dengan nama tes yang sama. Dari 24 pemeriksaan terarah, **23 gagal** pada build sebelum perubahan. Pemeriksaan ID dan batas riwayat sudah lulus. Kegagalan mencakup perbedaan status dan kebijakan, sehingga jumlahnya tidak setara dengan jumlah bug.

Pada 17 salinan yang masing-masing sengaja melemahkan satu pengaman, **17/17** tes Node terpilih gagal melalui asersi. Variasi mencakup undo pada preview, handoff dan komponen, pembersihan salinan, status dan setter, asal serta batas riwayat, akses baca dan seleksi selama kompilasi atau antrean. Eksperimen terbatas pada perubahan yang dipilih untuk iterasi ini.

Matriks 6 × 6 menggunakan basis Git, protokol 1, 2, 3 serta protokol 4 sebelum dan sesudah perbaikan. Semua 36 pasangan membaca status dan informasi dokumen. Delapan pasangan antara revisi terbaru dan versi sebelum protokol 4 menolak mutasi serta memberi peringatan. Kedua revisi protokol 4 saling menerima mutasi dan mempertahankan alias global pada penggantian terbatas. Pasangan lama tetap membawa perilaku lama. Perbarui kedua sisi untuk memperoleh pengaman selama kompilasi dan pengelolaan undo terbaru. Versi aplikasi tetap `0.5.0`.

### Batas yang masih terukur

- Tidak ada penelusuran undo berulang. Preview dapat menambah satu langkah riwayat pada mock tanpa interaksi. Riwayat bisa terpisah bila pengguna bekerja bersamaan. Jangan mengedit salinan sementara.
- **Risiko kehilangan edit bersamaan masih ada pada undo biasa.** Dalam probe `u1`, pembatalan skrip biasa menghilangkan layer pengguna yang masih tergabung dengan langkah skrip. Jika langkah itu sudah ditutup, kedua layer bertahan. Satu penanda tidak membuktikan kepemilikan perubahan. Hasil dilaporkan `unconfirmed`. Hindari edit paralel dan periksa dokumen sebelum mengulang.
- Pemeriksaan kode untuk `selection`, `devStatus` dan perubahan properti komponen bisa melewatkan akses dinamis atau menolak kode yang hanya menyebut nama tersebut. Event yang digabung dapat menyamarkan perubahan pengguna. Build melewati pemilihan otomatis saat ada skrip menunggu, termasuk skrip independen.
- API native bisa selesai terlambat. Kunci hanya mencakup setter yang dilacak. Restart plugin menghapus kunci lokal tanpa bukti operasi lama sudah berhenti. Semantik undo, event, Dev Mode dan operasi native di Figma nyata tetap belum terverifikasi.

## Pemeriksaan sebelumnya pada protokol 4

Build server dan plugin ES2016 serta kedua pemeriksaan TypeScript `--noEmit` lulus di salinan sementara. Node menjalankan **232/232** tes dalam 18,19 detik dan Bun **232/232** dalam 66,28 detik. Nama 232 tes unik pada 10 berkas cocok. Uji memakai dependensi lokal, port loopback terpisah dan API Figma tiruan. Versi aplikasi tetap `0.5.0`. Salinan build lama di workspace masih memakai protokol 1 dan tidak dibangun ulang.

### Bukti dari perbandingan sebelum dan sesudah

- [Antrean dan seleksi](../test/safety.test.mjs) — Salinan probe `s1` menolak skrip setelah penghapusan layer terpilih serta sesudah undo seleksi skrip yang gagal. Setelah perbaikan keduanya berjalan. Build antrean juga memilih hasilnya tanpa perlu skrip lain yang menunggu. Klik pengguna yang teramati, perpindahan halaman dan navigasi eksplisit yang mengubah target tetap menolak skrip antrean.
- [Batas pengamatan](../plugin/src/view.ts) — Selama ada antrean yang memantau tampilan, perubahan seleksi sinkron pada halaman yang sama dalam callback mutasi atau undo dianggap berasal dari bridge. Probe `s5` memperlihatkan bahwa klik lalu kembali ke keadaan awal terdeteksi bila event perantara diterima. Jika event digabung dan nilai antara tidak terlihat, skrip tetap berjalan. Dalam simulasi 1.000 `await`, ada 2.006 pembacaan seleksi saat skrip menunggu dan nol tanpa penunggu. Dampak waktunya di Figma belum diukur.
- [Undo dan setter](../plugin/src/mutation.ts) — Probe `s3` meninggalkan perubahan awal setelah riwayat terpotong. Setter langsung dari skrip juga bisa mengubah layer sesudah undo. Kedua hasil kini `unconfirmed`. Untuk riwayat tanpa penanda awal, hanya langkah terakhir yang diverifikasi. Bridge tidak mencoba membatalkan langkah pengguna sebelumnya. `rolled back` memerlukan verifikasi hingga penanda awal. Tes mencakup salinan preview, tautan Dev Mode, helper tanpa `await`, style rentang teks dan efek.
- [Kunci penulisan](../test/tokens.test.mjs) — Setter terlacak yang masih tertunda sesudah satu detik menahan kunci hingga selesai atau gagal. `settled` tidak membuktikan nilai akhirnya. Koneksi ulang mempertahankan kunci. Dalam mock, sesi baru kehilangan kunci dan setter sesi lama masih bisa mengubah layer. Periksa dokumen sebelum mengulang. Panggilan native langsung dari skrip tidak melalui kunci ini.
- [Korelasi pembatalan](../src/bridge.ts) — Tes mencocokkan ID perintah di jalur pesan, pesan kesalahan dan riwayat. Server menyimpan hingga 10 gangguan edit dan plugin hingga 10 pembatalan, dengan jendela pencocokan 32 perintah selesai. Waktu memakai jam masing-masing. [Panduan pemulihan](reference.id.md) menjelaskan kasus klien yang membuang balasan.
- [Izin mulai](../test/safety.test.mjs) — Izin yang bukan bilangan bulat aman positif menghabiskan kesempatan mulai tanpa menyentuh undo. Probe `s2` juga menyuntikkan pembatalan sebelum perintah disusul izin baru langsung ke plugin. Urutan buatan itu masih dapat menjalankan edit. Server menghapus permintaan saat membatalkan dan hanya memberi izin sekali untuk permintaan aktif pada koneksi asal. Pengujian ini mengasumsikan relay tepercaya.

Pada build protokol 4 sebelum perbaikan, **20 dari 32** tes terarah gagal. Hasil ini mencakup penambahan kolom status dan validasi, sehingga jumlahnya tidak menunjukkan jumlah bug terpisah.

Pada salinan dengan satu perubahan pengaman yang disengaja per build, **27 dari 28** percobaan membuat asersi tes terkait gagal. Pengecualian `m39` menghilangkan pemeriksaan main remote untuk properti. Fixture instance lokal bersarang masih dilindungi oleh pemeriksaan induk. Saat kedua pemeriksaan dihilangkan bersama, tes gagal karena satu properti ikut berubah. Tes ini membuktikan perlindungan gabungan pada fixture tersebut. Eksperimen ini menggunakan pilihan berbeda dari verifikasi awal di bawah.

### Kompatibilitas

Matriks 6 × 6 mencakup basis Git, protokol 1–3, protokol 4 sebelum perbaikan dan protokol 4 sesudah perbaikan. Semua **36 pasangan** dapat membaca status dan informasi dokumen. Delapan pasangan antara hasil terbaru dan versi sebelum 4 memberi peringatan dan menolak mutasi dua arah. Pasangan protokol 4 sebelum dan sesudah perbaikan dapat mengedit dua arah serta mempertahankan alias global pada penggantian terbatas. Kolom diagnostik tambahan memerlukan sisi yang sudah diperbarui. Kombinasi lama yang keduanya belum diperbarui tetap memiliki keterbatasan pada tabel historis berikut.

## Verifikasi awal protokol 4

Semua tes menggunakan salinan sementara, dependensi lokal yang sudah ada, port loopback terpisah dan API Figma tiruan. Versi aplikasi tetap `0.5.0`. Build server dan plugin ES2016 serta kedua pemeriksaan TypeScript `--noEmit` lulus. Node menjalankan **207/207** tes dalam 18,09 detik dan Bun **207/207** dalam 63,61 detik. Nama 207 tes pada 10 berkas cocok di kedua runtime.

### Reproduksi dan perubahan

| Jalur | Bukti lokal |
| --- | --- |
| [Antrean](../test/safety.test.mjs) dan [target](../test/handoff.test.mjs) | Salinan probe `q1-parallel` menolak kedua skrip antrean pada revisi 3. Revisi 4 menerima keduanya. Tes terpisah mengubah seleksi pengguna saat menunggu dan memastikan skrip ditolak, termasuk saat skrip sebelumnya kemudian memilih hasilnya. Tes juga memeriksa induk gambar, isi terjemahan dan halaman salinan yang dirender. |
| [Izin mulai](../src/bridge.ts) dan [relay](../plugin/src/ui/main.ts) | Pada `q3-late-delivery`, perintah berdurasi satu detik ditahan sampai timeout server tiga detik. Revisi 3 meninggalkan dua layer dari tiga skenario. Revisi 4 tidak membuat layer. Tes lain menahan izin mulai, mengirim pembatalan tepat di belakangnya, serta memeriksa anggaran dan identitas socket. Probe `p13-ui` dengan relay HTML dan WebSocket lokal memperlihatkan edit berjalan dibatalkan, antrean dilewati dan edit baru berhasil setelah tersambung kembali. |
| [Pembatalan](../plugin/src/mutation.ts) | `get_status.recentCancellations` menyimpan hingga sepuluh pembatalan teramati beserta ID, perintah dan hasilnya. `lastCancellation` menunjuk pembatalan terbaru. Pembatalan terlambat dapat dicocokkan dengan 32 perintah terakhir yang selesai. Bila penanda undo tetap ada, status menjadi `unconfirmed`. |
| [Setter](../test/tokens.test.mjs) | Delapan tes menunda setter untuk `update_nodes`, `fix_design`, dan `link_prototype` hingga sesudah pembatalan. Nilai awal dipulihkan dan tetap benar setelah undo edit berikutnya. Tes setter yang lebih lama dari satu detik menguji status kunci, penolakan edit baru, dan pelepasan kunci setelah sukses maupun gagal. |
| [Ekspor](../test/handoff.test.mjs) | Tes menahan balasan pembacaan hingga klien membatalkan ekspor token atau teks. Tes kedua membatalkan sesudah pembacaan dan memeriksa bahwa file yang ada tetap utuh. |
| [Override](../plugin/src/usages.ts) | Mock 25 anak membaca metadata override dan main sekali per instance untuk setiap pemeriksaan. Data diambil ulang saat menerapkan perubahan. Tes terpisah memeriksa binding properti yang berbeda dari nilai bawaan dan ikon lokal dengan bukti swap. |

Saat 31 pemeriksaan terarah dijalankan pada build revisi 3, **29 gagal**. Dua yang sudah lulus menguji target implisit saat pindah halaman dan perubahan seleksi pengguna di antara callback skrip. Perbandingan itu mencakup tes fitur protokol baru. Jumlah kegagalan tidak menunjukkan jumlah bug independen.

**Eksperimen mutasi kode.** Setiap salinan mendapat satu perubahan disengaja, dibangun ulang lalu diuji dengan satu tes Node yang relevan. Pada putaran awal, pemeriksaan ikon masih lolos ketika pembanding ID dimatikan karena nilai default juga menyebabkan penolakan. Fixture tambahan memakai ID salah yang berbeda dari default. Pada putaran final **37 dari 37** perubahan terdeteksi lewat kegagalan asersi. Cakupannya meliputi delapan variasi target dan seleksi, enam izin mulai dan relay, lima kunci dan batas jeda, lima status dan penanda undo, dua penulisan ekspor, tiga pemeriksaan library serta delapan setter. Pemilihan ini independen dari daftar 20 eksperimen Claude dan tidak mengukur semua kemungkinan mutasi.

### Kompatibilitas

Matriks memakai basis Git `b8d4bc0`, salinan build asli revisi 1, salinan source revisi 2 dari fixture review, source revisi 3 sebelum perubahan dan hasil build sementara revisi 4. Semua **25 pasangan** berhasil membaca `get_status` dan `get_document_info`. Tabel menunjukkan hasil mutasi `execute_code` serta efek `replace_usages` pada alias global saat targetnya frame kosong.

| Server / plugin | Basis | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- | --- |
| Basis | Alias berubah | Alias berubah | Ditolak | Ditolak | Ditolak |
| 1 | Alias tetap | Alias tetap | Ditolak | Ditolak | Ditolak |
| 2 | Ditolak | Ditolak | Alias tetap | Ditolak | Ditolak |
| 3 | Ditolak | Ditolak | Ditolak | Alias tetap | Ditolak |
| 4 | Ditolak | Ditolak | Ditolak | Ditolak | Alias tetap |

Kedelapan pasangan campuran yang melibatkan revisi 4 memperingatkan pengguna dan menolak kedua mutasi. Server lama kehilangan akses edit ke plugin baru. Relay HTML lama dengan kode plugin baru juga dibatasi ke pembacaan. Perbarui server, `plugin/code.js` dan `plugin/ui.html` bersama. Di workspace, `dist/` dan `plugin/code.js` tetap pada revisi 1 sesuai batas tugas.

### Batas jaminan

- Izin mulai memerlukan satu perjalanan pesan tambahan. Server menghitung pengiriman dan antrean sejak awal. Plugin juga mengurangi waktu menunggu balasan, sehingga batas bisa sedikit lebih ketat. Pembatalan yang datang setelah izin mulai, kehilangan pesan, perubahan jam lokal atau kode sinkron yang memblokir thread tetap bisa memengaruhi hasil.
- Bridge membedakan perubahan seleksi dari perbandingan ID pada batas callback sinkron dan event yang teramati. Figma tidak memberikan bukti asal setiap perubahan. Perubahan yang terjadi lalu kembali di antara pengamatan bisa terlewat. Skrip yang sudah berjalan tetap dapat membaca seleksi langsung.
- Status pembatalan hanya tersedia dalam sesi plugin. Hilangnya balasan tidak menjamin edit dibatalkan. Hasil `rolled back` hanya menyatakan langkah yang dapat diperiksa lewat penanda undo. Periksa dokumen sebelum mencoba lagi, khususnya jika edit sudah tersimpan sebelum screenshot selesai.
- Setter native yang belum selesai setelah jeda satu detik bisa mengubah dokumen sesudah undo. Selama `writeLock` aktif, tunggu dan cek ulang `get_status`. Jika promise tidak pernah selesai, kunci tidak dilepas paksa. Pemanggilan API langsung dari skrip, listener, tautan Dev Mode, riwayat versi dan penulisan file yang sudah dimulai tidak mendapat jaminan rollback.
- Penggantian properti library dibatasi pada binding teks atau boolean dengan bukti override langsung dan definisi yang dapat diperiksa. Swap ikon memerlukan referensi `INSTANCE_SWAP` yang cocok dengan komponen lokal dan berbeda dari default. Bukti ambigu atau tidak tersedia tetap dilewati. Sinkronisasi properti induk dan anak, pewarisan, perilaku event, undo dan API native di Figma nyata belum diuji.

## Catatan historis protokol 3

Pengujian memakai salinan sementara, dependensi yang sudah tersedia, server MCP lokal, dan API Figma tiruan. Build server dan plugin, kedua pemeriksaan TypeScript `--noEmit`, serta `git diff --check` lulus. Node dan Bun masing-masing menjalankan **178 tes yang sama dalam 10 berkas**, seluruhnya lulus. Durasi suite sekitar 17,93 detik di Node dan 55,65 detik di Bun.

**Bukti regresi.** Dari 18 tes tambahan yang dijalankan terhadap build protokol 2 sebelum perubahan kali ini, 15 gagal. Tes batas waktu sinkron, pembatalan sebelum pengiriman beserta pesan cancel server, dan pesan kegagalan checkpoint sudah lulus pada build tersebut. Pada eksperimen terpisah, 18 varian kode dengan satu pengaman dinonaktifkan per salinan semuanya gagal pada asersi yang dituju. Eksperimen ini hanya mencakup pengaman yang dipilih.

| Tes | Pengaman yang diuji dengan perubahan sengaja pada salinan sementara |
| --- | --- |
| [Bridge](../test/bridge.test.mjs) | ID setelah restart, pembatalan sebelum pengiriman, pesan cancel dengan ID yang tepat saat server timeout |
| [Safety](../test/safety.test.mjs) | Jam plugin, durasi habis sebelum mulai, kode sinkron melampaui batas, pesan khusus `save_checkpoint` |
| [Token](../test/tokens.test.mjs) | Bukti override, root instance, main hilang, instance bersarang, `textRangeFills`, `strokeTopWeight`, `fontName`, audit anak instance, penantian setter style dan penolakan mutasi saat setter masih berjalan |
| [Handoff](../test/handoff.test.mjs) | Pelaporan edit yang sudah tersimpan ketika screenshot dibatalkan |

### Matriks build

Semua build memakai versi aplikasi `0.5.0`. Basis berasal dari `b8d4bc0`, revisi 1 dari salinan artefak workspace, revisi 2 dari source sebelum pemeriksaan ini, dan revisi 3 dari source akhir. Semua 16 pasangan lolos pembacaan `get_status` dan `get_document_info`. Setiap sel menunjukkan hasil `execute_code` yang membuat layer dan `replace_usages` pada frame kosong.

| Server / plugin | Basis | Revisi 1 | Revisi 2 | Revisi 3 |
| --- | --- | --- | --- | --- |
| Basis | Edit jalan, alias berubah | Edit jalan, alias berubah | Ditolak | Ditolak |
| Revisi 1 | Edit jalan, alias tetap | Edit jalan, alias tetap | Ditolak | Ditolak |
| Revisi 2 | Ditolak | Ditolak | Edit jalan, alias tetap | Ditolak |
| Revisi 3 | Ditolak | Ditolak | Ditolak | Edit jalan, alias tetap |

Keenam pasangan campuran dengan revisi 3 memberi peringatan dan menolak mutasi. Perbarui server dan plugin bersama. Bandingkan `protocolVersion` dengan `bridge.protocolVersion` di `get_status`. Artefak asli `dist/` dan `plugin/code.js` tetap pada revisi 1. Hasil ini berlaku untuk build sementara.

### Temuan dan batasan

- Offset tetap +61 dan −61 detik tetap mengizinkan edit cepat serta membatalkan pekerjaan lambat. Plugin menghitung durasi sejak menerima perintah, termasuk waktu antre. Server menghitung waktu transport dan mengirim pembatalan sendiri. Keterlambatan pengiriman, hilangnya pesan dan perubahan mendadak jam lokal tetap dapat memengaruhi hasil. Kode sinkron diperiksa setelah kembali ke plugin.
- ID koneksi tetap numerik dengan titik awal acak per server. Kemungkinan tabrakan lintas proses sangat kecil, tetapi tetap ada. Ambil ID baru setelah restart. Pengujian membalik urutan dua dokumen dan menolak kedua ID lama.
- Target halaman dan seleksi diambil saat plugin menerima perintah. Skrip bebas yang mengantre ditolak bila tampilan target berubah sebelum mulai. Skrip yang sudah berjalan tetap dapat membaca keadaan langsung. ID kosong ditolak untuk operasi yang memakai seleksi. Penggantian sibling mengabaikan referensi yang seluruhnya ikut terhapus dan tetap melindungi instance di luar kelompok itu.
- Pada mock, setter style yang selesai 150 ms setelah pembatalan ikut rollback. Plugin menunggu hingga satu detik untuk setter style di `replace_usages`. Jika lebih lama, setter masih bisa mengubah dokumen. Mutasi berikutnya ditolak sampai setter selesai. Perlindungan ini tidak meliputi panggilan API arbitrer dari skrip. Hasil undo nyata belum dikonfirmasi.
- Pembatalan saat rendering screenshot dapat terjadi setelah edit tersimpan. `lastCancellation` di `get_status` mencatat pembatalan terakhir yang teramati di sesi plugin. Periksa dokumen sebelum mengulang. Saat ekspor dibatalkan, jumlah file tetap satu dalam probe enam aset. File yang telanjur ditulis tidak dihapus.
- Metadata override disimulasikan sesuai tipe lokal. Probe awal menaruh `fontWeight` pada persegi panjang. Tes pengganti memakai rentang teks dan memeriksa binding setelah penggantian. Pemetaan `fontName` dan ejaan `stokeTopWeight` pada metadata tetap perlu dikonfirmasi di Figma. Audit menelusuri anak instance dan menahan daftar variable yang diduga tidak terpakai bila binding gagal dibaca.
- Mock menggandakan data instance tanpa pewarisan langsung. Untuk satu layer utama dan 20 salinan, preview kini memisahkan 1 kandidat langsung dan 20 kemungkinan warisan. Eksekusi mock tetap menghitung 21. Angka sebenarnya di Figma belum terverifikasi.

Bagian berikut menyimpan hasil historis. Kebijakan saat ini mengikuti protokol 4 di atas.

## Hasil awal sebelum protokol 2

Klien MCP menjalankan server lokal dan plugin hasil build dengan API Figma tiruan. Tes antarmuka plugin memakai WebSocket tiruan. Tes ekspor memakai direktori sementara. Tidak ada dokumen Figma nyata yang dibuka atau diedit.

| Pemeriksaan | Hasil |
| --- | --- |
| Build server dan plugin | Lulus |
| TypeScript `--noEmit` untuk kedua konfigurasi | Lulus |
| Suite Bun, 10 berkas | 153 lulus, 0 gagal |
| Suite Node.js, 10 berkas | 153 lulus, 0 gagal |
| `git diff --check` | Lulus |

Kedua runtime menjalankan kumpulan kasus yang sama. Ada 15 tes tambahan dan beberapa tes lama yang diperluas. Lima tes baru dijalankan sebelum perbaikan dan semuanya mereproduksi masalah yang ditinjau. Kasus itu mencakup antrean kedaluwarsa, timer setelah sukses, cakupan token, pratinjau override instance, dan penghapusan komponen lintas halaman.

## Bukti perbaikan P0

| Risiko | Perilaku yang diuji | Tes |
| --- | --- | --- |
| Salah dokumen | Dua dokumen bernama sama tidak saling menggantikan setelah pemilihan eksplisit. Sesi yang sama bisa tersambung kembali setelah berganti nama. Ekspor bertahap berhenti jika target berubah. | [Bridge](../test/bridge.test.mjs), [handoff](../test/handoff.test.mjs) |
| Operasi terlambat | Perintah kedaluwarsa tidak pernah mulai. Pembatalan berdasarkan ID membatalkan perubahan yang sedang berjalan. Antrean berikutnya tetap dapat dipakai. Timer yang tertinggal setelah sukses tidak mengubah langkah undo berikutnya. | [Safety](../test/safety.test.mjs), [bridge](../test/bridge.test.mjs) |
| Penggantian di luar cakupan | Frame kosong dan penggantian pada halaman aktif tidak mengubah alias atau style global secara bawaan. Opsi eksplisit tetap tersedia. Pratinjau mendeteksi override tanpa mengubah instance. | [Token](../test/tokens.test.mjs) |
| Komponen terhapus | Penggantian beberapa baris ditolak sebelum perubahan pertama jika salah satunya berisi komponen yang dipakai di halaman lain. Penggantian berhasil setelah instance dihapus dari mock. | [Layer](../test/layers.test.mjs) |

Tes tambahan meliputi sisa hasil `get_changes`, perubahan yang datang saat pembacaan, validasi tautan handoff, benturan nama variable CSS dan Tailwind, penanda file ekspor, nama katalog yang dinormalisasi, serta metadata operasi MCP.

## Kompatibilitas dan batasan pada pengujian awal

- Perbarui server dan muat ulang plugin bersama agar semua perlindungan aktif. Setelah plugin dijalankan ulang, pilih kembali dokumen melalui `get_status` dan `select_file`. Koneksi ulang dari sesi plugin yang masih hidup mempertahankan pilihan. Tanpa pemilihan eksplisit, perilaku bawaan tetap memakai koneksi valid terbaru.
- Dukungan mutasi dari server tanpa tenggat hanya berlaku pada pengujian awal. Sejak protokol 2, pasangan yang tidak mendukung pembatalan aman hanya diizinkan membaca. Protokol 3 mewajibkan dukungan durasi relatif untuk mutasi.
- Gunakan `inTokens: true` jika perubahan yang dibatasi node atau halaman juga harus mengubah token global. Penggantian seluruh dokumen mempertahankan nilai bawaan lama. Hasil `dryRun` merupakan perkiraan karena perubahan komponen utama dapat diwarisi instance.
- API Figma yang sudah berjalan dan listener `figma.on` tidak dapat dibatalkan oleh mekanisme ini. Jika server kehilangan koneksi atau berhenti menunggu tanpa konfirmasi, periksa hasil sebelum mengulang. Tautan Dev Mode dan penyimpanan versi berada di luar undo dokumen.
- Penanda ekspor tetap mengizinkan pembaruan file hasil generator yang diedit manual. Simpan perubahan manual terpisah. Katalog membedakan nama berbeda yang menghasilkan nama berkas sama. Dua library dengan nama persis sama masih perlu diberi nama berbeda.
- Perilaku undo, pewarisan instance, waktu respons, dan koneksi ulang di aplikasi Figma desktop belum diverifikasi secara langsung. Tidak ada dependensi baru, instalasi, commit, push, atau deploy.

## Mengulang verifikasi

Dari akar salinan sementara proyek dengan dependensi lokal yang sudah tersedia, gunakan port loopback yang bebas dan jalankan kedua suite bergantian. Masing-masing skrip membangun ulang server dan plugin dalam salinan tersebut.

```sh
FIGMA_BRIDGE_HOST=127.0.0.1 TEST_PORT_OFFSET=24500 bun run test
FIGMA_BRIDGE_HOST=127.0.0.1 TEST_PORT_OFFSET=25000 bun run test:node
node_modules/.bin/tsc -p tsconfig.json --noEmit
node_modules/.bin/tsc -p plugin/tsconfig.json --noEmit
git diff --check
```

## Verifikasi lanjutan dengan protokol 2

Pengujian ini memakai tiga build lokal dari server dan plugin dengan versi aplikasi yang sama, `0.5.0`. Basis adalah `b8d4bc0`, revisi 1 adalah diff sebelum perbaikan lanjutan, dan revisi 2 adalah hasil perbaikan. Setiap sel menguji pembacaan, pembuatan layer melalui `execute_code`, dan penggantian variable dalam frame kosong yang memiliki alias di luar cakupan.

| Server / plugin | Basis | Revisi 1 | Revisi 2 |
| --- | --- | --- | --- |
| Basis | Mutasi berjalan, alias global berubah | Mutasi berjalan, alias global berubah | Mutasi ditolak |
| Revisi 1 | Mutasi berjalan, alias tetap | Mutasi berjalan, alias tetap | Mutasi ditolak |
| Revisi 2 | Mutasi ditolak | Mutasi ditolak | Mutasi berjalan, alias tetap |

`get_status` dan `get_document_info` berhasil pada sembilan pasangan. Keempat pasangan campuran dengan revisi 2 memberi peringatan di `get_status` dan menolak kedua mutasi tanpa mengubah alias. **Perubahan kompatibilitas** ini sengaja menutup akses mutasi server lama ke plugin baru, termasuk `execute_code`. Perbarui dan jalankan ulang keduanya bersama.

- Delapan kasus gagal pada diff awal. Setelah perbaikan, suite lengkap menjalankan 160 kasus yang sama di 10 berkas. Bun dan Node masing-masing lulus 160/160. Build, kedua pemeriksaan TypeScript, dan `git diff --check` juga lulus.
- [Safety](../test/safety.test.mjs) menguji pembatalan MCP saat mutasi berjalan dan timeout klien pada antrean. [Bridge](../test/bridge.test.mjs) menguji ID lama yang cocok dengan sebagian atau seluruh nama dokumen. Keduanya menguji kompatibilitas protokol dari arah berbeda.
- [Token](../test/tokens.test.mjs) menguji perpindahan halaman saat mengantre dan di tengah penggantian, serta override fill lokal dengan stroke warisan. [Layer](../test/layers.test.mjs) menguji target hilang, kosong, atau spasi melalui MCP dan langsung di plugin.
- Seluruh pengujian memakai mock dan salinan sementara. Pembatalan bergantung pada notifikasi klien yang tiba sebelum perubahan tersimpan. API Figma yang telanjur berjalan dan hasil undo di aplikasi desktop tetap perlu diperiksa secara terpisah. Mock override hanya memodelkan perubahan langsung pada fill dan stroke.
