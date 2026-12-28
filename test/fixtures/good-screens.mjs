// Well-made screens of different kinds, built the ways people build them: auto layout and grid,
// tokens and text styles, component instances. The craft rules have nothing to say about them.

const INK = "#171717", MUTED = "#525252", LINE = "#E5E5E5", EDGE = "#737373";

const text = (characters, size = 15, weight = 400, extra = {}) => ({ type: "text", text: characters, size, weight, color: INK, ...extra });
const styled = (characters, textStyle, color = "text/primary", extra = {}) => ({ type: "text", text: characters, textStyle, color: { variable: color }, ...extra });
const icon = (name, width = 18, color = "#404040") => ({ type: "svg", icon: name, width, color });
const row = (name, children, extra = {}) => ({ type: "frame", name, layout: "horizontal", crossAlign: "center", width: "fill", children, ...extra });
const stack = (name, gap, children, extra = {}) => ({ type: "frame", name, width: "fill", gap, children, ...extra });
const space = (name) => ({ variable: `space/${name}` });
const divider = { type: "line", name: "Divider", fill: LINE, width: "fill", height: 1 };
const button = (label, primary, extra = {}) =>
  row(`Button / ${label}`, [text(label, 15, 600, { color: primary ? "#FFFFFF" : INK, lineHeight: 20 })], {
    width: "hug", height: 44, padding: [12, 20], align: "center", radius: 8, fill: primary ? INK : "#FFFFFF", ...(primary ? {} : { stroke: EDGE }), ...extra,
  });

/** For define_tokens. */
export const tokens = {
  collections: [
    { name: "Color", variables: { "text/primary": INK, "text/muted": MUTED, "bg/page": "#FAFAFA", "bg/surface": "#FFFFFF", "bg/selected": "#EDEDED", "bg/off": EDGE, "border/default": LINE } },
    { name: "Space", variables: { "space/sm": 8, "space/md": 16, "space/lg": 24, "space/xl": 40, "radius/md": 12 } },
  ],
  textStyles: {
    "Title/L": { size: 28, weight: 700, lineHeight: 36 },
    "Title/M": { size: 18, weight: 600, lineHeight: 24 },
    "Label/M": { size: 15, weight: 500, lineHeight: 20 },
    "Body/M": { size: 15, lineHeight: 22 },
    "Caption/Upper": { size: 11, weight: 600, lineHeight: 16, letterSpacing: "6%" },
  },
};

/** Build these first; the screens place them by name. */
export const components = [
  { type: "component", name: "Avatar", width: 32, height: 32, layout: "horizontal", align: "center", crossAlign: "center", radius: 16, fill: LINE, children: [text("IH", 13, 600)] },
  { type: "component", name: "Status", layout: "horizontal", padding: [4, 10], radius: 12, fill: "#DCFCE7", children: [text("Paid", 13, 500, { color: "#166534" })] },
  { type: "component", name: "Glyph", width: 20, height: 20, layout: "none", children: [icon("circle", 20)] },
];

/** A settings page on tokens and text styles; the labels in capitals are one of those styles. */
const settings = () => {
  const glyph = { type: "instance", component: "Glyph" };
  const nav = (label, active) => row(`Nav / ${label}`, [glyph, styled(label, "Label/M")], { padding: [10, 12], gap: 10, radius: 8, ...(active ? { fill: { variable: "bg/selected" } } : {}) });
  const group = (name, items) => stack(`${name} group`, 8, [styled(name.toUpperCase(), "Caption/Upper", "text/muted"), stack("Items", 2, items)]);
  const toggle = (on) => ({ type: "frame", name: "Toggle", layout: "horizontal", align: on ? "end" : "start", crossAlign: "center", width: 44, height: 24, padding: 2, radius: 12, fill: { variable: on ? "text/primary" : "bg/off" }, children: [{ type: "ellipse", name: "Knob", width: 20, height: 20, fill: { variable: "bg/surface" } }] });
  const line = { ...divider, fill: { variable: "border/default" } };
  const setting = (title, note, on) => row(`Setting / ${title}`, [stack("Text", 2, [styled(title, "Label/M"), styled(note, "Body/M", "text/muted")]), toggle(on)], { gap: space("lg") });
  const card = (title, children) => stack(`Card / ${title}`, space("md"), [styled(title, "Title/M"), ...children], { padding: space("lg"), radius: { variable: "radius/md" }, fill: { variable: "bg/surface" }, stroke: { variable: "border/default" } });
  return { type: "frame", name: "Settings", layout: "horizontal", width: 1280, height: 860, fill: { variable: "bg/page" }, children: [
    stack("Sidebar", space("lg"), [
      group("Personal", [nav("Profile"), nav("Notifications", true)]),
      group("Workspace", [nav("Members"), nav("Billing")]),
      group("Developer", [nav("API keys"), nav("Webhooks")]),
    ], { width: 264, height: "fill", padding: [24, 16], fill: { variable: "bg/surface" }, stroke: { variable: "border/default" } }),
    stack("Main", 32, [
      stack("Page header", 4, [styled("Notifications", "Title/L"), styled("Choose what reaches you, and where.", "Body/M", "text/muted")]),
      card("Email", [setting("Weekly digest", "One mail each Monday", true), line, setting("Mentions", "When someone names you", true)]),
      card("Phone", [setting("Direct messages", "Straight away", true), line, setting("Product news", "At most once a month", false)]),
    ], { height: "fill", padding: [space("xl"), 48] }),
  ] };
};

/** A table with instances in its cells and capitals in its head. */
const invoices = () => {
  const cell = (content, width) => row("Cell", content, { width, height: "fill", padding: [0, 16], gap: 10 });
  const head = row("Table head", [["INVOICE", 140], ["CUSTOMER", "fill"], ["STATUS", 140], ["AMOUNT", 140]].map(([label, width]) => cell([text(label, 12, 600, { color: MUTED, letterSpacing: "5%" })], width)), { height: 40, fill: "#F5F5F5" });
  const line = ([id, customer, amount]) => row(`Row / ${id}`, [cell([text(id)], 140), cell([{ type: "instance", component: "Avatar" }, text(customer, 15, 500)], "fill"), cell([{ type: "instance", component: "Status" }], 140), cell([text(amount)], 140)], { height: 56 });
  const chip = (label) => ({ type: "frame", name: `Chip / ${label}`, layout: "horizontal", padding: [8, 14], radius: 18, stroke: EDGE, children: [text(label, 14, 500)] });
  return { type: "frame", name: "Invoices", width: 1200, height: 760, padding: 40, gap: 24, fill: "#FFFFFF", children: [
    row("Toolbar", [text("Invoices", 26, 700), row("Actions", [button("Export"), button("New invoice", true)], { width: "hug", gap: 12 })], { align: "space-between" }),
    row("Filters", ["All", "Paid", "Overdue"].map(chip), { gap: 8 }),
    stack("Table", 0, [head, ...[["INV-201", "Halden Studio", "$1,240.00"], ["INV-202", "Orbit Foods", "$312.50"], ["INV-203", "Halden Studio", "$2,026.00"]].flatMap((entry) => [divider, line(entry)])], { radius: 12, stroke: LINE, clip: true }),
    row("Pages", [text("1–3 of 48, issued since 1 March 2026", 14, 400, { color: MUTED }), row("Buttons", [button("Previous"), button("Next")], { width: "hug", gap: 8 })], { align: "space-between" }),
  ] };
};

/** A phone screen with a fixed height, a bar at the bottom and pictures. */
const checkout = () => {
  const product = (name, detail, price) => row(`Item / ${name}`, [{ type: "rect", name: "Photo", width: 64, height: 64, radius: 8, fill: "#D4D4D4" }, stack("Text", 4, [text(name, 16, 500), text(detail, 14, 400, { color: MUTED })]), text(price, 16, 500)], { gap: 12 });
  const fact = (iconName, label) => row(`Fact / ${label}`, [icon(iconName, 20), text(label)], { gap: 12 });
  const sum = (label, value, total) => row(`Sum / ${label}`, [text(label, total ? 17 : 15, total ? 700 : 400), text(value, total ? 17 : 15, total ? 700 : 400)], { align: "space-between" });
  const tab = (iconName, label) => stack(`Tab item / ${label}`, 4, [icon(iconName, 24), text(label, 11, 500)], { crossAlign: "center", padding: [8, 0] });
  return { type: "frame", name: "Checkout", width: 390, height: 844, fill: "#FFFFFF", children: [
    row("Top bar", [icon("arrow-left", 24), text("Checkout", 17, 600, { width: "fill", align: "center" }), icon("ellipsis", 24)], { height: 56, padding: [0, 16] }),
    stack("Content", 28, [
      stack("Order", 16, [text("Your order", 20, 700), product("Linen shirt", "Size M · 1", "€79"), product("Canvas belt", "Brown · 1", "€24")]),
      stack("Delivery", 12, [text("Delivery", 20, 700), fact("map-pin", "Keizersgracht 12, Amsterdam"), fact("clock", "Tomorrow, 9:00–12:00")]),
      stack("Totals", 12, [sum("Subtotal", "€103"), sum("Shipping", "Free"), divider, sum("Total", "€103", true)]),
      button("Pay €103", true, { width: "fill", height: 52 }),
    ], { height: "fill", padding: 16 }),
    row("Tab bar", [tab("house", "Home"), tab("search", "Search"), tab("shopping-bag", "Bag")], { padding: [0, 0, 24, 0], stroke: LINE, fill: "#FFFFFF" }),
  ] };
};

/** Plans in a grid: cards that repeat their headings, one of them highlighted. */
const pricing = () => {
  const plan = (name, price, features, highlighted) => {
    const color = highlighted ? "#FFFFFF" : INK;
    const feature = (label) => row("Feature", [icon("check", 18, highlighted ? "#4ADE80" : "#15803D"), text(label, 15, 400, { color, width: "fill" })], { gap: 10, crossAlign: "start" });
    return stack(`Plan / ${name}`, 24, [
      stack("Head", 8, [text(name, 18, 600, { color }), row("Price", [text(price, 40, 700, { color }), text("per month", 15, 400, { color: highlighted ? "#D4D4D4" : MUTED })], { gap: 8, crossAlign: "end" })]),
      button(`Choose ${name}`, !highlighted, { width: "fill" }),
      stack("Features", 10, [text("What's included", 14, 600, { color }), ...features.map(feature)]),
    ], { padding: 28, radius: 16, fill: highlighted ? INK : "#FFFFFF", ...(highlighted ? {} : { stroke: LINE }) });
  };
  const question = (label) => row("Question", [text(label, 16, 500), icon("plus", 20)], { align: "space-between", padding: [12, 0] });
  return { type: "frame", name: "Pricing", width: 1200, padding: [72, 60], gap: 48, crossAlign: "center", fill: "#FFFFFF", children: [
    { type: "frame", name: "Intro", gap: 12, crossAlign: "center", children: [text("Simple pricing", 48, 700), text("Start free, pay when your team grows.", 18, 400, { color: MUTED })] },
    { type: "frame", name: "Plans", layout: "grid", columns: 3, gap: 24, width: "fill", children: [
      plan("Starter", "$0", ["3 projects", "Community help"]),
      plan("Team", "$24", ["Unlimited projects", "Shared libraries", "Version history"], true),
      plan("Business", "$60", ["Single sign-on", "Audit log", "Priority help"]),
    ] },
    stack("Questions", 12, [text("Questions", 28, 700), divider, question("Can I change plans later?"), divider, question("Do schools pay less?")], { width: 720 }),
  ] };
};

/** Figures larger than the page title, a chart with short years under it, panels of different content. */
const dashboard = () => {
  const card = (name, children, extra) => stack(name, 12, children, { padding: 20, radius: 12, fill: "#FFFFFF", stroke: LINE, ...extra });
  const figure = (label, value, change) => card(`Figure / ${label}`, [text(label, 14, 500, { color: MUTED }), text(value, 28, 600), row("Change", [icon("arrow-up", 14, "#15803D"), text(change, 13, 500, { color: "#15803D" })], { gap: 4 })], { gap: 8 });
  const axis = row("Axis", ["Jan '26", "Feb '26", "Mar '26", "Apr '26", "May '26"].map((label) => text(label, 12, 400, { color: MUTED })), { align: "space-between" });
  const sold = (label, n) => row(`Product / ${label}`, [text(label), text(`${n} sold`, 15, 400, { color: MUTED })], { align: "space-between" });
  return { type: "frame", name: "Dashboard", width: 1280, height: 800, padding: 32, gap: 24, fill: "#F5F5F5", children: [
    text("Overview", 26, 600),
    row("Figures", [figure("Revenue", "$48,200", "4.1%"), figure("Orders", "1,204", "2.0%"), figure("Returns", "31", "0.4%")], { gap: 16 }),
    row("Panels", [
      card("Sales", [text("Sales", 16, 600), stack("Chart", 8, [{ type: "rect", name: "Bars", width: "fill", height: 220, fill: "#D4D4D4" }, axis])], { gap: 16 }),
      card("Top products", [text("Top products", 16, 600), sold("Linen shirt", 40), sold("Canvas belt", 31), sold("Wool socks", 22), text("Since 1 January 2026", 13, 400, { color: MUTED })]),
    ], { gap: 16, crossAlign: "start" }),
  ] };
};

export const screens = { settings: settings(), invoices: invoices(), checkout: checkout(), pricing: pricing(), dashboard: dashboard() };
