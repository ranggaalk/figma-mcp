// An in-memory imitation of the parts of the Figma Plugin API the plugin uses,
// including the rules real Figma enforces (fonts must be loaded before text
// edits, FILL/HUG only where valid, dynamic page loading, undo semantics), so
// that plugin/code.js can be tested under Node.

import { createHash } from "node:crypto";

export const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const DEFAULT_FONTS = [
  ["Inter", "Regular"],
  ["Inter", "Italic"],
  ["Inter", "Medium"],
  ["Inter", "Semi Bold"],
  ["Inter", "Bold"],
  ["Inter", "Bold Italic"],
  ["Roboto", "Regular"],
  ["Roboto", "Medium"],
  ["Roboto", "SemiBold"],
  ["Roboto", "Bold"],
];

const STROKE_SIDES = ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"];
const TEXT_CASES = ["ORIGINAL", "UPPER", "LOWER", "TITLE", "SMALL_CAPS", "SMALL_CAPS_FORCED"];

const fontKey = (font) => `${font.family}|${font.style}`;
const clone = (value) => (value === null || typeof value !== "object" ? value : structuredClone(value));
const SOLID = (r, g, b) => ({ type: "SOLID", visible: true, opacity: 1, blendMode: "NORMAL", color: { r, g, b } });

function parseHex(hex) {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a };
}

/** Width/height of PNG, GIF or JPEG bytes, or undefined when the bytes are none of those. */
function imageSize(bytes) {
  const b = Buffer.from(bytes);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString("ascii", 0, 3) === "GIF") return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) return undefined;
      const marker = b[i + 1];
      const length = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xc3) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + length;
    }
  }
  return undefined;
}

export function createMockFigma(options = {}) {
  const mixed = Symbol("figma.mixed");
  const session = options.session ?? 7;
  let counter = 1;
  const newId = () => `${session}:${counter++}`;
  const newKey = () => createHash("sha1").update(String(Math.random()) + counter++).digest("hex");

  const annotationCategories = options.annotationCategories ?? [
    { id: "1:0", label: "Development", color: "blue", isPreset: true },
    { id: "1:1", label: "Interaction", color: "violet", isPreset: true },
    { id: "1:2", label: "Accessibility", color: "teal", isPreset: true },
    { id: "1:3", label: "Content", color: "yellow", isPreset: true },
  ];
  const availableFonts = new Set((options.fonts ?? DEFAULT_FONTS).map(([family, style]) => `${family}|${style}`));
  const loadedFonts = new Set();
  /** How long a picture is missing from exports after it was put on a layer. */
  let pictureDelayMs = options.pictureDelayMs ?? 60;
  const stats = { undos: 0, commits: 0, versions: [], fontLoads: 0 };
  const listeners = {};
  /** figma.clientStorage: outlives the plugin. */
  const stored = new Map();

  // ------------------------------------------------------------------ undo
  // Verified in real Figma: triggerUndo() reverts the uncommitted changes AND
  // the last committed step, even when nothing is uncommitted.
  let pending = [];
  const undoStack = [];
  let replaying = false;
  const record = (revert) => {
    if (!replaying) pending.push(revert);
  };
  function commitUndo() {
    stats.commits++;
    if (pending.length > 0) {
      undoStack.push(pending);
      pending = [];
    }
  }
  function triggerUndo() {
    stats.undos++;
    const batches = [pending];
    const last = undoStack.pop();
    if (last) batches.push(last);
    pending = [];
    replaying = true;
    try {
      for (const batch of batches) for (let i = batch.length - 1; i >= 0; i--) batch[i]();
    } finally {
      replaying = false;
    }
  }

  // -------------------------------------------------------------- registry
  const nodes = new Map();
  const styles = new Map();
  const variables = new Map();
  const collections = new Map();
  const images = new Map();
  let allPagesLoaded = false;

  function requireFont(font, where) {
    if (!loadedFonts.has(fontKey(font))) {
      throw new Error(
        `in ${where}: Cannot write to node with unloaded font "${font.family} ${font.style}". Please call figma.loadFontAsync({ family: "${font.family}", style: "${font.style}" }) and await the returned promise first.`,
      );
    }
  }

  // --------------------------------------------------------------- nodes
  const isAutoLayout = (node) => !!node && typeof node._p?.layoutMode === "string" && node._p.layoutMode !== "NONE";
  const insideInstance = (node) => {
    for (let up = node._parent; up; up = up._parent) if (up.type === "INSTANCE") return true;
    return false;
  };
  const isFrameLike = (node) => ["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"].includes(node.type);

  function set(node, key, value) {
    const old = node._p[key];
    // Only direct paint edits count as overrides, not paints copied during instantiation.
    const override = (key === "fills" || key === "strokes") && (node.type === "INSTANCE" || insideInstance(node));
    const previous = node._paintOverrides;
    if (override) node._paintOverrides = { ...previous, [key]: true };
    node._p[key] = value;
    record(() => {
      node._p[key] = old;
      if (override) node._paintOverrides = previous;
    });
  }

  function accessors(proto, names) {
    for (const name of names) {
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: true,
        get() {
          return clone(this._p[name]);
        },
        set(value) {
          set(this, name, clone(value));
        },
      });
    }
  }

  // Base
  const BaseProto = {
    get parent() {
      return this._parent;
    },
    get removed() {
      return this._removed;
    },
    get name() {
      return this._p.name;
    },
    set name(value) {
      set(this, "name", String(value));
    },
    remove() {
      if (insideInstance(this)) throw new Error("in remove: Removing this node is not allowed");
      const parent = this._parent;
      const index = parent ? parent._children.indexOf(this) : -1;
      if (parent && isAutoLayout(parent) && parent._children.length === 1) {
        const { width, height } = parent;
        set(parent, "w", width);
        set(parent, "h", height);
      }
      if (parent) parent._children.splice(index, 1);
      this._parent = null;
      markRemoved(this, true);
      record(() => {
        markRemoved(this, false);
        if (parent) {
          parent._children.splice(index, 0, this);
          this._parent = parent;
        }
      });
    },
    setPluginData(key, value) {
      set(this, "pluginData:" + key, String(value));
    },
    getPluginData(key) {
      return this._p["pluginData:" + key] ?? "";
    },
    toString() {
      return `[Node ${this.id}]`;
    },
  };

  function markRemoved(node, removed) {
    node._removed = removed;
    if (removed) nodes.delete(node.id);
    else nodes.set(node.id, node);
    for (const child of node._children ?? []) markRemoved(child, removed);
  }

  const ChildrenMixin = {
    get children() {
      return [...this._children];
    },
    appendChild(child) {
      this.insertChild(this._children.length, child);
    },
    insertChild(index, child) {
      if (child === this) throw new Error("Cannot append a node to itself");
      if (this.type === "INSTANCE" || insideInstance(this)) throw new Error("in insertChild: Cannot move node. New parent is an instance or is inside of an instance");
      if (insideInstance(child)) throw new Error("in insertChild: Cannot move node. Node is inside of an instance");
      const oldParent = child._parent;
      const oldIndex = oldParent ? oldParent._children.indexOf(child) : -1;
      // Found in Figma: within the same parent, the index counts the moving layer too.
      if (oldParent === this && oldIndex < index) index--;
      if (oldParent) oldParent._children.splice(oldIndex, 1);
      this._children.splice(Math.min(index, this._children.length), 0, child);
      child._parent = this;
      // Found in Figma: a node moved into a frame with another variable mode takes
      // that mode's colours, but a fresh clone keeps the ones it was copied with.
      if (child._freshClone) child._freshClone = false;
      else reresolve(child);
      // Leaving an auto-layout parent turns FILL into FIXED, as in Figma.
      const keepSizing = { h: child._p.sizingH, v: child._p.sizingV };
      if (!isAutoLayout(this)) {
        if (child._p.sizingH === "FILL") child._p.sizingH = "FIXED";
        if (child._p.sizingV === "FILL") child._p.sizingV = "FIXED";
      }
      record(() => {
        const at = this._children.indexOf(child);
        if (at !== -1) this._children.splice(at, 1);
        child._parent = oldParent;
        if (oldParent) oldParent._children.splice(oldIndex, 0, child);
        child._p.sizingH = keepSizing.h;
        child._p.sizingV = keepSizing.v;
      });
    },
    findAll(callback) {
      const out = [];
      const walk = (node) => {
        for (const child of node._children ?? []) {
          if (!callback || callback(child)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    },
    findOne(callback) {
      return this.findAll(callback)[0] ?? null;
    },
    findChildren(callback) {
      return this._children.filter((child) => !callback || callback(child));
    },
    findAllWithCriteria(criteria) {
      if (this.type === "DOCUMENT" && !allPagesLoaded) {
        throw new Error("in findAllWithCriteria: Cannot access children on a page that has not been explicitly loaded. Remember to call figma.loadAllPagesAsync() first.");
      }
      return this.findAll((node) => !criteria?.types || criteria.types.includes(node.type));
    },
  };

  // Scene nodes: geometry, layout and export.
  const SceneProto = Object.create(BaseProto);
  accessors(SceneProto, [
    "visible",
    "locked",
    "opacity",
    "rotation",
    "layoutPositioning",
    "layoutGrow",
    "effects",
  ]);
  Object.defineProperties(SceneProto, Object.getOwnPropertyDescriptors({
    get x() {
      return layoutPosition(this).x;
    },
    set x(value) {
      set(this, "x", value);
    },
    get y() {
      return layoutPosition(this).y;
    },
    set y(value) {
      set(this, "y", value);
    },
    get width() {
      return computeSize(this, "h");
    },
    get height() {
      return computeSize(this, "v");
    },
    get layoutSizingHorizontal() {
      return this._p.sizingH;
    },
    set layoutSizingHorizontal(value) {
      setSizing(this, "h", value);
    },
    get layoutSizingVertical() {
      return this._p.sizingV;
    },
    set layoutSizingVertical(value) {
      setSizing(this, "v", value);
    },
    get absoluteBoundingBox() {
      const { x, y } = absolutePosition(this);
      return { x, y, width: this.width, height: this.height };
    },
    /** Texts only: the outlines of the letters, whatever the box, the fills, shadows or a clipping frame. */
    get fillGeometry() {
      if (this.type !== "TEXT") return [];
      const { height, lines, lineHeight, between } = textNaturalSize(this, this._p.textAutoResize === "WIDTH_AND_HEIGHT" ? undefined : this.width);
      if (!this._p.characters.trim()) return [];
      const size = this._p.fontSize;
      const capitals = size * 0.73;
      const top = (lineHeight - capitals) / 2;
      const last = height - lineHeight + top;
      const letter = (y) => `M0 ${y} L${size * LETTER_WIDTH} ${y} L${size * LETTER_WIDTH} ${y + capitals} L0 ${y + capitals} Z`;
      return [{ windingRule: "NONZERO", data: (lines > 1 || between ? [top, last] : [top]).map(letter).join(" ") }];
    },
    get absoluteRenderBounds() {
      // Like Figma: drawn area, so glyphs that overflow, drop shadows, and
      // unclipped children all count.
      let box = this.absoluteBoundingBox;
      if (this.type === "TEXT") {
        const natural = textNaturalSize(this, this._p.textAutoResize === "WIDTH_AND_HEIGHT" ? undefined : box.width);
        box = { ...box, height: Math.max(box.height, natural.height) };
        // Measured in Figma: a "j" at the start reaches out to the left, and glyphs are about
        // 1.2 em high, also where the lines are closer together than that.
        const size = this._p.fontSize;
        const left = /(^|\n)j/.test(this._p.characters) ? size * 0.05 : 0;
        const tight = Math.max(0, size * 1.2 - textNaturalSize({ _p: { ...this._p, characters: "x" } }).height) / 2;
        // In a box narrower than one letter, the letters stick out to the right.
        const wide = this._p.characters.trim() ? Math.max(box.width, size * LETTER_WIDTH) : box.width;
        box = { x: box.x - left, y: box.y - tight, width: wide + left, height: box.height + 2 * tight };
      }
      let [x1, y1, x2, y2] = [box.x, box.y, box.x + box.width, box.y + box.height];
      for (const effect of this._p.effects ?? []) {
        if (effect.type !== "DROP_SHADOW" || effect.visible === false) continue;
        const spread = (effect.radius ?? 0) + (effect.spread ?? 0);
        x1 = Math.min(x1, box.x + effect.offset.x - spread);
        y1 = Math.min(y1, box.y + effect.offset.y - spread);
        x2 = Math.max(x2, box.x + box.width + effect.offset.x + spread);
        y2 = Math.max(y2, box.y + box.height + effect.offset.y + spread);
      }
      if (this._children && this._p.clipsContent !== true) {
        for (const child of this._children) {
          if (child._p.visible === false) continue;
          const r = child.absoluteRenderBounds;
          x1 = Math.min(x1, r.x);
          y1 = Math.min(y1, r.y);
          x2 = Math.max(x2, r.x + r.width);
          y2 = Math.max(y2, r.y + r.height);
        }
      }
      // Observed in Figma: what a clipping ancestor hides is not part of the
      // render bounds.
      for (let a = this._parent; a && a.type !== "PAGE" && a.type !== "DOCUMENT"; a = a._parent) {
        if (a._p.clipsContent !== true) continue;
        const c = a.absoluteBoundingBox;
        x1 = Math.max(x1, c.x);
        y1 = Math.max(y1, c.y);
        x2 = Math.min(x2, c.x + c.width);
        y2 = Math.min(y2, c.y + c.height);
      }
      return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
    },
    get effectStyleId() {
      return this._p.effectStyleId ?? "";
    },
    get boundVariables() {
      const out = { ...(this._p.bound ?? {}) };
      for (const key of ["fills", "strokes"]) {
        const paints = this._p[key];
        if (Array.isArray(paints) && paints.some((p) => p.boundVariables?.color)) {
          out[key] = paints.filter((p) => p.boundVariables?.color).map((p) => p.boundVariables.color);
        }
      }
      const effects = (this._p.effects ?? []).flatMap((effect) => Object.values(effect.boundVariables ?? {}));
      if (effects.length) out.effects = effects;
      if (this.type === "TEXT" && this._rangeFills.length) {
        const aliases = this.getStyledTextSegments(["fills"]).flatMap((s) => s.fills.map((p) => p.boundVariables?.color).filter(Boolean));
        if (aliases.length) out.textRangeFills = aliases;
      }
      // Observed in Figma: text fields hold a list, one per differently bound range.
      for (const [key, alias] of Object.entries(this._p.textBound ?? {})) out[key] = [alias];
      return out;
    },
    setBoundVariable(field, variable) {
      if (!variable) {
        const bound = { ...(this._p.bound ?? {}) };
        delete bound[field];
        set(this, "bound", bound);
        return;
      }
      const v = variables.get(variable.id);
      if (!v) throw new Error(`in setBoundVariable: variable ${variable.id} not found`);
      if (v.resolvedType !== "FLOAT") throw new Error(`in setBoundVariable: field "${field}" needs a FLOAT variable, got ${v.resolvedType}`);
      if (!(field in this)) throw new Error(`in setBoundVariable: node does not have field "${field}"`);
      const value = resolveFor(v, this);
      if (field.startsWith("padding") || ["itemSpacing", "counterAxisSpacing", "gridColumnGap", "gridRowGap"].includes(field)) set(this, field, value);
      else if (field.endsWith("Radius")) set(this, field, value);
      set(this, "bound", { ...(this._p.bound ?? {}), [field]: { type: "VARIABLE_ALIAS", id: v.id } });
    },
    resize(width, height) {
      if (!(width >= 0.01) || !(height >= 0.01)) throw new Error("in resize: width and height must be >= 0.01");
      if (this.type === "TEXT") requireTextFonts(this, "resize");
      // Measured in Figma: only a side that gets another size stops hugging or filling.
      const other = (a, b) => Math.abs(a - b) > 0.001;
      const [wide, high] = [other(width, this.width), other(height, this.height)];
      if (this.type === "TEXT" && high) {
        // A text with a height of its own no longer follows its content sideways either.
        if (!wide) set(this, "w", this.width);
        if (this._p.sizingH === "HUG") set(this, "sizingH", "FIXED");
        set(this, "textAutoResize", "NONE");
      } else if (this.type === "TEXT" && wide && this._p.textAutoResize === "WIDTH_AND_HEIGHT") {
        set(this, "textAutoResize", "HEIGHT");
      }
      if (wide) {
        set(this, "w", width);
        set(this, "sizingH", "FIXED");
      }
      if (high) {
        set(this, "h", height);
        set(this, "sizingV", "FIXED");
      }
    },
    rescale(scale) {
      if (!(scale >= 0.01)) throw new Error("in rescale: scale must be >= 0.01");
      if (insideInstance(this)) throw new Error("in rescale: This property cannot be overridden in an instance");
      set(this, "w", this.width * scale);
      set(this, "h", this.height * scale);
      // Like the Scale tool: lines get thinner and thicker with the drawing.
      for (const key of ["strokeWeight", ...STROKE_SIDES]) if (typeof this._p[key] === "number") set(this, key, this._p[key] * scale);
      for (const child of this._children ?? []) {
        set(child, "x", child._p.x * scale);
        set(child, "y", child._p.y * scale);
        child.rescale(scale);
      }
    },
    async exportAsync(settings) {
      stats.lastExport = settings;
      if (options.exportImpl) return options.exportImpl(this, settings);
      if (settings?.format === "SVG") return new Uint8Array(Buffer.from(svgOf(this)));
      if (settings?.format === "PDF") return new Uint8Array(Buffer.from("%PDF-1.4 mock"));
      if (settings?.format === "JPG") return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      return pictureOf(this);
    },
    async setEffectStyleIdAsync(id) {
      const style = styles.get(id);
      if (!style) throw new Error(`in setEffectStyleIdAsync: style ${id} not found`);
      set(this, "effects", clone(style.effects));
      set(this, "effectStyleId", id);
    },
    clone() {
      const copy = created(onPage(cloneNode(this)));
      copy._freshClone = true;
      return copy;
    },
    // ---- prototype, Dev Mode and code
    get reactions() {
      return clone(this._p.reactions ?? []);
    },
    async setReactionsAsync(reactions) {
      for (const reaction of reactions) checkReaction(this, reaction);
      set(this, "reactions", clone(reactions));
    },
    async getDevResourcesAsync() {
      // Observed in Figma: some plans refuse this, with a string instead of an Error.
      if (options.devResources === false) throw "in getDevResourcesAsync: Request failed with status 403";
      return clone(this._p.devResources ?? []);
    },
    async addDevResourceAsync(url, name) {
      if (options.devResources === false) throw "in addDevResourceAsync: Request failed with status 403";
      this._p.devResources = [...(this._p.devResources ?? []), { url, name, nodeId: this.id }];
    },
    async getCSSAsync() {
      return cssOf(this);
    },
    get componentPropertyReferences() {
      return clone(this._p.propRefs ?? null);
    },
    set componentPropertyReferences(value) {
      if (insideInstance(this)) throw new Error("in set_componentPropertyReferences: Cannot set on a layer inside an instance");
      let owner = this._parent;
      while (owner && owner.type !== "COMPONENT") owner = owner._parent;
      if (!owner) throw new Error("in set_componentPropertyReferences: Can only set component property references on a symbol sublayer");
      const defs = (owner._parent?.type === "COMPONENT_SET" ? owner._parent : owner)._p.defs ?? {};
      for (const [field, name] of Object.entries(value ?? {})) {
        if (!defs[name]) throw new Error(`in set_componentPropertyReferences: Could not find a component property with name: '${name}'`);
        const type = { characters: "TEXT", visible: "BOOLEAN", mainComponent: "INSTANCE_SWAP" }[field];
        if (defs[name].type !== type) throw new Error(`in set_componentPropertyReferences: "${name}" is not a ${type} property`);
      }
      set(this, "propRefs", clone(value));
    },
    // ---- as a child of a grid
    get gridColumnSpan() {
      return this._p.columnSpan ?? 1;
    },
    set gridColumnSpan(value) {
      setSpan(this, "columnSpan", value);
    },
    get gridRowSpan() {
      return this._p.rowSpan ?? 1;
    },
    set gridRowSpan(value) {
      setSpan(this, "rowSpan", value);
    },
    get gridRowAnchorIndex() {
      return gridCell(this)?.row ?? -1;
    },
    get gridColumnAnchorIndex() {
      return gridCell(this)?.column ?? -1;
    },
    get constraints() {
      return clone(this._p.constraints ?? { horizontal: "MIN", vertical: "MIN" });
    },
    set constraints(value) {
      const allowed = ["MIN", "CENTER", "MAX", "STRETCH", "SCALE"];
      for (const axis of ["horizontal", "vertical"]) {
        if (!value || !allowed.includes(value[axis])) {
          throw new Error(`in set_constraints: Property "constraints" failed validation: Invalid enum value at .${axis}`);
        }
      }
      set(this, "constraints", { horizontal: value.horizontal, vertical: value.vertical });
    },
    get explicitVariableModes() {
      return clone(this._p.explicitModes ?? {});
    },
    get resolvedVariableModes() {
      const out = {};
      for (const collection of collections.values()) out[collection.id] = modeFor(this, collection.id);
      return out;
    },
    setExplicitVariableModeForCollection(collection, modeId) {
      const target = collections.get(collection?.id);
      if (!target) throw new Error("in setExplicitVariableModeForCollection: expected a VariableCollection");
      if (!target.modes.some((m) => m.modeId === modeId)) throw new Error(`in setExplicitVariableModeForCollection: no mode ${modeId} in "${target.name}"`);
      set(this, "explicitModes", { ...(this._p.explicitModes ?? {}), [target.id]: modeId });
      reresolve(this);
    },
    clearExplicitVariableModeForCollection(collection) {
      const target = collections.get(collection?.id);
      if (!target) throw new Error("in clearExplicitVariableModeForCollection: expected a VariableCollection");
      const next = { ...(this._p.explicitModes ?? {}) };
      delete next[target.id];
      set(this, "explicitModes", next);
      reresolve(this);
    },
    get annotations() {
      // As in Figma: a markdown note reads back with a plain `label` as well.
      return (this._p.annotations ?? []).map((a) => (a.labelMarkdown ? { ...clone(a), label: a.labelMarkdown.replace(/[*`_]/g, "") } : clone(a)));
    },
    set annotations(value) {
      if (!Array.isArray(value)) throw new Error('in set_annotations: Property "annotations" failed validation: Expected an array');
      value.forEach((a, index) => {
        if (a.label !== undefined && a.labelMarkdown !== undefined) {
          throw new Error(`in set_annotations: Property "annotations" failed validation: Only one of label or labelMarkdown should be given. at index ${index}`);
        }
        if (a.categoryId !== undefined && !annotationCategories.some((c) => c.id === a.categoryId)) {
          throw new Error(`in set_annotations: Invalid categoryId "${a.categoryId}" at index ${index}`);
        }
      });
      set(this, "annotations", clone(value));
    },
  }));

  const GeometryProto = Object.create(SceneProto);
  accessors(GeometryProto, ["strokeAlign"]);
  const strokeNumber = (value, where) => {
    if (typeof value !== "number" || !(value >= 0)) throw new Error(`in ${where}: Expected a number >= 0, received ${String(value)}`);
    return value;
  };
  Object.defineProperties(GeometryProto, Object.getOwnPropertyDescriptors({
    get strokeWeight() {
      const sides = STROKE_SIDES.map((side) => this._p[side] ?? this._p.strokeWeight);
      return sides.every((weight) => weight === sides[0]) ? sides[0] : mixed;
    },
    set strokeWeight(value) {
      // Only for test setup: real Figma has a mixed weight when the sides differ, and never takes one.
      if (value === mixed && replaying) return set(this, "strokeTopWeight", this._p.strokeWeight + 1);
      strokeNumber(value, "set_strokeWeight");
      for (const side of STROKE_SIDES) if (this._p[side] !== undefined) set(this, side, undefined);
      set(this, "strokeWeight", value);
    },
    get fills() {
      if (this.type === "TEXT" && this._rangeFills.length > 0) return mixed;
      return clone(this._p.fills);
    },
    set fills(value) {
      if (!Array.isArray(value)) throw new Error("in set_fills: Expected an array of paints");
      set(this, "fills", settle(this, "fills", value));
      this._filledAt = Date.now();
      set(this, "fillStyleId", "");
      if (this.type === "TEXT") this._rangeFills = [];
    },
    get strokes() {
      return clone(this._p.strokes);
    },
    set strokes(value) {
      if (!Array.isArray(value)) throw new Error("in set_strokes: Expected an array of paints");
      set(this, "strokes", settle(this, "strokes", value));
      set(this, "strokeStyleId", "");
    },
    get fillStyleId() {
      return this._p.fillStyleId ?? "";
    },
    get strokeStyleId() {
      return this._p.strokeStyleId ?? "";
    },
    async setFillStyleIdAsync(id) {
      const style = styles.get(id);
      if (!style || style.type !== "PAINT") throw new Error(`in setFillStyleIdAsync: paint style ${id} not found`);
      set(this, "fills", clone(style.paints));
      set(this, "fillStyleId", id);
    },
    async setStrokeStyleIdAsync(id) {
      const style = styles.get(id);
      if (!style || style.type !== "PAINT") throw new Error(`in setStrokeStyleIdAsync: paint style ${id} not found`);
      set(this, "strokes", clone(style.paints));
      set(this, "strokeStyleId", id);
    },
  }));

  /** Rectangles and frames can have another weight on each side. */
  const SideStrokesMixin = {};
  for (const side of STROKE_SIDES) {
    Object.defineProperty(SideStrokesMixin, side, {
      configurable: true,
      enumerable: true,
      get() {
        return this._p[side] ?? this._p.strokeWeight;
      },
      set(value) {
        set(this, side, strokeNumber(value, `set_${side}`));
      },
    });
  }

  const CornerMixin = {};
  accessors(CornerMixin, ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"]);
  Object.defineProperties(CornerMixin, Object.getOwnPropertyDescriptors({
    get cornerRadius() {
      const r = [this._p.topLeftRadius, this._p.topRightRadius, this._p.bottomRightRadius, this._p.bottomLeftRadius];
      return r.every((v) => v === r[0]) ? r[0] : mixed;
    },
    set cornerRadius(value) {
      for (const key of ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"]) set(this, key, value);
    },
  }));

  const FrameProto = Object.create(GeometryProto);
  Object.defineProperties(FrameProto, Object.getOwnPropertyDescriptors(ChildrenMixin));
  Object.defineProperties(FrameProto, Object.getOwnPropertyDescriptors(CornerMixin));
  Object.defineProperties(FrameProto, Object.getOwnPropertyDescriptors(SideStrokesMixin));
  accessors(FrameProto, [
    "layoutWrap",
    "itemSpacing",
    "counterAxisSpacing",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "primaryAxisAlignItems",
    "counterAxisAlignItems",
    "clipsContent",
    "gridColumnGap",
    "gridRowGap",
    "gridItemsPositioning",
    "gridAutoTracks",
  ]);
  Object.defineProperties(FrameProto, Object.getOwnPropertyDescriptors({
    get layoutMode() {
      return this._p.layoutMode;
    },
    set layoutMode(value) {
      if (!["NONE", "HORIZONTAL", "VERTICAL", "GRID"].includes(value)) throw new Error(`in set_layoutMode: invalid value ${value}`);
      const before = this._p.layoutMode;
      if (before === value) return;
      // Measure while the old layout still applies.
      const size = { h: this.width, v: this.height };
      set(this, "layoutMode", value);
      if (value === "NONE") {
        set(this, "w", size.h);
        set(this, "h", size.v);
        if (this._p.sizingH === "HUG") set(this, "sizingH", "FIXED");
        if (this._p.sizingV === "HUG") set(this, "sizingV", "FIXED");
      } else if (value === "GRID") {
        // Found in Figma: a grid starts with both axes fixed, whatever they were.
        for (const [axis, side] of [["sizingH", "w"], ["sizingV", "h"]]) {
          if (this._p[axis] !== "HUG") continue;
          set(this, side, axis === "sizingH" ? size.h : size.v);
          set(this, axis, "FIXED");
        }
      } else if (before === "GRID" && value === "VERTICAL") {
        // Found in Figma: the axes trade places.
        const [h, v] = [this._p.sizingH, this._p.sizingV];
        set(this, "sizingH", v);
        set(this, "sizingV", h);
        set(this, "h", size.v);
      } else if (before === "NONE") {
        // Turning on auto layout makes the primary axis hug, the counter axis stays fixed.
        set(this, value === "HORIZONTAL" ? "sizingH" : "sizingV", "HUG");
      }
    },
    get gridColumnSizes() {
      return this._p.gridColumns;
    },
    get gridRowSizes() {
      return Array.from({ length: gridRowCount(this) }, (_, i) => (this._p.gridRows[i] ??= { type: "FLEX" }));
    },
    get gridColumnCount() {
      return this._p.gridColumns.length;
    },
    set gridColumnCount(count) {
      set(this, "gridColumns", Array.from({ length: count }, (_, i) => this._p.gridColumns[i] ?? { type: "FLEX" }));
    },
    get gridRowCount() {
      return gridRowCount(this);
    },
    set gridRowCount(count) {
      if (this._p.gridAutoTracks === "ROWS") throw new Error("in set_gridRowCount: rows are managed automatically");
      set(this, "gridRows", Array.from({ length: count }, (_, i) => this._p.gridRows[i] ?? { type: "FLEX" }));
    },
    appendChildAt(child, row, column) {
      if (this._p.layoutMode !== "GRID") throw new Error("in appendChildAt: This node is not a grid");
      if (this._p.gridItemsPositioning !== "MANUAL") throw new Error("in appendChildAt: Cannot place children in a grid whose items flow");
      if (row >= gridRowCount(this) || column >= this._p.gridColumns.length) throw new Error("in appendChildAt: Cell is outside the grid");
      if (gridCells(this).some((c) => covers(c, row, column))) throw new Error("in appendChildAt: Cell is already occupied");
      set(child, "cell", { row, column });
      this.appendChild(child);
    },
    get devStatus() {
      return clone(this._p.devStatus ?? null);
    },
    set devStatus(value) {
      if (this._parent?.type !== "PAGE" && this._parent?.type !== "SECTION") throw new Error("in set_devStatus: Can only set devStatus on top level nodes or nodes in a section");
      set(this, "devStatus", clone(value));
      // Found in Figma: this ends the undo step, with everything done before it.
      commitUndo();
    },
    get primaryAxisSizingMode() {
      return this._p[this._p.layoutMode === "HORIZONTAL" ? "sizingH" : "sizingV"] === "HUG" ? "AUTO" : "FIXED";
    },
    set primaryAxisSizingMode(value) {
      set(this, this._p.layoutMode === "HORIZONTAL" ? "sizingH" : "sizingV", value === "AUTO" ? "HUG" : "FIXED");
    },
    get counterAxisSizingMode() {
      return this._p[this._p.layoutMode === "HORIZONTAL" ? "sizingV" : "sizingH"] === "HUG" ? "AUTO" : "FIXED";
    },
    set counterAxisSizingMode(value) {
      set(this, this._p.layoutMode === "HORIZONTAL" ? "sizingV" : "sizingH", value === "AUTO" ? "HUG" : "FIXED");
    },
  }));

  const RectProto = Object.create(GeometryProto);
  Object.defineProperties(RectProto, Object.getOwnPropertyDescriptors(CornerMixin));
  Object.defineProperties(RectProto, Object.getOwnPropertyDescriptors(SideStrokesMixin));
  const EllipseProto = Object.create(GeometryProto);
  const VectorProto = Object.create(GeometryProto);
  Object.defineProperty(VectorProto, "vectorPaths", {
    get() { return clone(this._p.vectorPaths ?? []); },
    set(paths) {
      for (const { data } of paths) if (!/^M [\d.]+ [\d.]+( L [\d.]+ [\d.]+)+ Z$/.test(data)) throw new Error("in set_vectorPaths: Failed to convert path. Invalid command at " + data);
      set(this, "vectorPaths", clone(paths));
      const points = paths.flatMap(({ data }) => [...data.matchAll(/([\d.]+) ([\d.]+)/g)]);
      set(this, "w", Math.max(...points.map(([, x]) => Number(x))));
      set(this, "h", Math.max(...points.map(([, , y]) => Number(y))));
    },
  });
  // A group has no paints or strokes of its own.
  const GroupProto = Object.create(SceneProto);
  Object.defineProperties(GroupProto, Object.getOwnPropertyDescriptors(ChildrenMixin));

  // Components
  const ComponentProto = Object.create(FrameProto);
  Object.defineProperties(ComponentProto, Object.getOwnPropertyDescriptors({
    get key() {
      return this._p.key;
    },
    get remote() {
      return this._p.remote === true;
    },
    get description() {
      return this._p.description ?? "";
    },
    set description(value) {
      set(this, "description", value);
    },
    get variantProperties() {
      return this._parent?.type === "COMPONENT_SET" ? parseVariantName(this._p.name) : null;
    },
    async getPublishStatusAsync() {
      return this._p.publishStatus ?? "UNPUBLISHED";
    },
    get componentPropertyDefinitions() {
      if (this._parent?.type === "COMPONENT_SET") {
        throw new Error("in get_componentPropertyDefinitions: Can only get definitions of a component set or non-variant component");
      }
      return clone(this._p.defs ?? {});
    },
    addComponentProperty(name, type, defaultValue, extra) {
      const fullName = type === "VARIANT" ? name : `${name}#${counter++}:0`;
      const owner = this._parent?.type === "COMPONENT_SET" ? this._parent : this;
      set(owner, "defs", { ...(owner._p.defs ?? {}), [fullName]: { type, defaultValue, ...(extra ?? {}) } });
      // Found in Figma: this ends the undo step, as with devStatus.
      commitUndo();
      return fullName;
    },
    createInstance() {
      return createInstanceOf(this);
    },
    async getInstancesAsync() {
      return root.findAll((node) => node.type === "INSTANCE" && node._p.main === this);
    },
  }));

  const ComponentSetProto = Object.create(FrameProto);
  Object.defineProperties(ComponentSetProto, Object.getOwnPropertyDescriptors({
    get key() {
      return this._p.key;
    },
    get remote() {
      return this._p.remote === true;
    },
    get description() {
      return this._p.description ?? "";
    },
    set description(value) {
      set(this, "description", value);
    },
    addComponentProperty(name, type, defaultValue, extra) {
      if (type === "VARIANT") throw new Error("in addComponentProperty: variant properties come from variant names");
      const fullName = `${name}#${counter++}:0`;
      set(this, "defs", { ...(this._p.defs ?? {}), [fullName]: { type, defaultValue, ...(extra ?? {}) } });
      commitUndo();
      return fullName;
    },
    get defaultVariant() {
      return this._children[0];
    },
    async getPublishStatusAsync() {
      return this._p.publishStatus ?? "UNPUBLISHED";
    },
    get componentPropertyDefinitions() {
      const defs = clone(this._p.defs ?? {});
      const variantNames = this._children.map((c) => parseVariantName(c._p.name));
      for (const prop of Object.keys(variantNames[0] ?? {})) {
        const options = [...new Set(variantNames.map((v) => v[prop]))];
        defs[prop] = { type: "VARIANT", defaultValue: variantNames[0][prop], variantOptions: options };
      }
      return defs;
    },
  }));

  const InstanceProto = Object.create(FrameProto);
  Object.defineProperties(InstanceProto, Object.getOwnPropertyDescriptors({
    get overrides() {
      return [this, ...this.findAll()].filter((node) => node._paintOverrides).map((node) => ({
        id: node.id, overriddenFields: Object.keys(node._paintOverrides),
      }));
    },
    async getMainComponentAsync() {
      return this._p.main;
    },
    get componentProperties() {
      const main = this._p.main;
      const owner = main._parent?.type === "COMPONENT_SET" ? main._parent : main;
      const out = {};
      for (const [name, def] of Object.entries(owner._p.defs ?? {})) {
        out[name] = { type: def.type, value: this._p.propValues?.[name] ?? def.defaultValue };
      }
      if (main._parent?.type === "COMPONENT_SET") {
        for (const [prop, value] of Object.entries(parseVariantName(main._p.name))) out[prop] = { type: "VARIANT", value };
      }
      return out;
    },
    setProperties(props) {
      const main = this._p.main;
      const set_ = main._parent?.type === "COMPONENT_SET" ? main._parent : null;
      const owner = set_ ?? main;
      const defs = owner._p.defs ?? {};
      let variant = set_ ? parseVariantName(main._p.name) : null;
      const values = { ...(this._p.propValues ?? {}) };
      for (const [key, value] of Object.entries(props)) {
        if (variant && key in variant) {
          variant = { ...variant, [key]: value };
        } else if (key in defs) {
          values[key] = value;
        } else {
          throw new Error(`in setProperties: Could not find a component property with name: '${key}'`);
        }
      }
      if (variant) {
        const match = set_._children.find((c) => {
          const v = parseVariantName(c._p.name);
          return Object.keys(variant).every((k) => v[k] === variant[k]);
        });
        if (!match) throw new Error(`in setProperties: Unable to find a variant with those property values: ${JSON.stringify(variant)}`);
        if (match !== main) switchMain(this, match);
      }
      set(this, "propValues", values);
      for (const [key, value] of Object.entries(props)) {
        for (const layer of this.findAll((n) => Object.values(n._p.propRefs ?? {}).includes(key))) {
          if (layer._p.propRefs.characters === key) layer.characters = value;
          if (layer._p.propRefs.visible === key) layer.visible = value;
        }
      }
    },
    swapComponent(component) {
      if (component?.type !== "COMPONENT") throw new Error("in swapComponent: Expected a component");
      switchMain(this, component);
      set(this, "propValues", {});
    },
  }));

  /** Shows another component; texts that were changed carry over to layers with the same name. */
  function switchMain(instance, main) {
    const before = { main: instance._p.main, children: instance._children, w: instance._p.w, h: instance._p.h };
    const original = (name) => before.main.findOne((n) => n.type === "TEXT" && n._p.name === name)?._p.characters;
    const changed = instance.findAll((n) => n.type === "TEXT" && original(n._p.name) !== undefined && original(n._p.name) !== n._p.characters);
    const fresh = cloneNode(main, "I" + instance.id);
    nodes.delete(fresh.id);
    for (const child of before.children) markRemoved(child, true);
    instance._children = fresh._children;
    for (const child of instance._children) child._parent = instance;
    Object.assign(instance._p, { main, w: main._p.w, h: main._p.h });
    record(() => {
      for (const child of instance._children) markRemoved(child, true);
      instance._children = before.children;
      for (const child of before.children) markRemoved(child, false);
      Object.assign(instance._p, { main: before.main, w: before.w, h: before.h });
    });
    for (const old of changed) {
      const target = instance.findOne((n) => n.type === "TEXT" && n._p.name === old._p.name);
      if (target) {
        target._p.characters = old._p.characters;
        target._charFonts = Array.from(old._p.characters, () => clone(target._charFonts[0] ?? target._p.fontName));
      }
    }
  }

  const caseAt = (node, i) => node._rangeCases.findLast((r) => r.start <= i && r.end > i)?.value ?? node._p.textCase;
  const textCase = (value, where) => {
    if (!TEXT_CASES.includes(value)) throw new Error(`in ${where}: Invalid enum value. Expected ${TEXT_CASES.join(" | ")}, received ${String(value)}`);
    return value;
  };
  function setCaseRanges(node, ranges) {
    const old = node._rangeCases;
    node._rangeCases = ranges;
    record(() => {
      node._rangeCases = old;
    });
  }

  const TextProto = Object.create(GeometryProto);
  Object.defineProperties(TextProto, Object.getOwnPropertyDescriptors({
    get characters() {
      return this._p.characters;
    },
    set characters(value) {
      requireTextFonts(this, "set_characters");
      const first = this._charFonts[0] ?? this._p.fontName;
      set(this, "characters", String(value));
      const old = this._charFonts;
      this._charFonts = Array.from(String(value), () => clone(first));
      record(() => {
        this._charFonts = old;
      });
      // New text takes the style of the first letter, its case included.
      if (this._rangeCases.length) this.textCase = caseAt(this, 0);
      // Observed in Figma: the text of an instance and its text property are one thing.
      const property = this._p.propRefs?.characters;
      if (property) {
        let up = this._parent;
        while (up && up.type !== "INSTANCE") up = up._parent;
        if (up) set(up, "propValues", { ...(up._p.propValues ?? {}), [property]: String(value) });
      }
    },
    getStyledTextSegments(fields, start = 0, end = this._p.characters.length) {
      const at = (i) => ({
        fontName: clone(this._charFonts[i] ?? this._p.fontName),
        fontSize: this._rangeSizes.findLast((r) => r.start <= i && r.end > i)?.size ?? this._p.fontSize,
        lineHeight: clone(this._p.lineHeight),
        paragraphSpacing: this._p.paragraphSpacing ?? 0,
        fills: clone(this._rangeFills.findLast((r) => r.start <= i && r.end > i)?.paints ?? this._p.fills),
        textDecoration: this._p.textDecoration,
        textCase: caseAt(this, i),
        textStyleId: this.textStyleId,
        fillStyleId: this.fillStyleId,
        boundVariables: clone(this._p.textBound ?? {}),
      });
      const out = [];
      for (let i = start; i < end; i++) {
        const all = at(i);
        const own = Object.fromEntries(fields.map((field) => [field, all[field]]));
        const last = out.at(-1);
        const { characters: _c, start: _s, end: _e, ...previous } = last ?? {};
        if (last && JSON.stringify(previous) === JSON.stringify(own)) {
          last.characters += this._p.characters[i];
          last.end = i + 1;
        } else out.push({ characters: this._p.characters[i], start: i, end: i + 1, ...own });
      }
      return out;
    },
    setRangeBoundVariable(start, end, field, variable) {
      requireTextFonts(this, "setRangeBoundVariable");
      set(this, "textBound", { ...(this._p.textBound ?? {}), [field]: { type: "VARIABLE_ALIAS", id: variable.id } });
    },
    get fontName() {
      const keys = new Set(this._charFonts.map(fontKey));
      if (keys.size > 1) return mixed;
      return clone(this._charFonts[0] ?? this._p.fontName);
    },
    set fontName(font) {
      requireFont(font, "set_fontName");
      set(this, "fontName", clone(font));
      const old = this._charFonts;
      this._charFonts = this._charFonts.map(() => clone(font));
      record(() => {
        this._charFonts = old;
      });
    },
    get fontSize() {
      if (!this._rangeSizes?.length) return this._p.fontSize;
      const sizes = new Set(this.getStyledTextSegments(["fontSize"]).map((part) => part.fontSize));
      return sizes.size > 1 ? mixed : [...sizes][0] ?? this._p.fontSize;
    },
    set fontSize(value) {
      requireTextFonts(this, "set_fontSize");
      set(this, "fontSize", value);
    },
    get lineHeight() {
      return clone(this._p.lineHeight);
    },
    set lineHeight(value) {
      requireTextFonts(this, "set_lineHeight");
      set(this, "lineHeight", clone(value));
    },
    get paragraphSpacing() {
      return this._p.paragraphSpacing ?? 0;
    },
    set paragraphSpacing(value) {
      requireTextFonts(this, "set_paragraphSpacing");
      set(this, "paragraphSpacing", value);
    },
    get letterSpacing() {
      return clone(this._p.letterSpacing);
    },
    set letterSpacing(value) {
      requireTextFonts(this, "set_letterSpacing");
      set(this, "letterSpacing", clone(value));
    },
    get textDecoration() {
      return this._p.textDecoration;
    },
    set textDecoration(value) {
      requireTextFonts(this, "set_textDecoration");
      set(this, "textDecoration", value);
    },
    get textCase() {
      const cases = new Set(Array.from(this._p.characters, (_, i) => caseAt(this, i)));
      return cases.size > 1 ? mixed : cases.size ? [...cases][0] : this._p.textCase;
    },
    set textCase(value) {
      requireTextFonts(this, "set_textCase");
      setCaseRanges(this, []);
      set(this, "textCase", textCase(value, "set_textCase"));
    },
    getRangeTextCase(start, end) {
      const cases = new Set(Array.from({ length: end - start }, (_, i) => caseAt(this, start + i)));
      return cases.size > 1 ? mixed : [...cases][0];
    },
    setRangeTextCase(start, end, value) {
      requireTextFonts(this, "setRangeTextCase");
      setCaseRanges(this, [...this._rangeCases, { start, end, value: textCase(value, "setRangeTextCase") }]);
    },
    get textAlignHorizontal() {
      return this._p.textAlignHorizontal;
    },
    set textAlignHorizontal(value) {
      set(this, "textAlignHorizontal", value);
    },
    get textAutoResize() {
      return this._p.textAutoResize;
    },
    set textAutoResize(value) {
      requireTextFonts(this, "set_textAutoResize");
      if (value === "WIDTH_AND_HEIGHT") {
        set(this, "sizingH", "HUG");
        set(this, "sizingV", "HUG");
      } else if (value === "HEIGHT") {
        if (this._p.sizingH === "HUG") set(this, "sizingH", "FIXED");
        set(this, "sizingV", "HUG");
        set(this, "w", this.width);
      } else if (value === "NONE") {
        if (this._p.sizingH === "HUG") set(this, "sizingH", "FIXED");
        if (this._p.sizingV === "HUG") set(this, "sizingV", "FIXED");
        set(this, "w", this.width);
        set(this, "h", this.height);
      }
      set(this, "textAutoResize", value);
    },
    get textStyleId() {
      return this._p.textStyleId ?? "";
    },
    async setTextStyleIdAsync(id) {
      const style = styles.get(id);
      if (!style || style.type !== "TEXT") throw new Error(`in setTextStyleIdAsync: text style ${id} not found`);
      requireFont(style.fontName, "setTextStyleIdAsync");
      this.fontName = style.fontName;
      set(this, "fontSize", style.fontSize);
      set(this, "lineHeight", clone(style.lineHeight));
      set(this, "letterSpacing", clone(style.letterSpacing));
      this.textCase = style.textCase;
      set(this, "textStyleId", id);
    },
    get hasMissingFont() {
      return this._charFonts.some((font) => !availableFonts.has(fontKey(font))) || !availableFonts.has(fontKey(this._p.fontName));
    },
    getRangeAllFontNames(start, end) {
      const fonts = this._charFonts.slice(start, end);
      const list = fonts.length > 0 ? fonts : [this._p.fontName];
      const seen = new Map(list.map((f) => [fontKey(f), clone(f)]));
      return [...seen.values()];
    },
    setRangeFontName(start, end, font) {
      requireFont(font, "setRangeFontName");
      const old = this._charFonts;
      this._charFonts = this._charFonts.map((f, i) => (i >= start && i < end ? clone(font) : f));
      record(() => {
        this._charFonts = old;
      });
    },
    setRangeFills(start, end, paints) {
      const old = this._rangeFills;
      this._rangeFills = [...this._rangeFills, { start, end, paints: clone(paints) }];
      record(() => {
        this._rangeFills = old;
      });
    },
    setRangeFontSize(start, end, size) {
      requireTextFonts(this, "setRangeFontSize");
      const old = this._rangeSizes;
      this._rangeSizes = [...this._rangeSizes, { start, end, size }];
      record(() => {
        this._rangeSizes = old;
      });
    },
    setRangeTextDecoration(start, end, decoration) {
      requireTextFonts(this, "setRangeTextDecoration");
    },
    getRangeFills(start, end) {
      const range = this._rangeFills.find((r) => r.start <= start && r.end >= end);
      return clone(range ? range.paints : this._p.fills);
    },
  }));

  function requireTextFonts(node, where) {
    const fonts = node._charFonts.length > 0 ? node._charFonts : [node._p.fontName];
    for (const font of fonts) requireFont(font, where);
  }

  const PageProto = Object.create(BaseProto);
  Object.defineProperties(PageProto, Object.getOwnPropertyDescriptors(ChildrenMixin));
  Object.defineProperties(PageProto, Object.getOwnPropertyDescriptors({
    get selection() {
      return this._selection.filter((n) => !n._removed);
    },
    set selection(value) {
      this._selection = [...value];
    },
    async loadAsync() {},
    async exportAsync(settings) {
      stats.lastExport = settings;
      return new Uint8Array(PNG_1X1);
    },
    get flowStartingPoints() {
      return clone(this._p.flowStartingPoints ?? []);
    },
    set flowStartingPoints(value) {
      for (const { nodeId } of value) if (nodes.get(nodeId)?._parent !== this) throw new Error("in set_flowStartingPoints: Expected top level nodes");
      set(this, "flowStartingPoints", clone(value));
    },
    on(event, callback) {
      ((this._listeners ??= {})[event] ??= []).push(callback);
    },
    off(event, callback) {
      if (this._listeners?.[event]) this._listeners[event] = this._listeners[event].filter((cb) => cb !== callback);
    },
  }));

  const DocumentProto = Object.create(BaseProto);
  Object.defineProperties(DocumentProto, Object.getOwnPropertyDescriptors(ChildrenMixin));

  function makeNode(proto, type, props = {}) {
    const node = Object.create(proto);
    node.id = props.id ?? newId();
    node.type = type;
    node._parent = null;
    node._removed = false;
    node._p = {
      name: props.name ?? type.charAt(0) + type.slice(1).toLowerCase(),
      visible: true,
      locked: false,
      opacity: 1,
      rotation: 0,
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      sizingH: "FIXED",
      sizingV: "FIXED",
      layoutPositioning: "AUTO",
      layoutGrow: 0,
      effects: [],
      bound: {},
    };
    nodes.set(node.id, node);
    return node;
  }

  function initGeometry(node, fills) {
    Object.assign(node._p, { fills, strokes: [], strokeWeight: 1, strokeAlign: "INSIDE", fillStyleId: "", strokeStyleId: "" });
  }
  function initCorners(node) {
    Object.assign(node._p, { topLeftRadius: 0, topRightRadius: 0, bottomRightRadius: 0, bottomLeftRadius: 0 });
  }
  function initFrame(node) {
    initGeometry(node, [SOLID(1, 1, 1)]);
    initCorners(node);
    Object.assign(node._p, {
      layoutMode: "NONE",
      layoutWrap: "NO_WRAP",
      itemSpacing: 0,
      counterAxisSpacing: 0,
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      primaryAxisAlignItems: "MIN",
      counterAxisAlignItems: "MIN",
      clipsContent: true,
      gridColumnGap: 0,
      gridRowGap: 0,
      gridItemsPositioning: "MANUAL",
      gridAutoTracks: "NONE",
      gridColumns: [{ type: "FLEX" }, { type: "FLEX" }],
      gridRows: [{ type: "FLEX" }, { type: "FLEX" }],
    });
  }

  function created(node) {
    record(() => {
      const parent = node._parent;
      if (parent) parent._children.splice(parent._children.indexOf(node), 1);
      node._parent = null;
      markRemoved(node, true);
    });
    return node;
  }

  function onPage(node) {
    figma.currentPage._children.push(node);
    node._parent = figma.currentPage;
    return node;
  }

  function createFrame() {
    const node = makeNode(FrameProto, "FRAME", { name: "Frame" });
    node._children = [];
    initFrame(node);
    return created(onPage(node));
  }

  function createText() {
    const node = makeNode(TextProto, "TEXT", { name: "Text" });
    initGeometry(node, [SOLID(0, 0, 0)]);
    Object.assign(node._p, {
      characters: "",
      fontName: { family: "Inter", style: "Regular" },
      fontSize: 12,
      lineHeight: { unit: "AUTO" },
      letterSpacing: { unit: "PERCENT", value: 0 },
      textAlignHorizontal: "LEFT",
      textAutoResize: "WIDTH_AND_HEIGHT",
      textDecoration: "NONE",
      textCase: "ORIGINAL",
      textStyleId: "",
      sizingH: "HUG",
      sizingV: "HUG",
    });
    node._charFonts = [];
    node._rangeFills = [];
    node._rangeSizes = [];
    node._rangeCases = [];
    return created(onPage(node));
  }

  function createShape(proto, type, name) {
    const node = makeNode(proto, type, { name });
    initGeometry(node, [SOLID(0.85, 0.85, 0.85)]);
    if (proto === RectProto) initCorners(node);
    return created(onPage(node));
  }

  function createComponent() {
    const node = makeNode(ComponentProto, "COMPONENT", { name: "Component" });
    node._children = [];
    initFrame(node);
    node._p.key = newKey();
    node._p.defs = {};
    return created(onPage(node));
  }

  function cloneNode(source, idPrefix) {
    const proto = Object.getPrototypeOf(source);
    const copy = makeNode(proto, source.type, { id: idPrefix ? `${idPrefix};${source.id}` : undefined });
    copy._p = structuredClone({ ...source._p, main: undefined });
    if (source._p.main) copy._p.main = source._p.main;
    if (source.type === "COMPONENT" && !idPrefix) copy._p.key = newKey();
    if (source.type === "TEXT") {
      copy._charFonts = clone(source._charFonts);
      copy._rangeFills = clone(source._rangeFills);
      copy._rangeSizes = clone(source._rangeSizes);
      copy._rangeCases = clone(source._rangeCases);
    }
    if (source._children) {
      copy._children = [];
      for (const child of source._children) {
        const childCopy = cloneNode(child, idPrefix);
        childCopy._parent = copy;
        copy._children.push(childCopy);
      }
    }
    return copy;
  }

  function createInstanceOf(component) {
    const instance = makeNode(InstanceProto, "INSTANCE", { name: component._p.name });
    const id = instance.id;
    nodes.delete(id);
    const copy = cloneNode(component, "I" + id);
    nodes.delete(copy.id);
    instance._children = copy._children;
    for (const child of instance._children) child._parent = instance;
    instance._p = structuredClone({ ...component._p, key: undefined, defs: undefined, main: undefined });
    instance._p.main = component;
    instance._p.propValues = {};
    instance._p.x = 0;
    instance._p.y = 0;
    instance.id = id;
    nodes.set(id, instance);
    return created(onPage(instance));
  }

  function parseVariantName(name) {
    const out = {};
    for (const part of String(name).split(",")) {
      const [k, v] = part.split("=").map((s) => s && s.trim());
      if (k && v !== undefined) out[k] = v;
    }
    return out;
  }

  function combineAsVariants(components, parent) {
    const node = makeNode(ComponentSetProto, "COMPONENT_SET", { name: "Component Set" });
    node._children = [];
    initFrame(node);
    node._p.key = newKey();
    node._p.defs = {};
    created(node);
    parent.appendChild(node);
    for (const component of components) node.appendChild(component);
    return node;
  }

  function createComponentFromNode(source) {
    if (!["FRAME", "GROUP"].includes(source.type)) throw new Error(`in createComponentFromNode: Cannot create a component from a ${source.type}`);
    if (insideInstance(source)) throw new Error("in createComponentFromNode: Cannot create a component from a node inside an instance");
    const parent = source._parent;
    const index = parent._children.indexOf(source);
    const node = makeNode(ComponentProto, "COMPONENT", { name: source._p.name });
    node._children = [];
    initFrame(node);
    Object.assign(node._p, structuredClone(source._p), { key: newKey(), defs: {} });
    created(node);
    parent.insertChild(index, node);
    for (const child of [...source._children]) node.appendChild(child);
    source.remove();
    return node;
  }

  // ------------------------------------------------------------- prototype
  /** The combinations real Figma was seen to refuse. It rejects with a string, not an Error. */
  function checkReaction(node, { trigger, actions }) {
    const refuse = (why) => {
      throw `in setReactionsAsync: ${why}`;
    };
    const top = (n) => {
      let current = n;
      while (current._parent && current._parent.type !== "PAGE") current = current._parent;
      return current;
    };
    if (trigger.type === "ON_DRAG") refuse("Invalid trigger ON_DRAG");
    for (const action of actions) {
      if (action.type === "BACK" && trigger.type !== "ON_CLICK") refuse("Invalid action BACK for this trigger");
      if (action.type !== "NODE") continue;
      const target = nodes.get(action.destinationId);
      if (!target) refuse("Destination does not exist");
      if (["NAVIGATE", "OVERLAY", "SWAP"].includes(action.navigation)) {
        if (target._parent.type !== "PAGE") refuse("Reaction destination must be a top level frame");
        if (top(node) === target) refuse("Reaction destination cannot be the frame of its source");
      }
      if (action.navigation === "SCROLL_TO" && top(target)._p.overflowDirection === undefined) refuse("Destination is not in a scrolling frame");
      if (action.navigation === "OVERLAY" && ["PUSH", "SLIDE_IN", "SLIDE_OUT", "SMART_ANIMATE"].includes(action.transition?.type)) refuse("Invalid transition for an overlay");
    }
  }

  // ------------------------------------------------------- CSS and SVG
  const hexOf = ({ r, g, b }) => "#" + [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
  function cssPaint(paint) {
    const variable = paint.boundVariables?.color && variables.get(paint.boundVariables.color.id);
    if (!variable) return hexOf(paint.color);
    return variable.codeSyntax.WEB ?? `var(--${variable.name.replace(/[^\w]+/g, "-")}, ${hexOf(paint.color)})`;
  }
  function cssOf(node) {
    const out = {};
    const p = node._p;
    if (isAutoLayout(node)) {
      out.display = p.layoutMode === "GRID" ? "inline-grid" : "inline-flex";
      if (p.layoutMode === "VERTICAL") out["flex-direction"] = "column";
      if (p.paddingTop || p.paddingLeft) out.padding = `${p.paddingTop}px ${p.paddingLeft}px`;
      if (p.itemSpacing) out.gap = `${p.itemSpacing}px`;
    } else {
      out.width = `${node.width}px`;
      out.height = `${node.height}px`;
    }
    const fill = (p.fills ?? []).find((paint) => paint.type === "SOLID" && paint.visible !== false);
    if (fill) out[node.type === "TEXT" ? "color" : "background"] = cssPaint(fill);
    if (node.type === "TEXT") {
      out["font-family"] = p.fontName.family;
      out["font-size"] = `${p.fontSize}px`;
    }
    return out;
  }
  function svgOf(node) {
    const shapes = [];
    const visit = (n) => {
      const color = (paints) => (paints?.[0]?.type === "SOLID" ? hexOf(paints[0].color) : "none");
      if (!n._children) shapes.push(`<path d="M0 0H${n.width}V${n.height}Z" fill="${color(n._p.fills)}"${n._p.strokes?.length ? ` stroke="${color(n._p.strokes)}"` : ""}/>`);
      for (const child of n._children ?? []) visit(child);
    };
    visit(node);
    return `<svg width="${node.width}" height="${node.height}" viewBox="0 0 ${node.width} ${node.height}" fill="none" xmlns="http://www.w3.org/2000/svg">\n${shapes.join("\n")}\n</svg>\n`;
  }

  // ------------------------------------------------------------------ grid
  /**
   * Cells of a grid's children. Items flow row by row, or sit where appendChildAt put
   * them. As seen in Figma, a flowing item whose span does not fit is not moved on.
   */
  function gridCells(grid) {
    const kids = flowChildren(grid);
    const size = (c) => ({ wide: c._p.columnSpan ?? 1, tall: c._p.rowSpan ?? 1 });
    if (grid._p.gridItemsPositioning === "MANUAL") {
      return kids.map((child, i) => ({ child, ...(child._p.cell ?? { row: Math.floor(i / grid._p.gridColumns.length), column: i % grid._p.gridColumns.length }), ...size(child) }));
    }
    const out = [];
    let row = 0;
    let column = 0;
    for (const child of kids) {
      const { wide, tall } = size(child);
      while (column >= grid._p.gridColumns.length || out.some((c) => covers(c, row, column))) {
        column++;
        if (column >= grid._p.gridColumns.length) {
          column = 0;
          row++;
        }
      }
      out.push({ child, row, column, wide, tall });
      column += wide;
    }
    return out;
  }
  const covers = (cell, row, column) => row >= cell.row && row < cell.row + cell.tall && column >= cell.column && column < cell.column + cell.wide;
  const gridCell = (node) => (node._parent?._p.layoutMode === "GRID" ? gridCells(node._parent).find((c) => c.child === node) : undefined);
  function gridRowCount(grid) {
    if (grid._p.gridAutoTracks !== "ROWS") return grid._p.gridRows.length;
    return Math.max(1, ...gridCells(grid).map((c) => c.row + c.tall));
  }
  function setSpan(node, key, value) {
    const grid = node._parent;
    const where = `in set_grid${key === "columnSpan" ? "Column" : "Row"}Span`;
    if (grid?._p.layoutMode !== "GRID") throw new Error(`${where}: Node is not a child of a grid`);
    const cell = gridCell(node);
    const next = { ...cell, [key === "columnSpan" ? "wide" : "tall"]: value };
    if (next.column + next.wide > grid._p.gridColumns.length) throw new Error(`${where}: Span goes past the last column`);
    if (next.row + next.tall > gridRowCount(grid)) throw new Error(`${where}: Span goes past the last row`);
    for (const other of gridCells(grid)) {
      if (other.child === node) continue;
      for (let r = next.row; r < next.row + next.tall; r++) for (let c = next.column; c < next.column + next.wide; c++) if (covers(other, r, c)) throw new Error(`${where}: Cells are already occupied`);
    }
    set(node, key, value);
  }
  function gridTracks(grid, axis, guard) {
    const cells = gridCells(grid);
    const tracks = axis === "h" ? grid._p.gridColumns : Array.from({ length: gridRowCount(grid) }, (_, i) => grid._p.gridRows[i] ?? { type: "FLEX" });
    const gap = axis === "h" ? grid._p.gridColumnGap : grid._p.gridRowGap;
    const hugs = (axis === "h" ? grid._p.sizingH : grid._p.sizingV) === "HUG";
    const [start, span] = axis === "h" ? ["column", "wide"] : ["row", "tall"];
    const sizes = tracks.map((track, i) => {
      if (track.type === "FIXED") return track.value;
      if (track.type === "FLEX" && !hugs) return undefined;
      const own = cells.filter((c) => c[start] === i && c[span] === 1);
      return Math.max(0, ...own.map(({ child }) => ((axis === "h" ? child._p.sizingH : child._p.sizingV) === "FILL" ? (axis === "h" ? child._p.w : child._p.h) : computeSize(child, axis, guard))));
    });
    const flexible = sizes.filter((size) => size === undefined).length;
    if (flexible) {
      const used = sizes.reduce((sum, size) => sum + (size ?? 0), 0) + gap * (tracks.length - 1);
      const share = Math.max(0.01, (computeSize(grid, axis, guard) - padding(grid, axis) - used) / flexible);
      return { sizes: sizes.map((size) => size ?? share), gap };
    }
    return { sizes, gap };
  }

  // ---------------------------------------------------------------- layout
  function padding(node, axis) {
    return axis === "h" ? node._p.paddingLeft + node._p.paddingRight : node._p.paddingTop + node._p.paddingBottom;
  }
  const primaryAxis = (node) => (node._p.layoutMode === "HORIZONTAL" ? "h" : "v");
  const flowChildren = (node) =>
    (node._children ?? []).filter((c) => c._p.visible !== false && c._p.layoutPositioning !== "ABSOLUTE");

  const LETTER_WIDTH = 0.55;
  function textNaturalSize(node, wrapWidth) {
    const size = node._p.fontSize;
    const lineHeight =
      node._p.lineHeight?.unit === "PIXELS"
        ? node._p.lineHeight.value
        : node._p.lineHeight?.unit === "PERCENT"
          ? (size * node._p.lineHeight.value) / 100
          : Math.round(size * 1.21);
    const charWidth = size * LETTER_WIDTH;
    // Measured in Figma: lines break between words, and inside a word that does not fit by itself,
    // down to one letter on a line in a box narrower than that letter.
    const room = wrapWidth ? Math.max(1, Math.floor(wrapWidth / charWidth + 1e-6)) : Infinity;
    const paragraphs = node._p.characters.split("\n");
    let lines = 0;
    let widest = 0;
    for (const paragraph of paragraphs) {
      widest = Math.max(widest, paragraph.length * charWidth);
      lines += 1;
      let used = 0;
      for (const [, space, word] of paragraph.matchAll(/(\s*)([\u2e80-\uffff]|[^\s\u2e80-\uffff]+)/g)) {
        if (used && used + space.length + word.length <= room) {
          used += space.length + word.length;
          continue;
        }
        if (used) lines += 1;
        const more = word.length > room ? Math.ceil(word.length / room) - 1 : 0;
        lines += more;
        used = more ? word.length - more * room : word.length;
      }
    }
    const between = (paragraphs.length - 1) * (node._p.paragraphSpacing ?? 0);
    return { width: Math.max(1, Math.round(widest)), height: lines * lineHeight + between, lines, lineHeight, between };
  }

  /**
   * A PNG, with what can be seen in it noted behind its end. Measured in Figma: a picture is missing
   * from exports for the first 50 to 150 ms, unless another layer already shows it, and a layer
   * without any visible paint is exported in another size than one with an invisible picture.
   */
  function pictureOf(root) {
    const hashes = (node) => (Array.isArray(node._p.fills) ? node._p.fills : []).filter((p) => p.type === "IMAGE" && p.visible !== false && p.opacity !== 0).map((p) => p.imageHash);
    const old = (node) => Date.now() - (node._filledAt ?? 0) >= pictureDelayMs;
    const elsewhere = (hash) => [...nodes.values()].some((n) => !n.removed && n._p?.fills && old(n) && hashes(n).includes(hash));
    const seen = [];
    const visit = (node) => {
      if (node._p.visible === false) return;
      for (const hash of hashes(node)) if (old(node) || elsewhere(hash)) seen.push(hash);
      for (const child of node._children ?? []) visit(child);
    };
    visit(root);
    const painted = (key) => (root._p[key] ?? []).some?.((p) => p.visible !== false && p.opacity !== 0);
    const empty = !root._children && !painted("fills") && !painted("strokes");
    return new Uint8Array(Buffer.concat([PNG_1X1, Buffer.from(empty ? "nothing" : seen.map((hash) => "picture " + hash).join())]));
  }

  function computeSize(node, axis, guard = new Set()) {
    const sizing = axis === "h" ? node._p.sizingH : node._p.sizingV;
    const stored = axis === "h" ? node._p.w : node._p.h;
    const parent = node._parent;
    if (sizing === "FILL" && parent && isAutoLayout(parent) && !guard.has(parent)) {
      // Only for what is measured from here: a sibling has to find the parent's size too.
      guard = new Set(guard).add(node);
      if (parent._p.layoutMode === "GRID") {
        const cell = gridCell(node);
        const { sizes, gap } = gridTracks(parent, axis, guard);
        const [from, count] = axis === "h" ? [cell.column, cell.wide] : [cell.row, cell.tall];
        return sizes.slice(from, from + count).reduce((a, b) => a + b, 0) + gap * (count - 1);
      }
      const parentSize = computeSize(parent, axis, guard);
      const inner = parentSize - padding(parent, axis);
      if (primaryAxis(parent) !== axis) return Math.max(0.01, inner);
      const siblings = flowChildren(parent);
      const fills = siblings.filter((c) => (axis === "h" ? c._p.sizingH : c._p.sizingV) === "FILL");
      const used = siblings
        .filter((c) => !fills.includes(c))
        .reduce((sum, c) => sum + computeSize(c, axis, guard), 0);
      const gaps = parent._p.itemSpacing * Math.max(0, siblings.length - 1);
      return Math.max(0.01, (inner - used - gaps) / fills.length);
    }
    // Observed in Figma: an empty auto-layout frame keeps the size it had last.
    if (sizing === "HUG" && isAutoLayout(node) && flowChildren(node).length === 0) return stored;
    if (sizing === "HUG") {
      if (node.type === "TEXT") {
        if (axis === "h") return textNaturalSize(node).width;
        const wrap = node._p.sizingH === "HUG" ? undefined : computeSize(node, "h", guard);
        return textNaturalSize(node, wrap).height;
      }
      if (node._p.layoutMode === "GRID") {
        const { sizes, gap } = gridTracks(node, axis, guard);
        return sizes.reduce((a, b) => a + b, 0) + gap * Math.max(0, sizes.length - 1) + padding(node, axis);
      }
      if (isAutoLayout(node)) {
        const kids = flowChildren(node);
        const sizes = kids.map((c) => {
          const childSizing = axis === "h" ? c._p.sizingH : c._p.sizingV;
          // A FILL child inside a hugging parent contributes its own size.
          if (childSizing === "FILL") return axis === "h" ? c._p.w : c._p.h;
          return computeSize(c, axis, guard);
        });
        const content =
          primaryAxis(node) === axis
            ? sizes.reduce((a, b) => a + b, 0) + node._p.itemSpacing * Math.max(0, kids.length - 1)
            : Math.max(0, ...sizes);
        return content + padding(node, axis);
      }
    }
    if (node.type === "TEXT" && axis === "v" && node._p.textAutoResize === "HEIGHT") {
      return textNaturalSize(node, computeSize(node, "h", guard)).height;
    }
    return stored;
  }

  function layoutPosition(node) {
    const parent = node._parent;
    if (!parent || !isAutoLayout(parent) || node._p.layoutPositioning === "ABSOLUTE" || parent.type === "PAGE") {
      return { x: node._p.x, y: node._p.y };
    }
    if (parent._p.layoutMode === "GRID") {
      const cell = gridCell(node);
      if (!cell) return { x: node._p.x, y: node._p.y };
      const before = (axis, count) => {
        const { sizes, gap } = gridTracks(parent, axis, new Set());
        return sizes.slice(0, count).reduce((a, b) => a + b + gap, 0);
      };
      return { x: parent._p.paddingLeft + before("h", cell.column), y: parent._p.paddingTop + before("v", cell.row) };
    }
    const axis = primaryAxis(parent);
    const counter = axis === "h" ? "v" : "h";
    const kids = flowChildren(parent);
    let offset = axis === "h" ? parent._p.paddingLeft : parent._p.paddingTop;
    const total =
      kids.reduce((sum, c) => sum + computeSize(c, axis), 0) + parent._p.itemSpacing * Math.max(0, kids.length - 1);
    const inner = computeSize(parent, axis) - padding(parent, axis);
    if (parent._p.primaryAxisAlignItems === "CENTER") offset += (inner - total) / 2;
    if (parent._p.primaryAxisAlignItems === "MAX") offset += inner - total;
    const spacing =
      parent._p.primaryAxisAlignItems === "SPACE_BETWEEN" && kids.length > 1
        ? (inner - total + parent._p.itemSpacing * (kids.length - 1)) / (kids.length - 1)
        : parent._p.itemSpacing;
    for (const kid of kids) {
      if (kid === node) break;
      offset += computeSize(kid, axis) + spacing;
    }
    const counterInner = computeSize(parent, counter) - padding(parent, counter);
    let counterOffset = counter === "h" ? parent._p.paddingLeft : parent._p.paddingTop;
    const own = computeSize(node, counter);
    if (parent._p.counterAxisAlignItems === "CENTER") counterOffset += (counterInner - own) / 2;
    if (parent._p.counterAxisAlignItems === "MAX") counterOffset += counterInner - own;
    return axis === "h" ? { x: offset, y: counterOffset } : { x: counterOffset, y: offset };
  }

  function absolutePosition(node) {
    let x = 0;
    let y = 0;
    for (let n = node; n && n.type !== "PAGE" && n.type !== "DOCUMENT"; n = n._parent) {
      const p = layoutPosition(n);
      x += p.x;
      y += p.y;
    }
    return { x, y };
  }

  function setSizing(node, axis, value) {
    const where = axis === "h" ? "set_layoutSizingHorizontal" : "set_layoutSizingVertical";
    if (!["FIXED", "HUG", "FILL"].includes(value)) throw new Error(`in ${where}: invalid value ${value}`);
    const parentAL = node._parent && isAutoLayout(node._parent) && node._parent.type !== "PAGE";
    // Observed in Figma: a text inside a frame without auto layout (or on the page) throws here too.
    if (!parentAL && !isAutoLayout(node)) {
      throw new Error(`in ${where}: node must be an auto-layout frame or a child of an auto-layout frame`);
    }
    if (value === "FILL" && (!parentAL || node._p.layoutPositioning === "ABSOLUTE")) {
      throw new Error(`in ${where}: FILL can only be set on children of auto-layout frames`);
    }
    if (value === "HUG" && !(isAutoLayout(node) || node.type === "TEXT")) {
      throw new Error(`in ${where}: HUG can only be set on auto-layout frames and text nodes`);
    }
    if (node.type === "TEXT") {
      requireTextFonts(node, where);
      if (axis === "h" && value === "HUG") set(node, "textAutoResize", "WIDTH_AND_HEIGHT");
      if (axis === "h" && value !== "HUG" && node._p.textAutoResize === "WIDTH_AND_HEIGHT") {
        set(node, "w", node.width);
        set(node, "textAutoResize", "HEIGHT");
      }
      if (axis === "v" && value !== "HUG") {
        set(node, "h", node.height);
        set(node, "textAutoResize", "NONE");
      }
    }
    if (value === "FIXED") set(node, axis === "h" ? "w" : "h", computeSize(node, axis));
    set(node, axis === "h" ? "sizingH" : "sizingV", value);
  }

  // ------------------------------------------------------- styles & vars
  /** Styles, collections and variables: every assignment can be undone, like on nodes. */
  function undoable(object, check) {
    return new Proxy(object, {
      set(target, key, value) {
        check?.(target, key, value);
        const old = target[key];
        target[key] = clone(value);
        record(() => {
          target[key] = old;
        });
        return true;
      },
    });
  }
  function register(map, item) {
    map.set(item.id, item);
    record(() => map.delete(item.id));
    return item;
  }
  function unregister(map, item) {
    map.delete(item.id);
    record(() => map.set(item.id, item));
  }
  const STYLE_FIELDS = { PAINT: ["fillStyleId", "strokeStyleId"], TEXT: ["textStyleId"], EFFECT: ["effectStyleId"] };

  function makeStyle(type, name, props) {
    const style = {
      id: `S:${newKey()},${counter++}:0`,
      key: props.key ?? newKey(),
      type,
      name,
      remote: props.remote === true,
      description: "",
      ...(type === "TEXT" ? { textCase: "ORIGINAL" } : {}),
      ...props,
      async getPublishStatusAsync() {
        return props.publishStatus ?? "UNPUBLISHED";
      },
      async getStyleConsumersAsync() {
        return root
          .findAll((node) => STYLE_FIELDS[type].some((field) => node._p[field] === this.id))
          .map((node) => ({ node, fields: STYLE_FIELDS[type].filter((field) => node._p[field] === this.id) }));
      },
      setBoundVariable(field, variable) {
        this.boundVariables = { ...(this.boundVariables ?? {}), [field]: { type: "VARIABLE_ALIAS", id: variable.id } };
      },
      remove() {
        unregister(styles, this);
      },
    };
    const needsFont = ["fontName", "fontSize", "lineHeight", "letterSpacing", "textCase"];
    return register(
      styles,
      undoable(style, (target, key, value) => {
        if (type !== "TEXT" || !needsFont.includes(key)) return;
        requireFont(key === "fontName" ? value : target.fontName, `set_${key}`);
      }),
    );
  }

  function makeCollection(name, props = {}) {
    const modeId = `${counter++}:0`;
    const collection = {
      id: `VariableCollectionId:${counter++}:0`,
      key: newKey(),
      name,
      modes: [{ modeId, name: "Mode 1" }],
      defaultModeId: modeId,
      remote: false,
      ...props,
      renameMode(id, newName) {
        if (!this.modes.some((m) => m.modeId === id)) throw new Error(`in renameMode: no mode ${id}`);
        this.modes = this.modes.map((m) => (m.modeId === id ? { ...m, name: newName } : m));
      },
      addMode(modeName) {
        // Observed in Figma on plans with a mode limit.
        const maxModes = options.maxModes ?? Infinity;
        if (this.modes.length >= maxModes) throw new Error(`in addMode: Limited to ${maxModes} modes only`);
        const id = `${counter++}:0`;
        // A new mode starts with the values of the default one.
        for (const variable of variables.values()) {
          if (variable.variableCollectionId === this.id) variable.valuesByMode = { ...variable.valuesByMode, [id]: variable.valuesByMode[this.defaultModeId] };
        }
        this.modes = [...this.modes, { modeId: id, name: modeName }];
        return id;
      },
      remove() {
        unregister(collections, this);
      },
    };
    return register(collections, undoable(collection));
  }

  function makeVariable(name, collection, resolvedType, props = {}) {
    const variable = {
      id: `VariableID:${counter++}:0`,
      key: props.key ?? newKey(),
      name,
      resolvedType,
      variableCollectionId: collection.id,
      // Observed in Figma: a new variable has a value in every mode from the start.
      valuesByMode: Object.fromEntries(
        collection.modes.map((m) => [m.modeId, { COLOR: { r: 1, g: 1, b: 1, a: 1 }, FLOAT: 0, STRING: "", BOOLEAN: false }[resolvedType]]),
      ),
      description: "",
      scopes: ["ALL_SCOPES"],
      codeSyntax: {},
      remote: props.remote === true,
      setValueForMode(modeId, value) {
        if (!collections.get(this.variableCollectionId).modes.some((m) => m.modeId === modeId)) throw new Error(`in setValueForMode: no mode ${modeId}`);
        this.valuesByMode = { ...this.valuesByMode, [modeId]: clone(value) };
      },
      setVariableCodeSyntax(platform, value) {
        this.codeSyntax = { ...this.codeSyntax, [platform]: value };
      },
      resolveForConsumer(node) {
        return { value: clone(resolveFor(this, node)), resolvedType: this.resolvedType };
      },
      remove() {
        unregister(variables, this);
      },
    };
    return register(variables, undoable(variable));
  }

  /** The mode a node uses for a collection: the nearest explicit one, else the collection's default. */
  function modeFor(node, collectionId) {
    for (let n = node; n; n = n._parent) {
      const explicit = n._p?.explicitModes?.[collectionId];
      if (explicit) return explicit;
    }
    return collections.get(collectionId)?.defaultModeId;
  }
  function resolveFor(variable, node) {
    let current = variable;
    for (let depth = 0; current && depth < 10; depth++) {
      let value = current.valuesByMode[modeFor(node, current.variableCollectionId)];
      if (value === undefined) value = Object.values(current.valuesByMode)[0];
      if (value && value.type === "VARIABLE_ALIAS") current = variables.get(value.id);
      else return value;
    }
    return undefined;
  }
  const resolvePaint = (paint, node) => {
    const variable = paint?.boundVariables?.color ? variables.get(paint.boundVariables.color.id) : undefined;
    const value = variable ? resolveFor(variable, node) : undefined;
    return value && typeof value.r === "number" ? { ...paint, color: { r: value.r, g: value.g, b: value.b } } : paint;
  };
  /** Stored colours of bound paints, for this node and everything in it, in the modes that now apply. */
  function reresolve(node) {
    for (const key of ["fills", "strokes"]) {
      if (Array.isArray(node._p?.[key])) node._p[key] = node._p[key].map((paint) => resolvePaint(paint, node));
    }
    for (const child of node._children ?? []) reresolve(child);
  }
  /**
   * Found in Figma: assigning paints that differ from the current ones resolves their
   * variables for the node's mode; assigning the same paints again changes nothing.
   */
  function settle(node, key, value) {
    const next = clone(value);
    if (JSON.stringify(next) === JSON.stringify(node._p[key])) return next;
    return next.map((paint) => resolvePaint(paint, node));
  }

  function resolveVariableValue(variable) {
    let value = Object.values(variable.valuesByMode)[0];
    while (value && value.type === "VARIABLE_ALIAS") value = Object.values(variables.get(value.id).valuesByMode)[0];
    return value;
  }

  // ------------------------------------------------------------- document
  const root = makeNode(DocumentProto, "DOCUMENT", { id: "0:0", name: options.fileName ?? "Test File" });
  root._children = [];
  const firstPage = makeNode(PageProto, "PAGE", { id: "0:1", name: "Page 1" });
  firstPage._children = [];
  firstPage._selection = [];
  root._children.push(firstPage);
  firstPage._parent = root;
  let currentPage = firstPage;

  const library = options.library ?? { components: [], styles: [], variableCollections: [] };

  const figma = {
    mixed,
    editorType: "figma",
    root,
    get currentPage() {
      return currentPage;
    },
    set currentPage(_) {
      throw new Error('Setting figma.currentPage is not supported with documentAccess: "dynamic-page". Use figma.setCurrentPageAsync instead.');
    },
    async setCurrentPageAsync(page) {
      currentPage = page;
      for (const cb of listeners.currentpagechange ?? []) cb();
    },
    createPage() {
      const page = makeNode(PageProto, "PAGE", { name: "Page " + (root._children.length + 1) });
      page._children = [];
      page._selection = [];
      root._children.push(page);
      page._parent = root;
      return page;
    },
    showUI() {},
    on(event, cb) {
      (listeners[event] ??= []).push(cb);
    },
    off() {},
    ui: { onmessage: null, postMessage() {}, resize: (width, height) => { stats.window = [width, height]; } },
    clientStorage: { getAsync: async (key) => stored.get(key), setAsync: async (key, value) => void stored.set(key, value) },
    notify: (message) => { stats.notice = message; },
    viewport: { scrollAndZoomIntoView: (shown) => (stats.shown = shown.map((n) => n.id)), center: { x: 0, y: 0 }, zoom: 1 },
    commitUndo,
    triggerUndo,
    async saveVersionHistoryAsync(title, description) {
      stats.versions.push({ title, description });
      return { id: String(1000 + stats.versions.length) };
    },
    async loadAllPagesAsync() {
      allPagesLoaded = true;
    },
    async getNodeByIdAsync(id) {
      const node = nodes.get(id);
      return node && !node._removed ? node : null;
    },
    getNodeById() {
      throw new Error('Cannot call getNodeById with documentAccess: dynamic-page. Use figma.getNodeByIdAsync instead.');
    },
    async loadFontAsync(font) {
      stats.fontLoads++;
      if (!availableFonts.has(fontKey(font))) throw new Error(`The font "${font.family} ${font.style}" could not be loaded.`);
      loadedFonts.add(fontKey(font));
    },
    async listAvailableFontsAsync() {
      return [...availableFonts].map((key) => {
        const [family, style] = key.split("|");
        return { fontName: { family, style } };
      });
    },
    createFrame,
    createText,
    createRectangle: () => createShape(RectProto, "RECTANGLE", "Rectangle"),
    createEllipse: () => createShape(EllipseProto, "ELLIPSE", "Ellipse"),
    createVector: () => createShape(VectorProto, "VECTOR", "Vector"),
    group(members, parent) {
      if (!members.length) throw new Error("in group: First argument must be an array of at least one node");
      const group = created(onPage(makeNode(GroupProto, "GROUP", { name: "Group" })));
      group._children = [];
      const [x, y] = ["x", "y"].map((side) => Math.min(...members.map((node) => node[side])));
      const [w, h] = [["x", "width"], ["y", "height"]].map(([side, size]) => Math.max(...members.map((node) => node[side] + node[size])));
      Object.assign(group._p, { x, y, w: w - x, h: h - y });
      for (const node of members) {
        group.appendChild(node);
        Object.assign(node, { x: node.x - x, y: node.y - y });
      }
      if (group.parent !== parent) parent.appendChild(group);
      return group;
    },
    createComponent,
    createComponentFromNode,
    combineAsVariants,
    createNodeFromSvg(svg) {
      if (typeof svg !== "string" || !/<svg[\s>]/.test(svg)) throw new Error("in createNodeFromSvg: Failed to parse SVG");
      const frame = createFrame();
      frame._p.name = "Svg";
      frame._p.fills = [];
      const width = Number(/width="([\d.]+)"/.exec(svg)?.[1] ?? 24);
      const height = Number(/height="([\d.]+)"/.exec(svg)?.[1] ?? 24);
      frame._p.w = width;
      frame._p.h = height;
      // One layer per shape and a group per <g>, with the paints and line weights they inherit.
      const open = [{ parent: frame, fill: "#000", stroke: "none", weight: 1 }];
      const add = (parent, node) => {
        Object.assign(node._p, { w: width, h: height });
        parent._children.push(node);
        node._parent = parent;
        return node;
      };
      for (const [tag, close, name] of svg.matchAll(/<(\/?)([a-z]+)\b[^>]*>/gi)) {
        const outer = open.at(-1);
        const attribute = (key, inherited) => new RegExp(`\\s${key}="([^"]*)"`).exec(tag)?.[1] ?? inherited;
        const style = { fill: attribute("fill", outer.fill), stroke: attribute("stroke", outer.stroke), weight: Number(attribute("stroke-width", outer.weight)) };
        if (name === "svg" || name === "g") {
          if (close) open.pop();
          else if (name === "svg") open.push({ parent: frame, ...style });
          else if (!tag.endsWith("/>")) {
            const group = add(outer.parent, makeNode(GroupProto, "GROUP", { name: "Group" }));
            group._children = [];
            open.push({ parent: group, ...style });
          }
        } else if (["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"].includes(name) && !close) {
          const vector = add(outer.parent, makeNode(VectorProto, "VECTOR", { name: "Vector" }));
          initGeometry(vector, style.fill === "none" ? [] : [SOLID(0, 0, 0)]);
          Object.assign(vector._p, { strokes: style.stroke === "none" ? [] : [SOLID(0, 0, 0)], strokeWeight: style.weight, strokeAlign: "CENTER" });
        }
      }
      return frame;
    },
    createImage(bytes) {
      const size = imageSize(bytes);
      if (!size) throw new Error("in createImage: Image type is unsupported");
      if (size.width > 4096 || size.height > 4096) throw new Error("in createImage: Image is too large");
      const hash = createHash("sha1").update(Buffer.from(bytes)).digest("hex");
      const image = { hash, getSizeAsync: async () => ({ ...size }), getBytesAsync: async () => new Uint8Array(bytes) };
      images.set(hash, image);
      return image;
    },
    getImageByHash(hash) {
      return images.get(hash) ?? null;
    },
    async getLocalPaintStylesAsync() {
      return [...styles.values()].filter((s) => s.type === "PAINT" && !s.remote);
    },
    async getLocalTextStylesAsync() {
      return [...styles.values()].filter((s) => s.type === "TEXT" && !s.remote);
    },
    async getLocalEffectStylesAsync() {
      return [...styles.values()].filter((s) => s.type === "EFFECT" && !s.remote);
    },
    async getStyleByIdAsync(id) {
      return styles.get(id) ?? null;
    },
    createPaintStyle: () => makeStyle("PAINT", "Paint", { paints: [] }),
    createTextStyle: () =>
      makeStyle("TEXT", "Text", {
        fontName: { family: "Inter", style: "Regular" },
        fontSize: 12,
        lineHeight: { unit: "AUTO" },
        letterSpacing: { unit: "PERCENT", value: 0 },
      }),
    createEffectStyle: () => makeStyle("EFFECT", "Effect", { effects: [] }),
    async importStyleByKeyAsync(key) {
      const existing = [...styles.values()].find((s) => s.key === key);
      if (existing) return existing;
      const entry = library.styles?.find((s) => s.key === key);
      if (!entry) throw new Error(`in importStyleByKeyAsync: Could not find a published style with key "${key}"`);
      return makeStyle(entry.type, entry.name, { ...clone(entry), remote: true });
    },
    async importComponentByKeyAsync(key) {
      const existing = [...nodes.values()].find((n) => n.type === "COMPONENT" && n._p.key === key);
      if (existing) return existing;
      const entry = library.components?.find((c) => c.key === key && c.type !== "COMPONENT_SET");
      if (!entry) throw new Error(`in importComponentByKeyAsync: Could not find a published component with key "${key}"`);
      const component = makeNode(ComponentProto, "COMPONENT", { name: entry.name });
      component._children = [];
      initFrame(component);
      Object.assign(component._p, { key, remote: true, defs: clone(entry.defs ?? {}), w: entry.width ?? 120, h: entry.height ?? 40 });
      return component;
    },
    async importComponentSetByKeyAsync(key) {
      const entry = library.components?.find((c) => c.key === key && c.type === "COMPONENT_SET");
      if (!entry) throw new Error(`in importComponentSetByKeyAsync: Could not find a published component set with key "${key}"`);
      const set_ = makeNode(ComponentSetProto, "COMPONENT_SET", { name: entry.name });
      set_._children = [];
      initFrame(set_);
      Object.assign(set_._p, { key, remote: true, defs: {} });
      for (const variantName of entry.variants) {
        const variant = makeNode(ComponentProto, "COMPONENT", { name: variantName });
        variant._children = [];
        initFrame(variant);
        Object.assign(variant._p, { key: newKey(), remote: true, defs: {} });
        variant._parent = set_;
        set_._children.push(variant);
      }
      return set_;
    },
    annotations: {
      async getAnnotationCategoriesAsync() {
        return annotationCategories.map((c) => ({ ...c }));
      },
    },
    variables: {
      async getLocalVariableCollectionsAsync() {
        return [...collections.values()].filter((c) => !c.remote);
      },
      async getLocalVariablesAsync(type) {
        return [...variables.values()].filter((v) => !v.remote && (!type || v.resolvedType === type));
      },
      async getVariableByIdAsync(id) {
        return variables.get(id) ?? null;
      },
      async getVariableCollectionByIdAsync(id) {
        return collections.get(id) ?? null;
      },
      createVariableCollection: (name) => makeCollection(name),
      createVariable: (name, collection, type) => makeVariable(name, collection, type),
      async importVariableByKeyAsync(key) {
        const existing = [...variables.values()].find((v) => v.key === key);
        if (existing) return existing;
        for (const collection of library.variableCollections ?? []) {
          const entry = collection.variables.find((v) => v.key === key);
          if (!entry) continue;
          let local = [...collections.values()].find((c) => c.key === collection.key);
          if (!local) local = makeCollection(collection.name, { key: collection.key, remote: true });
          const variable = makeVariable(entry.name, local, entry.resolvedType, { key, remote: true });
          variable.setValueForMode(local.defaultModeId, entry.value);
          return variable;
        }
        throw new Error(`in importVariableByKeyAsync: Could not find a published variable with key "${key}"`);
      },
      createVariableAlias(variable) {
        return { type: "VARIABLE_ALIAS", id: variable.id };
      },
      setBoundVariableForPaint(paint, field, variable) {
        if (field !== "color") throw new Error("in setBoundVariableForPaint: only color is supported");
        if (variable.resolvedType !== "COLOR") throw new Error("in setBoundVariableForPaint: variable must be a COLOR variable");
        const value = resolveVariableValue(variable);
        return {
          ...clone(paint),
          color: { r: value.r, g: value.g, b: value.b },
          boundVariables: { color: { type: "VARIABLE_ALIAS", id: variable.id } },
        };
      },
      setBoundVariableForEffect(effect, field, variable) {
        return { ...clone(effect), boundVariables: { ...(effect.boundVariables ?? {}), [field]: { type: "VARIABLE_ALIAS", id: variable.id } } };
      },
    },
    teamLibrary: {
      async getAvailableLibraryVariableCollectionsAsync() {
        return (library.variableCollections ?? []).map((c) => ({ key: c.key, name: c.name, libraryName: c.libraryName }));
      },
      async getVariablesInLibraryCollectionAsync(key) {
        const collection = (library.variableCollections ?? []).find((c) => c.key === key);
        if (!collection) throw new Error(`Library collection ${key} not found`);
        return collection.variables.map((v) => ({ key: v.key, name: v.name, resolvedType: v.resolvedType }));
      },
    },
    util: {
      solidPaint(color, overrides) {
        const c = typeof color === "string" ? parseHex(color) : color;
        return { ...SOLID(c.r, c.g, c.b), opacity: c.a ?? 1, ...(overrides ?? {}) };
      },
      rgb(color) {
        const c = parseHex(color);
        return { r: c.r, g: c.g, b: c.b };
      },
    },
    base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
    base64Decode: (text) => new Uint8Array(Buffer.from(text, "base64")),
  };

  /** Test-only helpers, not part of the Figma API. */
  figma._test = {
    stats,
    loadedFonts,
    listeners,
    /** Run setup code without it counting as an undoable step. */
    setup(fn) {
      replaying = true;
      try {
        return fn();
      } finally {
        replaying = false;
      }
    },
    resetUndo() {
      pending = [];
      undoStack.length = 0;
    },
    /** What Figma reports about 100 ms after an edit: [{ type, node, properties, origin }]. */
    emitChanges(changes, page = currentPage) {
      const nodeChanges = changes.map(({ node, ...change }) => ({ origin: "LOCAL", id: node.id, node, ...change }));
      for (const callback of page._listeners?.nodechange ?? []) callback({ nodeChanges });
    },
    pendingChanges: () => pending.length,
    undoDepth: () => undoStack.length,
    /** How long new pictures are missing from exports; Infinity for one that cannot be seen at all. */
    setPictureDelay(ms) {
      pictureDelayMs = ms;
    },
    /** Give a text node a font that is not installed, without loading it. */
    forceFont(node, font) {
      node._p.fontName = clone(font);
      node._charFonts = node._charFonts.map(() => clone(font));
    },
    makeStyle,
    makeCollection,
    makeVariable,
  };

  return figma;
}
