// The window itself. Each part is described as plain data first and only put on
// the page again when that data changed, so the picture does not flicker, the
// list keeps its place and a focused button stays focused.

import { union, VIEW, zoomFor, type Box } from "../activity-types";
import { images, isWaiting, type Call, type Shown } from "./calls";
import {
  failureOf, findings, iconOf, isQuiet, layerIcon, partsOf, propName, resultOf, ruleWord, specName, titleOf, tokensIn, valueOf, weightWord,
} from "./words";

declare const ICONS: Record<string, string>;

export interface Agent {
  client: string;
  name: string;
  /** With its port, when another agent has the same name. */
  label: string;
  folder?: string;
  port: number;
}

export interface State {
  agents: Agent[];
  /** Newest last. */
  calls: Call[];
  /** A client, or "all". Undefined until the user chooses. */
  tab?: string;
  /** A call from the history the user wants to see again. */
  pinned?: string;
  showBefore: boolean;
  compact: boolean;
  /** Whether the agents have a cursor on the canvas. */
  cursors: boolean;
  firstPort: number;
  nextPort?: number;
}

/** After its last call, an agent is most likely thinking about the next. */
const WORKING_MS = 4000;
/** Looking something up shows only if it takes this long. */
const NOTICE_MS = 400;
const HISTORY = 30;
const SHOWN = 6;

// ------------------------------------------------------------- descriptions

interface Part {
  tag: string;
  cls?: string;
  /** What a click on it does: "tab:3055", "pin:<call>". */
  act?: string;
  attrs?: Record<string, string>;
  style?: Record<string, string>;
  icon?: string;
  kids?: Kid[];
}
type Kid = Part | string | false | undefined;

function h(tag: string, more?: Omit<Part, "tag" | "cls" | "kids"> | null, ...kids: Kid[]): Part {
  const [name, ...classes] = tag.split(".");
  return { tag: name || "div", ...(classes.length ? { cls: classes.join(" ") } : {}), ...more, kids };
}
const icon = (name: string, size = 16, cls = ""): Part => ({ tag: "svg", icon: name, cls, attrs: { width: String(size), height: String(size) } });
const text = (cls: string, words: string | undefined, full = words): Kid => (words ? h("div." + cls, full && cls.includes("cut") ? { attrs: { title: full } } : null, words) : undefined);

export const kindOf = (name: string) => (/^claude/i.test(name) ? "claude" : /codex/i.test(name) ? "codex" : "none");
const cursor = (name: string): Part => ({ tag: "cursor", cls: `cursor is-${kindOf(name)}` });

const two = (value: number) => String(value).padStart(2, "0");
export const clock = (time: number) => `${two(new Date(time).getHours())}.${two(new Date(time).getMinutes())}`;
const seconds = (from: number, now: number) => {
  const passed = Math.max(1, Math.round((now - from) / 1000));
  return passed < 120 ? `${passed} detik` : `${Math.round(passed / 60)} menit`;
};
const meta = (tool: string, rest: string | undefined) => h(".meta", null, h("span.tool", null, tool), rest ? h("span.small.soft", null, rest) : undefined);

// ------------------------------------------------------------------ choices

const nameIn = (state: State, call: Call) => state.agents.find((agent) => agent.client === call.client)?.label ?? call.agent;
const callsOf = (state: State, client: string) => state.calls.filter((call) => call.client === client);
const isRunning = (call: Call) => call.ended === undefined;

function stateOf(state: State, client: string, now: number): "bekerja" | "menunggu" | "siap" {
  const calls = callsOf(state, client);
  const running = calls.filter(isRunning);
  if (running.length && running.every((call) => isWaiting(call, now))) return "menunggu";
  const last = calls[calls.length - 1];
  return running.length || (last && now - last.ended! < WORKING_MS) ? "bekerja" : "siap";
}

export const tabOf = (state: State) => {
  if (state.tab === "all" ? state.agents.length > 1 : state.agents.some((agent) => agent.client === state.tab)) return state.tab!;
  return state.agents.length === 1 ? state.agents[0].client : "all";
};

/** The call an agent is at, or else the last one worth showing. */
export function mainCall(calls: Call[], now: number): Call | undefined {
  const last = (test: (call: Call) => boolean) => calls.findLast(test);
  return last((call) => isRunning(call) && (!isQuiet(call) || now - call.started > NOTICE_MS)) ?? last((call) => !isRunning(call) && !isQuiet(call)) ?? calls[calls.length - 1];
}

const holder = (state: State, call: Call) => state.calls.find((other) => other !== call && isRunning(other) && other.turn !== undefined && other.queued !== undefined);

function restOf(call: Call, now: number, asPast = false): string | undefined {
  if (isWaiting(call, now)) return asPast ? "menunggu giliran" : `menunggu ${seconds(call.queued!, now)}`;
  if (isRunning(call)) return seconds(call.turn ?? call.started, now);
  if (!asPast) return clock(call.ended!);
  return call.error !== undefined ? "gagal" : resultOf(call);
}

// ------------------------------------------------------------------ picture

interface Placed {
  scale: number;
  left: number;
  top: number;
}

/** Where a picture goes so that the boxes on it can be seen. */
export function placed(picture: Pick<Shown, "width" | "height">, boxes: Box[]): Placed {
  const scale = zoomFor(picture.width, boxes);
  const [width, height] = [picture.width * scale, picture.height * scale];
  const area = union(boxes);
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
  const left = width <= VIEW.width - 2 * VIEW.side + 1 || !area
    ? Math.max((VIEW.width - width) / 2, VIEW.side) : clamp(VIEW.width / 2 - (area.x + area.width / 2) * scale, VIEW.width - VIEW.side - width, VIEW.side);
  if (height <= VIEW.height - 32) return { scale, left, top: (VIEW.height - height) / 2 };
  return { scale, left, top: area ? clamp(VIEW.height / 2 - (area.y + area.height / 2) * scale, VIEW.height - 22 - height, VIEW.top) : VIEW.top };
}

const px = (value: number) => `${Math.round(value * 10) / 10}px`;

/** The agent's cursor with its name, kept inside the view. */
function flag(name: string, x: number, y: number, low = VIEW.height): Part[] {
  const width = Math.min(180, name.length * 6.7 + 18);
  const left = Math.max(4, Math.min(VIEW.width - width - 14, x));
  const top = Math.max(4, Math.min(low - 36, y));
  return [
    { ...cursor(name), style: { left: px(left), top: px(top) } },
    h(`div.flag.cut.is-${kindOf(name)}`, { style: { left: px(left + 14), top: px(top + 15) } }, name),
  ];
}

function image(picture: Shown, at: Placed): Part {
  return h("canvas", { attrs: { "data-image": picture.image, role: "img", "aria-label": `Layar ${picture.name}` }, style: { left: px(at.left), top: px(at.top), width: px(picture.width * at.scale), height: px(picture.height * at.scale) } });
}

function designStage(picture: Shown, boxes: Box[], name: string): Part {
  const at = placed(picture, boxes);
  const outlines = boxes.map((box) => h(`div.outline.is-${kindOf(name)}`, {
    style: {
      left: px(at.left + box.x * at.scale - 4), top: px(at.top + box.y * at.scale - 4),
      width: px(box.width * at.scale + 8), height: px(box.height * at.scale + 8), "border-radius": px(box.radius ? box.radius * at.scale + 4 : 2),
    },
  }));
  const last = boxes[boxes.length - 1];
  const point = last
    ? { x: at.left + (last.x + last.width) * at.scale - Math.min(74, last.width * at.scale * 0.3), y: at.top + (last.y + last.height) * at.scale - 10 }
    : { x: 206, y: Math.min(122, at.top + picture.height * at.scale - 24) };
  return h(".stage", null, image(picture, at), ...outlines, ...flag(name, point.x, point.y));
}

function tokenStage(call: Call, name: string): Part {
  const groups = new Map<string, string[]>();
  for (const { group, hex } of tokensIn(call.params).colors) groups.set(group, [...(groups.get(group) ?? []), hex]);
  const rows = Array.from(groups.values()).slice(0, 3);
  const top = (VIEW.height - rows.length * 46 - (rows.length - 1) * 8) / 2;
  const cells = rows.flatMap((colors, i) => {
    const shown = colors.slice(0, 12);
    const width = 288 / Math.max(shown.length, 4);
    return shown.map((hex, j) => h("div", { style: { left: px(16 + j * width), top: px(top + i * 54), width: px(width + 0.5), height: "46px", "background-color": hex } }));
  });
  return h(".stage", null, ...cells, ...flag(name, 196, 100));
}

const pictureOf = (call: Call, showBefore: boolean) => (showBefore ? (call.before ?? call.after) : (call.after ?? call.before));

function stageOf(state: State, call: Call | undefined, client: string, name: string): Part {
  if (call?.tool === "define_tokens" && tokensIn(call.params).colors.length) return tokenStage(call, name);
  const own = call && pictureOf(call, state.showBefore);
  if (own) return designStage(own, own === call.before && call.beforeBoxes ? call.beforeBoxes : own.boxes, name);
  // Nothing of its own to show: the agent is still where it was.
  const last = callsOf(state, client).findLast((other) => pictureOf(other, false));
  return last ? designStage(pictureOf(last, false)!, [], name) : h(".stage", null, ...flag(name, 118, 76));
}

/** Where up to two agents are, side by side, or together if it is the same screen. */
function everyoneStage(state: State): Part {
  const last = state.agents.map((agent) => {
    const call = callsOf(state, agent.client).findLast((other) => pictureOf(other, false));
    return { agent, at: call ? (call.ended ?? Infinity) : 0, picture: call && pictureOf(call, false)! };
  });
  const latest = last.filter((item) => item.picture).sort((a, b) => b.at - a.at);
  if (!latest.length) return h(".stage", null, ...state.agents.slice(0, 3).flatMap((agent, i) => flag(agent.label, 56 + i * 70, 40 + i * 42)));
  const [first] = latest;
  const second = latest.find((item) => item.picture!.frame !== first.picture!.frame);
  if (!second) {
    const boxes = latest.flatMap((item) => item.picture!.boxes.slice(-1));
    const at = placed(first.picture!, boxes);
    const flags = latest.slice(0, 3).flatMap(({ agent, picture }, i) => {
      const box = picture!.boxes[picture!.boxes.length - 1];
      return box ? flag(agent.label, at.left + (box.x + box.width * 0.6) * at.scale, at.top + (box.y + box.height) * at.scale - 10) : flag(agent.label, 60 + i * 80, 60 + i * 44);
    });
    return h(".stage", null, image(first.picture!, at), ...flags);
  }
  const width = 133;
  const sides = [first, second].sort((a, b) => a.agent.port - b.agent.port).map(({ agent, picture }, i) => {
    const left = i ? 167 : 20;
    const scale = Math.min(1, width / picture!.width);
    const box = picture!.boxes[picture!.boxes.length - 1];
    const x = box ? left + (box.x + box.width * 0.6) * scale : left + 40;
    const y = box ? Math.min(130, 28 + (box.y + box.height) * scale - 8) : 92 + i * 14;
    return {
      screen: [h("div.small.soft.cut", { style: { left: px(left), top: "8px", width: px(width) } }, picture!.name), image(picture!, { scale, left, top: 28 })],
      agent: flag(agent.label, x, y),
    };
  });
  // The names go over both screens.
  return h(".stage", null, ...sides.flatMap((side) => side.screen), ...sides.flatMap((side) => side.agent));
}

// ------------------------------------------------------------------ details

const more = (count: number): Kid => (count > 0 ? h(".rest.small.soft", null, `dan ${count} lainnya`) : undefined);
const row = (lead: Kid, name: string, note?: string, cls = ""): Part => h(".row", null, lead, h(`div.grow.cut${cls}`, { attrs: { title: name } }, name), text("small.soft.cut", note));
const block = (heading: Kid, rows: Kid[], left = 0): Part => h(".list", null, heading, ...rows, more(left));
const heading = (words: string) => h("div.strong", null, words);
const swatch = (color: string) => h(".swatch", { style: { "background-color": color } });

function buildDetails(call: Call, name: string): Part[] {
  const spec = call.params?.spec;
  if (!spec) return [];
  const parts = partsOf(spec);
  const total = parts.length ? parts[parts.length - 1].from + parts[parts.length - 1].count : 1;
  const done = isRunning(call) ? (call.done ?? 0) : total;
  const rows = parts.slice(0, SHOWN).map(({ name: part, count, from }) => {
    if (done >= from + count) return row(icon("check", 16, "soft"), part, `${count} layer`);
    if (done > from) return row(cursor(name), part, "sedang dibuat", ".strong");
    return row(icon("circle-dashed", 16, "soft"), part, `${count} layer`, ".soft");
  });
  return [block(heading(isRunning(call) ? `${done} dari ${total} layer baru` : `${call.result?.nodeCount ?? total} layer baru`), rows, parts.length - rows.length)];
}

function changeDetails(state: State, call: Call): Part[] {
  const layers = call.changes ?? [];
  if (!layers.length) return [];
  const count = call.total ?? layers.length;
  const kinds = new Set(layers.map((layer) => layer.kind));
  const verb = kinds.size > 1 || kinds.has("changed") ? "berubah" : kinds.has("created") ? "baru" : "dihapus";
  const both = call.before && call.after;
  const segment = both && h(".segment", { attrs: { role: "group", "aria-label": "Gambar" } }, ...(["Sebelum", "Sesudah"] as const).map((when) =>
    h("button", { act: `when:${when}`, attrs: { "aria-pressed": String(state.showBefore === (when === "Sebelum")) } }, when)));
  const shown = layers.slice(0, SHOWN);
  return [
    h(".row", null, h("div.grow.strong", null, `${count} layer ${verb}`), segment),
    ...shown.map((layer) => {
      const props = layer.props.slice(0, 4).map(({ prop, from, to }) => {
        const [old, now] = [valueOf(prop, from), valueOf(prop, to)];
        const value = (cls: string, { text: words, color }: { text: string; color?: string }) => h(`div.value.${cls}`, null, color ? swatch(color) : undefined, h("span.cut", { attrs: { title: words } }, words));
        const label = h("div.cut", null, propName(prop, layer.type));
        if (from === undefined) return h(".prop.only", null, label, value("to", now));
        // What fits beside it goes on one line.
        const long = old.text.length > (old.color ? 7 : 10) || now.text.length > (now.color ? 13 : 16);
        return h(long ? ".prop.long" : ".prop", null, label, value("from", old), ...(long ? [h("div")] : []), h("div.arrow", null, icon("arrow-right", 12)), value("to", now));
      });
      const note = layer.kind === "created" ? "baru" : layer.kind === "deleted" ? "dihapus" : undefined;
      return h(".layer", null,
        h(".row", null, icon(layerIcon(layer.type), 16, "soft"), h("div.grow.cut", { attrs: { title: layer.name } }, layer.name || "Tanpa nama"), text("small.soft", note),
          layer.kind !== "deleted" && h("button.locate", { act: `show:${layer.id}`, attrs: { title: "Tunjukkan di kanvas", "aria-label": `Tunjukkan ${layer.name} di kanvas` } }, icon("locate-fixed"))),
        ...props, more(layer.props.length - props.length));
    }),
    ...(count > shown.length ? [more(count - shown.length) as Part] : []),
  ];
}

function tokenDetails(call: Call): Part[] {
  const plan = tokensIn(call.params);
  const groups = new Map<string, string[]>();
  for (const { group, hex } of plan.colors) groups.set(group, [...(groups.get(group) ?? []), hex]);
  const out: Part[] = [];
  if (plan.colors.length) {
    const rows = Array.from(groups).slice(0, SHOWN);
    out.push(block(heading(`${plan.colors.length} warna`), rows.map(([group, colors]) => row(swatch(colors[Math.floor(colors.length * 0.6)]), group, `${colors.length} warna`)), groups.size - rows.length));
  }
  if (plan.textStyles.length) {
    const rows = plan.textStyles.slice(0, 3);
    out.push(block(heading(`${plan.textStyles.length} gaya teks`), rows.map((style) => row(icon("type", 16, "soft"), style.name, [style.size, weightWord(style.weight)].filter(Boolean).join(", "))), plan.textStyles.length - rows.length));
  }
  if (!out.length) out.push(heading(resultOf(call) ?? "Tidak ada yang baru"));
  return out;
}

function fillDetails(call: Call): Part[] {
  const records: Array<Record<string, unknown>> = Array.isArray(call.params?.records) ? call.params.records : [];
  const rows = records.slice(0, 3).map((record) => {
    const values = Object.values(record ?? {}).filter((value) => typeof value === "string" || typeof value === "number").map(String);
    return row(icon(isRunning(call) ? "square" : "check", 16, "soft"), values[0] ?? "Tanpa isi", values[1]);
  });
  const what = resultOf(call) ?? `${records.length} data`;
  return [block(heading(isRunning(call) ? `${records.length} data akan diisikan` : `${what} terisi`), rows, records.length - rows.length)];
}

function layerDetails(call: Call): Part[] {
  const operations: any[] = Array.isArray(call.params?.operations) ? call.params.operations : [];
  const done: any[] = Array.isArray(call.result?.done) ? call.result.done : [];
  const shown = operations.slice(0, SHOWN);
  const nameOf = (id: string, i: number) => done[i]?.name ?? call.layers[id]?.name ?? "Layer";
  return [block(heading(`${operations.length} layer`), shown.map((operation, i) => {
    const where = done[i]?.parent?.name ?? call.layers[operation?.parentId]?.name;
    if (operation?.action === "delete") return row(icon("trash-2", 16, "soft"), nameOf(operation.nodeId, i), "dihapus");
    if (operation?.action === "copy") return row(icon("copy", 16, "soft"), nameOf(operation.nodeId, i), `${operation.count ?? 1} salinan`);
    return row(icon("move", 16, "soft"), nameOf(operation?.nodeId, i), where ? `ke ${where}` : "dipindah");
  }), operations.length - shown.length)];
}

function copyDetails(call: Call): Part[] {
  const changes: any[] = Array.isArray(call.result?.changes) ? call.result.changes : [];
  const shown = changes.slice(0, SHOWN);
  if (!shown.length) return [];
  return [heading(`${call.result.changed} teks berubah`), ...shown.map((change) => h(".layer", null,
    h(".row", null, icon("type", 16, "soft"), h("div.grow.cut", null, String(change.to))),
    h(".rest.small.soft.cut", null, `Sebelumnya: ${change.from}`))), ...(call.result.changed > shown.length ? [more(call.result.changed - shown.length) as Part] : [])];
}

function checkDetails(call: Call): Part[] {
  const count = findings(call);
  if (count === undefined) return [];
  if (!count) return [h("p.soft", null, "Tidak ada yang perlu dibenahi di layar ini.")];
  const issues: any[] = Array.isArray(call.result.issues) ? call.result.issues : [];
  const shown = issues.slice(0, SHOWN);
  return [block(heading(`${count} temuan`), shown.map((issue) => h(".row", null, icon("triangle-alert", 16, issue.severity === "error" ? "danger" : "soft"),
    h("div.grow.cut", { attrs: { title: String(issue.name) } }, String(issue.name)), h("div.small.soft.cut", null, ruleWord(String(issue.rule))),
    h("button.locate", { act: `show:${issue.nodeId}`, attrs: { title: "Tunjukkan di kanvas", "aria-label": `Tunjukkan ${issue.name} di kanvas` } }, icon("locate-fixed")))), count - shown.length)];
}

function fixDetails(call: Call): Part[] {
  const fixes: any[] = Array.isArray(call.result?.fixes) ? call.result.fixes : [];
  const shown = fixes.slice(0, SHOWN);
  return shown.length ? [block(heading(`${call.result.fixed} temuan dibenahi`), shown.map((fix) => row(icon("check", 16, "soft"), String(fix.name), ruleWord(String(fix.rule)))), call.result.fixed - shown.length)] : [];
}

function detailsOf(state: State, call: Call, name: string, now: number): Part[] {
  if (call.error !== undefined) {
    const failure = failureOf(call, name);
    return [
      ...(failure.file ? [h("p", null, failure.file)] : []), h("p.soft", null, failure.next),
      ...(failure.original ? [h(".box", null, h("div.small.soft", null, "Pesan asli"), h("div.tool", null, failure.original))] : []),
    ];
  }
  const parts: Part[] = [];
  if (isWaiting(call, now)) {
    const other = holder(state, call);
    const who = !other || other.client === call.client ? "Menunggu perubahan sebelumnya selesai" : `Menunggu ${nameIn(state, other)} selesai`;
    parts.push(h(".box", null, heading(who), h("p.soft", null, "Figma mengerjakan perubahan satu per satu. Membaca file tetap bisa bersamaan.")));
  }
  const special = { build_design: () => buildDetails(call, name), define_tokens: () => tokenDetails(call), fill_from_data: () => fillDetails(call), edit_layers: () => layerDetails(call), sync_copy: () => copyDetails(call), check_design: () => checkDetails(call) }[call.tool];
  const own = special ? special() : changeDetails(state, call);
  parts.push(...(own.length || call.tool !== "fix_design" ? own : fixDetails(call)));
  if (call.tool === "build_design" && call.result?.root?.name && !own.length) parts.push(heading(specName({ name: call.result.root.name })));
  return parts;
}

// ------------------------------------------------------------------ history

function historyOf(state: State, calls: Call[], except: Call[], now: number, withAgent: boolean): Part | undefined {
  const past = calls.filter((call) => !except.includes(call) && (!isRunning(call) || now - call.started > NOTICE_MS)).reverse();
  const groups: Call[][] = [];
  for (const call of past) {
    const last = groups[groups.length - 1];
    if (last && isQuiet(call) && isQuiet(last[0]) && last[0].client === call.client && last[0].error === undefined && call.error === undefined) last.push(call);
    else groups.push([call]);
  }
  if (!groups.length) return undefined;
  const shown = groups.slice(0, HISTORY);
  return h(".history", null,
    h(".row", null, h("div.grow.strong.small", null, "Riwayat"), h("div.small.soft", null, `sejak ${clock(past[past.length - 1].started)}`)),
    ...shown.map(([call, ...others]) => {
      const failed = call.error !== undefined;
      const quiet = isQuiet(call) && !failed;
      const lead = withAgent ? cursor(call.agent) : icon(failed ? "triangle-alert" : iconOf(call), 16, failed ? "danger" : "soft");
      const title = failed && !quiet ? failureOf(call, call.agent).title : titleOf(call);
      const parts = [lead, h(".grow", null, h(`div${quiet ? ".soft" : ""}`, null, title), meta(call.tool, others.length ? `+${others.length} lainnya` : restOf(call, now, true))), h("div.small.soft", null, clock(call.ended ?? call.started))];
      return quiet ? h(".past", null, ...parts) : h("button.past", { act: `pin:${call.id}` }, ...parts);
    }));
}

// ------------------------------------------------------------------ windows

function tabsOf(state: State, active: string, now: number): Part {
  const tab = (key: string, cls: string, name: Kid[], sub: Kid[]) => h(`button.tab${cls}`, { act: `tab:${key}`, attrs: { role: "tab", "aria-selected": String(active === key), tabindex: active === key ? "0" : "-1" } },
    h(".name", null, ...name), h(".state.small", null, ...sub));
  return h(".tabs", { attrs: { role: "tablist", "aria-label": "Agent" } },
    ...(state.agents.length > 1 ? [tab("all", "", ["Semua"], [`${state.agents.length} agent`])] : []),
    ...state.agents.map((agent) => tab(agent.client, `.is-${kindOf(agent.name)}`, [cursor(agent.name), agent.name], [h("span.tool", null, String(agent.port)), stateOf(state, agent.client, now)])));
}

const shrink = h("button.icon-button", { act: "compact:on", attrs: { title: "Kecilkan", "aria-label": "Kecilkan jendela" } }, icon("minimize-2", 14));
const cursorSwitch = (on: boolean) => {
  const words = on ? "Sembunyikan kursor agent di kanvas" : "Tampilkan kursor agent di kanvas";
  return h("button.icon-button", { act: `cursors:${on ? "off" : "on"}`, attrs: { title: words, "aria-label": words } }, icon(on ? "mouse-pointer-2" : "mouse-pointer-2-off", 14, on ? "" : "soft"));
};
const buttons = (state: State) => h(".row", null, cursorSwitch(state.cursors), shrink);
const grow = h("button.icon-button", { act: "compact:off", attrs: { title: "Besarkan", "aria-label": "Besarkan jendela" } }, icon("maximize-2", 14));
const bar = (name: string) => h(`div.running.is-${kindOf(name)}`, { attrs: { role: "progressbar", "aria-label": "Sedang bekerja" } });

function oneAgent(state: State, agent: Agent, now: number): Record<string, Kid> {
  const calls = callsOf(state, agent.client);
  const call = calls.find((item) => item.id === state.pinned) ?? mainCall(calls, now);
  const live = call && isRunning(call) && !isWaiting(call, now);
  if (!call) {
    return {
      stage: stageOf(state, undefined, agent.client, agent.label),
      main: h(".scroll", null, h(".head", null, h(".grow", null, text("title", `${agent.label} sudah tersambung`)), buttons(state)),
        h(".body", null, h("p.soft", null, "Yang dikerjakannya di file ini akan muncul di sini."))),
    };
  }
  const failed = call.error !== undefined;
  const title = failed ? failureOf(call, agent.label).title : titleOf(call);
  const details = detailsOf(state, call, agent.label, now);
  return {
    stage: stageOf(state, call, agent.client, agent.label),
    bar: live ? bar(agent.name) : undefined,
    main: h(".scroll", { attrs: { "data-key": call.id } },
      h(".head", null, h(".grow", null, h(".title", null, failed ? icon("triangle-alert", 16, "danger") : undefined, h("div", null, title)), meta(call.tool, restOf(call, now))), buttons(state)),
      details.length ? h(".body", null, ...details) : undefined,
      historyOf(state, calls, [call], now, false)),
  };
}

function everyone(state: State, now: number): Record<string, Kid> {
  const current = state.agents.map((agent) => ({ agent, call: mainCall(callsOf(state, agent.client), now) }));
  const live = current.find(({ call }) => call && isRunning(call) && !isWaiting(call, now));
  return {
    stage: everyoneStage(state),
    bar: live ? bar(live.agent.name) : undefined,
    main: h(".scroll", null,
      h(".agents", null, h(".row", { style: { "align-items": "flex-start" } }, h("div.title.grow", null, `${state.agents.length} agent tersambung`), buttons(state)),
        ...current.map(({ agent, call }) => h(".agent", null, cursor(agent.name), h(".grow", null,
          h(".row", null, h("div.strong", null, agent.name), h("div.grow.small.soft.cut", null, agent.folder ?? ""), h("div.tool", { style: { color: "var(--text)" } }, `port ${agent.port}`)),
          h(`div${call ? "" : ".soft"}`, null, call ? (call.error !== undefined ? failureOf(call, agent.label).title : titleOf(call)) : "Tersambung, belum melakukan apa-apa"),
          call ? meta(call.tool, isRunning(call) ? restOf(call, now, isWaiting(call, now)) : [restOf(call, now, true), clock(call.ended!)].filter(Boolean).join(", ")) : undefined))),
        h("div.small.soft", null, state.nextPort ? `Agent berikutnya masuk di port ${state.nextPort}.` : "Semua port sedang dipakai.")),
      historyOf(state, state.calls, current.flatMap(({ call }) => (call && isRunning(call) ? [call] : [])), now, true)),
  };
}

function nobody(state: State, now: number): Record<string, Kid> {
  const past = historyOf(state, state.calls, [], now, true);
  return {
    stage: h(".stage.low", null, ...flag("Menunggu agent", 106, 44, 132)),
    main: h(past ? ".scroll" : "div", null,
      h(".wait", null, text("title", "Belum ada agent yang tersambung"), h("p.soft", null, "Buka Claude Code, Codex, atau agent lain yang memakai server Figma MCP. Jendela ini tersambung sendiri.")),
      h(".address", null, h("span.tool", null, `ws://localhost:${state.firstPort}`), h("span.small.soft", null, "dicoba tiap 2 detik")), past),
  };
}

function compactView(state: State, now: number): Record<string, Kid> {
  const rows = state.agents.slice(0, 4).map((agent) => ({ agent, call: mainCall(callsOf(state, agent.client), now) }));
  const live = rows.find(({ call }) => call && isRunning(call) && !isWaiting(call, now));
  return {
    bar: live ? bar(live.agent.name) : undefined,
    main: h("div", null, ...(rows.length ? rows : [undefined]).map((item, i) => {
      const { agent, call } = item ?? {};
      const failed = call?.error !== undefined;
      return h(".strip", null, failed ? icon("triangle-alert", 16, "danger") : cursor(agent?.name ?? ""), h(".grow", null,
        h("div.strong.cut", null, call ? (failed ? failureOf(call, agent!.label).title : titleOf(call)) : agent ? `${agent.label} siap` : "Belum ada agent yang tersambung"),
        call ? meta(call.tool, restOf(call, now)) : h(".meta", null, h("span.tool", null, agent ? `port ${agent.port}` : `ws://localhost:${state.firstPort}`))),
      i === 0 && grow);
    })),
  };
}

export function describe(state: State, now: number): { parts: Record<string, Kid>; full: boolean } {
  if (state.compact) return { parts: compactView(state, now), full: false };
  if (!state.agents.length) return { parts: nobody(state, now), full: state.calls.length > 0 };
  const tab = tabOf(state);
  const agent = state.agents.find((item) => item.client === tab);
  return { parts: { tabs: tabsOf(state, tab, now), ...(agent ? oneAgent(state, agent, now) : everyone(state, now)) }, full: true };
}

// ---------------------------------------------------------------- the page

const CURSOR = "M2.4 2.4 L13.6 6.9 L8.7 8.7 L6.9 13.6 Z";

/** Without an address for the image: Figma decides which kinds a plugin window may load. */
async function paint(canvas: HTMLCanvasElement, image: string): Promise<void> {
  const file = images.get(image);
  const bitmap = file && (await createImageBitmap(file).catch(() => undefined));
  if (!bitmap) return;
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
}

function make(part: Kid): Node | undefined {
  if (!part) return undefined;
  if (typeof part === "string") return document.createTextNode(part);
  // Icons and cursors are ours; everything from the file or an agent goes in as text.
  if (part.tag === "svg" || part.tag === "cursor") {
    const holder = document.createElement("span");
    holder.className = part.tag === "cursor" ? part.cls! : "";
    if (part.tag === "cursor") holder.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path class="edge" d="${CURSOR}"/><path class="arrow" d="${CURSOR}"/></svg>`;
    else {
      const size = Number(part.attrs!.width);
      holder.innerHTML = `<svg class="${part.cls}" width="${size}" height="${size}" viewBox="0 0 24 24" stroke-width="${size <= 12 ? 2.5 : 2.25}" aria-hidden="true">${ICONS[part.icon!] ?? ""}</svg>`;
      return holder.firstElementChild ?? holder;
    }
    for (const [key, value] of Object.entries(part.style ?? {})) holder.style.setProperty(key, value);
    return holder;
  }
  const element = document.createElement(part.tag);
  if (part.cls) element.className = part.cls;
  if (part.act) element.setAttribute("data-act", part.act);
  if (part.tag === "button") element.setAttribute("type", "button");
  for (const [key, value] of Object.entries(part.attrs ?? {})) element.setAttribute(key, value);
  for (const [key, value] of Object.entries(part.style ?? {})) element.style.setProperty(key, value);
  if (part.tag === "canvas") void paint(element as HTMLCanvasElement, part.attrs!["data-image"]);
  element.append(...(part.kids ?? []).map(make).filter((kid): kid is Node => !!kid));
  return element;
}

const ORDER = ["tabs", "stage", "bar", "main"];

/** Puts a description on the page, only where it differs from the last one. */
export class Page {
  private readonly shown = new Map<string, { key: string; element: HTMLElement }>();

  constructor(private readonly root: HTMLElement) {}

  show(parts: Record<string, Kid>, full: boolean): void {
    this.root.className = full ? "full" : "";
    let changed = false;
    for (const name of ORDER) {
      const part = parts[name];
      const key = part ? JSON.stringify(part) : "";
      const old = this.shown.get(name);
      if ((old?.key ?? "") === key) continue;
      changed = true;
      if (!part) {
        old?.element.remove();
        this.shown.delete(name);
        continue;
      }
      const element = make(part) as HTMLElement;
      const focused = old?.element.contains(document.activeElement) ? document.activeElement!.getAttribute("data-act") : null;
      const same = old && old.element.getAttribute("data-key") === element.getAttribute("data-key");
      const scroll = same ? old.element.scrollTop : 0;
      if (old) old.element.replaceWith(element);
      this.shown.set(name, { key, element });
      if (!old) this.root.replaceChildren(...ORDER.flatMap((item) => this.shown.get(item)?.element ?? []));
      if (scroll) element.scrollTop = scroll;
      if (focused) Array.from(element.querySelectorAll<HTMLElement>("[data-act]")).find((item) => item.getAttribute("data-act") === focused)?.focus();
    }
    if (changed) this.root.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
}
