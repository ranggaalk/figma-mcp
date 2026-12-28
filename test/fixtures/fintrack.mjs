// Two versions of one dashboard, rebuilt from a video in which a designer polishes a
// generic-looking screen: `before` as it was generated, `after` as it was left. Distances,
// text sizes and radii were measured from the video frames (720 px high, so they are not the
// numbers of the original file); the greys are guesses, since the video is compressed.
//
// `after` still has two small faults of the original: the rows under "Accounts" start their
// text 4 px further right than the others, and two groups are called "Accounts".

const INK = "#0A0A0A", MID = "#737373", MUTED = "#A3A3A3", SOFT = "#525252", ICON = "#404040", BORDER = "#EAEAEA";

const text = (characters, size, weight, color, extra = {}) => ({ type: "text", text: characters, size, weight, color, ...extra });
const icon = (name, width, color) => ({ type: "svg", icon: name, width, color });
const row = (name, children, extra = {}) => ({ type: "frame", name, layout: "horizontal", crossAlign: "center", width: "fill", children, ...extra });
const stack = (name, gap, children, extra = {}) => ({ type: "frame", name, width: "fill", gap, children, ...extra });
const badge = (name, label, extra) => ({ type: "frame", name, layout: "horizontal", children: [label], ...extra });
const dot = (size) => ({ type: "ellipse", name: "Dot", width: size, height: size, fill: "#DC2626" });
const screen = (name, children) => ({ type: "frame", name, layout: "horizontal", width: 920, height: 900, fill: "#FFFFFF", radius: 16, clip: true, children });

// ---------------------------------------------------------------- before

function sidebarBefore() {
  const count = (n) => badge("Count", text(n, 12, 500, ICON), { padding: [3, 8], radius: 11, fill: "#E5E5E9" });
  const item = (iconName, label, { active, extra = [] } = {}) =>
    row(`Nav / ${label}`, [icon(iconName, 16, active ? INK : MID), text(label, 16, active ? 500 : 400, active ? INK : MID, { width: "fill" }), ...extra], {
      height: 40, padding: [0, 10, 0, 12], gap: 12, radius: 8, ...(active ? { fill: "#F5F7F9" } : {}),
    });
  const sub = (label, extra = []) => row(`Sub / ${label}`, [text(label, 15, 400, MUTED, { width: "fill" }), ...extra], { height: 35, padding: [0, 10, 0, 31] });
  const label = (characters) => row("Section label", [text(characters, 12, 500, MUTED, { letterSpacing: "8%" })], { padding: [0, 0, 0, 11] });
  const mark = { type: "frame", name: "Mark", width: 30, height: 30, radius: 7, fill: INK, align: "center", crossAlign: "center", children: [icon("dollar-sign", 14, "#FFFFFF")] };
  return stack("Sidebar", 14, [
    row("Logo", [mark, text("FinTrack", 17, 700, INK)], { gap: 10, padding: [0, 0, 12, 11] }),
    stack("Main nav", 0, [item("layout-grid", "Overview", { active: true }), item("activity", "Analytics")]),
    stack("Transactions group", 6, [
      label("TRANSACTIONS"),
      stack("Items", 0, [item("dollar-sign", "All Transactions", { extra: [count("48")] }), sub("Income"), sub("Expenses"), sub("Pending", [count("5")]), item("calendar", "Recurring Bills")]),
    ]),
    stack("Accounts group", 6, [label("ACCOUNTS"), stack("Items", 0, [item("credit-card", "Cards & Bank", { extra: [dot(7)] }), item("house", "Savings"), item("chart-column", "Investments")])]),
    stack("Goals group", 6, [label("GOALS"), stack("Items", 0, [item("bookmark", "Savings Goals"), item("clock", "Budget Limits")])]),
  ], { width: 274, height: "fill", padding: [20, 8, 20, 9], fill: "#F5F5F5" });
}

function mainBefore() {
  const surface = { radius: 10, fill: "#FFFFFF", stroke: BORDER, shadow: { y: 1, blur: 3, color: "#0000000F" } };
  const stat = (value, label, color = INK) => stack(`Stat / ${label}`, 4, [text(value, 17, 700, color), text(label, 13, 400, MUTED)], { width: "hug" });
  const bill = (id, name, amount, status, color, tint, due) =>
    stack(`Card / ${id}`, 11, [
      row("Top", [text(id, 13, 400, MUTED), badge("Badge", text(status, 12, 500, color), { padding: [4, 9], radius: 12, fill: tint })], { align: "space-between" }),
      text(name, 16, 600, INK),
      text(amount, 19, 700, "#2B2B2B"),
      row("Due", [icon("calendar", 13, MUTED), text(due, 14, 400, MUTED)], { gap: 5 }),
    ], { width: 247, padding: 16, ...surface });
  const column = (iconName, color, name, count, card) =>
    stack(`Column / ${name}`, 21, [
      row("Column header", [icon(iconName, 16, color), text(name, 15, 600, INK), badge("Count", text(count, 12, 500, ICON), { padding: [3, 7], radius: 10, fill: "#F0F0F2" })], { gap: 8 }),
      card,
    ], { width: 247 });
  return stack("Main", 26, [
    row("Breadcrumb", [text("Finance", 17, 400, MID), icon("chevron-right", 12, "#D4D4D4"), text("Overview", 17, 500, INK)], { gap: 8 }),
    stack("Heading", 6, [text("Financial Overview", 26, 700, INK), text("April 2026 — income, expenses, savings and goals", 16, 400, MID)]),
    stack("Balance card", 9, [
      row("Card header", [icon("dollar-sign", 15, MID), text("Balance overview", 14, 500, SOFT, { width: "fill" }), icon("ellipsis", 14, "#D4D4D4")], { gap: 8, padding: [0, 0, 8, 0] }),
      text("$24,580", 28, 700, INK),
      text("Total balance", 13, 400, MUTED),
      row("Trend", [icon("chevron-up", 11, "#16A34A"), text("+8.2%", 14, 500, "#16A34A"), text("vs last month", 14, 400, MUTED)], { gap: 6, padding: [0, 0, 8, 0] }),
      row("Stats", [stat("$6,450", "Income"), stat("$3,920", "Expenses"), stat("$2,530", "Saved", "#16A34A")], { gap: 25 }),
    ], { width: 335, height: 199, padding: 21, ...surface }),
    row("Tabs", [text("Summary", 16, 400, MID), text("Budget Board", 16, 600, INK), text("Transactions", 16, 400, MID)], { gap: 28 }),
    row("Board", [
      column("credit-card", MID, "Bills & Fixed", "6", bill("TXN-041", "Electric Bill", "−$128.00", "Overdue", "#DC2626", "#FEE2E2", "Due Apr 2, '26")),
      column("shopping-bag", "#EA580C", "Daily Spending", "8", bill("TXN-048", "Whole Foods", "−$94.30", "Cleared", "#16A34A", "#DCFCE7", "Due Apr 3, '26")),
    ], { gap: 16, crossAlign: "start" }),
  ], { height: "fill", padding: [24, 30, 0, 30] });
}

// ----------------------------------------------------------------- after

function sidebarAfter() {
  const count = (n) => text(n, 14, 400, SOFT);
  const tile = (iconName, color) => ({ type: "frame", name: "App icon", width: 23, height: 23, radius: 6, fill: color, align: "center", crossAlign: "center", children: [icon(iconName, 13, "#FFFFFF")] });
  const item = (iconName, label, { active, color, extra = [] } = {}) =>
    row(`Nav / ${label}`, [color ? tile(iconName, color) : icon(iconName, 18, ICON), text(label, 16, 500, INK, { width: "fill" }), ...extra], {
      height: 34, padding: [0, 6, 0, 9], gap: color ? 8 : 9, radius: 6, ...(active ? { fill: "#E6E6E4" } : {}),
    });
  const sub = (iconName, label, n) => row(`Sub / ${label}`, [icon(iconName, 18, ICON), text(label, 16, 500, INK, { width: "fill" }), count(n)], { height: 34, padding: [0, 6, 0, 33], gap: 9 });
  const label = (characters) => row("Section label", [text(characters, 14, 500, SOFT), icon("chevron-down", 12, SOFT)], { gap: 6, padding: [0, 0, 0, 9] });
  const collapse = { type: "frame", name: "Collapse button", width: 26, height: 26, radius: 6, fill: "#FFFFFF", stroke: "#8A8A8A", align: "center", crossAlign: "center", children: [icon("chevrons-left", 14, ICON)] };
  return stack("Sidebar", 22, [
    row("Logo", [icon("loader", 20, INK), text("fintrack", 19, 400, INK, { font: "Roboto", width: "fill" }), collapse], { gap: 5 }),
    stack("Main nav", 4, [item("house", "Dashboard", { active: true }), item("gauge", "Analytics")]),
    stack("Transactions group", 12, [
      label("Transactions"),
      stack("Items", 4, [item("coins", "All Transactions"), sub("inbox", "Income", "12"), sub("archive", "Expenses", "8"), sub("clock", "Pending", "5"), item("calendar", "Recurring Bills")]),
    ]),
    stack("Accounts group", 12, [
      label("Accounts"),
      stack("Items", 4, [
        item("inbox", "Cards & Bank", { color: "#262626", extra: [dot(8)] }),
        item("bookmark", "Savings", { color: "#1D4ED8" }),
        item("chart-line", "Investments", { color: "#EA580C" }),
        item("flag", "Goals", { color: "#15803D" }),
      ]),
    ]),
    stack("Goals group", 12, [label("Accounts"), stack("Items", 4, [item("bookmark", "Savings Goals")])]),
  ], { width: 282, height: "fill", padding: [18, 21], fill: "#F8F7F7" });
}

function mainAfter() {
  const bill = (iconName, kind, name, amount, due, paid) =>
    stack(`Card / ${kind}`, 10, [
      row("Top", [row("Kind", [icon(iconName, 14, SOFT), text(kind, 13, 400, SOFT)], { gap: 5, width: "hug" }), badge("Badge", text("Paid", 13, 500, "#15803D"), { padding: [3, 7], radius: 4, fill: "#DCFCE7" })], { align: "space-between" }),
      stack("Amount", 2, [text(name, 16, 400, SOFT), text(amount, 20, 600, INK)]),
      { type: "line", name: "Divider", fill: BORDER },
      row("Dates", [text(due, 12, 400, SOFT), text(paid, 12, 400, SOFT)], { align: "space-between" }),
    ], { padding: 14, radius: 12, fill: "#FFFFFF", stroke: BORDER, shadow: { y: 1, blur: 3, color: "#0000000A" } });
  const column = (iconName, name, count, card) =>
    stack(`Column / ${name}`, 9, [
      row("Column header", [icon(iconName, 18, SOFT), text(name, 15, 600, INK), badge("Count", text(count, 12, 500, ICON), { padding: [2, 6], radius: 5, fill: "#FFFFFF", stroke: "#D4D4D4" })], { gap: 8, padding: [0, 6] }),
      card,
    ], { width: 251, padding: [10, 6, 6, 6], radius: 16, fill: "#FAFAFB" });
  const tab = (iconName, label, weight, color, extra = {}) => row(`Tab / ${label}`, [icon(iconName, 17, color), text(label, 15, weight, weight > 400 ? INK : color)], { gap: 7, width: "hug", ...extra });
  const trend = { type: "frame", name: "Trend", layout: "horizontal", crossAlign: "center", gap: 3, padding: [4, 6], radius: 5, fill: "#F1F5F5", children: [icon("arrow-up", 11, "#15803D"), text("8.2%", 13, 500, INK)] };
  return stack("Main", 24, [
    row("Breadcrumb", [icon("inbox", 18, MID), text("Finance", 15, 400, SOFT), icon("chevron-right", 12, MID), icon("pie-chart", 18, MID), text("Overview", 15, 500, INK)], { gap: 8 }),
    stack("Heading", 2, [text("Financial overview", 19, 600, INK, { letterSpacing: "-2%" }), text("April 2026 income, expenses, savings and goals", 15, 400, SOFT)]),
    stack("Balance card", 14, [
      row("Card header", [icon("wallet", 16, "#DC2626"), text("Balance overview", 15, 400, SOFT, { width: "fill" }), trend], { gap: 8 }),
      stack("Total", 4, [text("$24,580", 41, 500, INK, { letterSpacing: "-3%" }), text("Total Balance", 15, 400, SOFT)]),
      { type: "rect", name: "Dot chart", width: "fill", height: 34, fill: "#F5F5F5" },
    ], { width: 335, padding: [18, 21], radius: 16, fill: "#FFFFFF", stroke: BORDER }),
    row("Tabs", [text("My Finances", 18, 600, INK), tab("file-text", "Summary", 400, SOFT), tab("flame", "Budget Board", 500, ICON, { padding: [9, 10], radius: 6, fill: "#EFEFF1" })], { gap: 20 }),
    row("Board", [
      column("inbox", "Bills & Fixed", "3", bill("house", "HOUSING", "Rent of October", "$1,250.00", "Due Oct 1, 2026", "Paid Oct 1")),
      column("shopping-cart", "Daily Spending", "4", bill("shopping-basket", "GROCERIES", "Whole Foods", "$94.30", "Oct 23, 2026", "Paid Oct 23")),
    ], { gap: 7, crossAlign: "start" }),
  ], { height: "fill", padding: [20, 25, 0, 25] });
}

export const before = screen("FinTrack before", [sidebarBefore(), mainBefore()]);
export const after = screen("FinTrack after", [sidebarAfter(), mainAfter()]);
