# Brand voice for a team

A brand is one person speaking: the voice stays, the tone follows the moment. If neither is written down with examples, every writer and every agent makes up a person of their own.

## Find it, do not invent it

1. Gather what is already there: site, chat replies, packaging, the owner's own messages, and a few texts the client dislikes. In Figma, `find_nodes` with `types: ["TEXT"]`, `fullText: true` and `limit: 500`.
2. Underline what repeats: "kamu" or "Anda", "kami" or the brand name, short or long sentences, loan words, jokes, the way a delay is announced.
3. Turn it into three or four traits that settle an argument. "Friendly" settles none. "We name the price in the first line" does.
4. Show them to the person who owns the brand before writing more.

With nothing to collect, propose two voices as the same short text written twice, and let the client choose.

## The voice chart

One row per trait. The examples do the work, so take them from real texts.

| Trait | Means | Do | Do not |
| --- | --- | --- | --- |
| Straightforward | The answer first, the reason after | "Belum bisa kirim ke luar Jawa. Kami buka jalurnya bulan Maret." | "Mohon maaf atas ketidaknyamanannya, saat ini kami sedang berupaya…" |
| Knows the trade | Real words of the craft, explained once | "Giling sedang, untuk seduh V60" | "Racikan premium berkualitas tinggi" |
| Warm, not cute | Speaks to one person | "Sampai ketemu besok pagi" | "Yuk kepoin promo kece kita!!" |

## Tone by situation

| The reader is | Tone | Avoid |
| --- | --- | --- |
| Curious, just arrived | Clear, a little lively | Insider words |
| Comparing | Factual, exact | Praise |
| Paying | Calm, complete | Jokes, extra offers |
| Stuck, or something broke | Short, helpful, responsible | Blame, "Oops", brand talk |
| Done | Brief, warm | A new sales pitch at once |
| Reading bad news | First sentence says it, then what happens now | Hiding it in the third paragraph |

## The style sheet

One page everybody can find. Decide once:

- **Address and speaker**: kamu or Anda; kami or the brand name.
- **Capitals**: sentence case or title case for headings and buttons.
- **Numbers, money, dates, time, units**, with one example each.
- **Names**: product, plans and features, spelled exactly; which are translated.
- **Word list**: use, avoid, why. One term per thing.
- **Punctuation**: full stop after headings, exclamation marks, emoji, dashes.
- **Claims**: which ones are approved, with source and date (`references/claims.md`).
- **Inclusive wording**: no assumptions about gender, family, religion or ability; people first ("orang dengan disabilitas"); no idioms that exclude newcomers to the language.
- **Who decides** when two people disagree, and where to propose a change.

| Use | Avoid | Why |
| --- | --- | --- |
| Masuk | Login, Sign in, Log masuk | One term everywhere |
| Pesanan | Order, transaksi | What customers say |

## Keep it alive

- Put the page where the work is: a page in the Figma library, a file in the repository, and a line in the project's agent instructions that points to it.
- Test it: give two people the chart and the same task. If the results sound like two brands, the chart needs better examples, not more traits.
- Review it when the product, the audience or the owner changes.
- Interface text follows the same voice at a lower volume: see `ux-writing`.
