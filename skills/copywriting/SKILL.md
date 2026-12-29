---
name: copywriting
description: Writing and improving copy that has to persuade - landing pages, headlines, product and pricing pages, ads, banners, promos, app store texts, emails, WhatsApp and push messages - with a message chosen before the words, claims that can be proven, Indonesian advertising rules, and a brand voice a whole team can follow. Also for requests such as buatkan copy, headline, caption, tagline or teks iklan. For buttons, labels and errors inside a product, use ux-writing.
---

# Writing copy

`ux-writing` helps people use a product. Copy helps them decide: is this for me, is it true, what do I do now? It fails less often on style than on having nothing to say, so most of the work comes before the words.

## 1. Get the facts

Look first at the brief, the client's site and the agreed screens. Use `find_nodes` with `withinNodeId`, `types: ["TEXT"]`, `fullText: true` and `limit: 500`. Follow `omitted` with smaller searches. Then you need:

- **Who** reads this, what they do today without the product, and the words they use for it.
- **The one action** this page or message is for.
- **What holds them back**: price, effort, trust, timing, someone else's approval.
- **What is different**, seen from their side.
- **Proof** with its source: numbers, names, guarantees, certificates, terms.
- **Where they come from**: an ad, a search, a friend, an email. The first line continues that conversation.

Ask only for what changes the message. If a fact is missing, write a line that works without it and put the question on a list. Leave a visible gap, `[NEED: delivery days]`, only where the page cannot do without it. Never fill the gap with an invented number, quote, customer, award or deadline, not even as an example that looks real.

## 2. How big is the job?

- **One line, a caption, a tagline**: get the facts, write, check the claim, hand over the text. Sections 3, 7 and 8 are for pages and campaigns.
- **A draft exists**: whoever wrote it knows the business. Keep what they argue and the words they like; mend the order, the vague spots and the length. Every change needs a reason you could tell them.
- **Nothing exists**, or only text that would suit any company: start at section 3.

## 3. Choose the message

Write one plain sentence nobody will publish: *For [who] who [situation], [product] is the [kind of thing] that [difference], because [proof].* If a competitor could sign it, the message is not found yet.

What leads depends on what the reader already knows:

| They know | Lead with |
| --- | --- |
| Only the problem | The situation, in their words |
| That solutions exist | What yours does differently |
| Your product, not convinced | Proof, and the answer to the biggest doubt |
| They want it | The offer: price, terms, action |

Then rank the rest and give every section one job: to answer the doubt that the one before it raised.

## 4. Write

**Headline.** Write at least five from different angles (result, situation, difference, proof, plain description) and choose. The plain description often wins. The line below adds what the headline left out: for whom, how, how much.

**Hold each line against the facts:**

- It shows something. "Pesanan jam 8, sampai sebelum makan siang" can be seen; "pengiriman cepat" cannot.
- Someone could prove it wrong. "Disangrai Senin, dikirim Selasa" can be checked; "kualitas terbaik" cannot.
- It belongs to this client. Put the shop next door in its place: if the line still fits, it has not said anything yet.

**From feature to reason:** what it does → what changes for the reader → proof. Stop before the abstract end of the chain ("so you can live your best life").

**The call to action** names what happens next: "Lihat jadwal kosong", "Coba 14 hari". Beside it goes the one worry that stops people there, if you can answer it: cost, duration, cancelling. One main action per view; repeat it in the same words.

**Rhythm.** Let plain sentences do the work, and keep the one good phrase for the place where it counts, usually the headline.

Order and lengths for each kind of page and message: `references/pages.md`. How the brand sounds: `references/voice.md`. Indonesian: `references/indonesian.md`.

## 5. Only what is true

- The client could show the source of every claim tomorrow.
- A condition travels with its claim. If delivery is free only in Beji, the headline says Beji, not a note at the bottom.
- Do not round up what a fact means. "Dibuat subuh" does not make it "selalu segar", and "diperiksa dua kali" is not "tanpa cacat".
- When a claim has to go, its vague cousin goes too: no figure for the customers means no "dipercaya banyak orang" either.
- No made-up scarcity, countdown, crossed-out price or guilt in the "no" button.

"Terbaik", "nomor satu", "100%", "gratis", "halal", discounts and testimonials have rules in Indonesia: read `references/claims.md` before using any of them.

## 6. Fit it to the design

- Write with the layout, not into it. Put the real copy into `build_design`, never lorem ipsum. If the text does not fit, first ask whether it says too much, then change the box.
- Break headlines by sense: keep a number with its unit and a name in one piece.
- Look at the picture: does the first thing seen carry the message? Read only the headings: do they tell the story?
- When temporary copies are allowed, try `preview_design` with `nodeId`, `longerText: 30`, `widths: [390]` and `combine: true`. This tests expansion. Verify the actual translation separately.
- For approved edits, `sync_copy` exports visible nonblank text. Use `ux-writing`, `references/localization.md` to reconcile conflicts. Use `update_nodes` for single lines.

## 7. Edit, one question per pass

1. **Clear**: understood on first reading, by someone outside the company?
2. **True**: does every claim have its source and its condition?
3. **Specific**: can a word like "easy", "fast" or "complete" become a fact?
4. **Voice**: one speaker from top to bottom?
5. **Shorter**: what is not missed when it is gone?

Read it aloud. Then take out what sounds machine-made, besides the list in `ux-writing`:

- "It's not X, it's Y", "Bukan sekadar X, tapi Y": say Y.
- A question only asked to answer it: "Hasilnya? Kerja lebih cepat."
- Rows of negatives: "No contracts. No hassle. No limits." Keep the one that matters, next to the button.
- A small heading in capitals above every section, three adjectives in a row, a wise sentence at the end of each paragraph.

Repair them with a fact from the brief, not with other fine words.

## 8. Hand over

The copy comes first and reads as a finished page. What follows is as long as the job deserves: for a small business a few lines, for a company the full list.

- The copy by place, with node ids if it is in Figma. Two or three alternatives for the headline, each with its reason.
- What you did not write as asked, why, and what stands there instead.
- Questions, the ones that block publishing first. No `[NEED: …]` stays in a design that is called finished.
- For a company or a campaign: the claims list from `references/claims.md`.
- What only a test can answer. Do not promise a conversion rate.
