---
name: usability-review
description: Reviewing a screen or a whole flow for usability the way UX teams do it - a walk through real tasks, Nielsen's ten heuristics, severity from 0 to 4, a check for deceptive patterns, and a report the team can act on. Read when asked to review, audit or criticise how something works, to find out why people get stuck, or before a design goes to development. For WCAG use accessibility, for how a screen looks use ui-design.
---

# Usability review

A review by experts finds many problems cheaply, before users meet them. It does not replace watching users: it says what will probably go wrong, not what did. Do not change anything while reviewing.

## 1. Agree on what is reviewed

- **Who** uses it, how often, on what device, in what state of mind (in a queue, one hand free, worried about money).
- **Tasks**: the two to five things most people come for, as goals with an end: "Order two coffees for pick-up at 8, pay with QRIS, and know where to go."
- **Which screens** belong to it, and which are missing. `get_document_info` lists the screens on the page; `get_code_context` with `expandInstances: true` shows where the buttons lead.
- **What is known already**: support questions, numbers, earlier tests. Evidence outranks opinion.

If nobody can say, assume, and write the assumption at the top of the report.

## 2. Walk through each task

Screen by screen, in the role of someone doing it for the first time. At each step:

1. Do they know what to do now?
2. Do they see where?
3. Do they recognise that this is the right thing, by its words?
4. After doing it, do they see that it worked, and what comes next?

Record each “no” with evidence. Consider loading, nothing there, wrong input, no connection, going back, leaving in the middle and returning. Then repeat as a frequent user. Which step costs time on every visit?

### Trace a disputed step

1. Read `get_code_context` with the screen `nodeId`, `expandInstances: true` and `maxNodes: 500`. Look for the source in `tree`. Follow a truncation `note` by reading smaller subtrees. Check the visible label, intended hit area and any `interactions`.
2. For a navigation link, read the destination by id and inspect `export_node` on both screens. Check what survived the transition. Search for sibling states with `find_nodes` scoped by `withinNodeId`. Do not create missing states or temporary previews during a review.
3. Distinguish **observed** (the review screen omits a fee shown on the receipt), **inferred** (someone may under-estimate the total) and **unknown** (when the service actually charges). A missing prototype link alone does not prove a broken product.
4. Write a retest in task language. For example, “Filter to pending orders, open one and return. The filter, row and scroll position should remain.” Mark persistence as untested until observed in a working build.

## 3. Compare with the ten heuristics

Jakob Nielsen's list (Nielsen Norman Group). What to look for in a design file:

| Heuristic | Look for |
| --- | --- |
| 1 Visibility of system status | Progress, saved or not, selected, how old the data is |
| 2 Match with the real world | Words customers use, an order that follows the task, not the database |
| 3 User control and freedom | Back, cancel, undo, a way out of every dialog; input survives |
| 4 Consistency and standards | The same thing has the same name, place and look; the platform's habits |
| 5 Error prevention | Limits shown before the mistake, sensible defaults, a check before what cannot be undone |
| 6 Recognition rather than recall | Nothing to remember from the last screen; the choice stays visible while its effect is shown |
| 7 Flexibility and efficiency | Repeat the last order, search, shortcuts, several at once |
| 8 Aesthetic and minimalist design | What could go without being missed? What is fighting with the main thing? |
| 9 Recover from errors | What happened, why, what now, next to the place where it happened |
| 10 Help and documentation | Help where the question comes up; a person to reach |

## 4. Check for deception

Would a customer feel tricked if they understood it? Look for costs that appear late, a hidden way to cancel, extras already ticked, false urgency, shame in the refusal, an ad that looks like content, and consent where "yes" is a button and "no" is grey text. These are severity 3 or 4, whatever they earn. See `copywriting`, `references/claims.md`.

## 5. Rate

| | Severity | Meaning |
| --- | --- | --- |
| 4 | Catastrophe | People cannot finish, lose money or data, or are deceived. Fix before release |
| 3 | Major | Many get stuck or make a mistake. High priority |
| 2 | Minor | Costs time, people find a way. Low priority |
| 1 | Cosmetic | Fix when there is time |
| 0 | Not a problem | Leave it out |

Weigh how many people meet it, how hard it hits them, and whether it comes back every time. Rate after collecting, not while finding. Nielsen calls the ratings of a single reviewer too unreliable, and the average of three good enough for most purposes. If the user wants that: review separately, merge the lists, then each rates the whole list alone, and you take the mean. Agents of the same model tend to agree, so they do not replace people. Say in the report who reviewed.

## 6. Report

Start with a verdict in one or two sentences: can people do the tasks, and what is most in the way? Then:

| # | Severity | Where | What happens to the user | Why | Change |
| --- | --- | --- | --- | --- | --- |
| 1 | 4 | `12:40` Checkout / Total | Delivery cost appears only after paying | Heuristic 1; late cost | Show it in the cart, beside the total |

- Describe what the person experiences, not which rule is broken. The rule is the reason.
- One problem per row. The same fault on six screens is one row with six places.
- At most about fifteen rows. The rest goes into a short list at the end.
- A concrete change, as small as will do. If there are two good ways, say what decides between them.
- **What works** and should survive the repair: two or three points.
- **What a review cannot answer**, as questions for a test with five or so users: "Do people understand 'Pre-order'?"

Mark what you could not see: motion, real loading times, behaviour in code, screens that do not exist.

Then ask which ones to fix. Before editing: `save_checkpoint`. Afterwards walk through the same tasks again, because a repair often moves the problem one screen further.
