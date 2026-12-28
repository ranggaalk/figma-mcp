// Input schemas for build_design and update_nodes. They document the spec
// format for the agent; the plugin validates every level in full (per node
// type, with paths and suggestions), so these stay permissive and pass
// unknown keys through for the plugin to report.

import { z } from "zod";

const color = z
  .string()
  .describe('"#RRGGBB", "#RRGGBBAA" (last pair is alpha), "rgb(…)"/"rgba(…)", "white", "black" or "transparent"');

const variableRef = z.looseObject({ variable: z.string() }).describe('Bind to a variable by name ("color/primary", or "Collection/name"), id or library key.');
const styleRef = z.looseObject({ style: z.string() }).describe("Use a paint style by name, id or library key.");
const imageRef = z
  .looseObject({ image: z.string(), scaleMode: z.enum(["fill", "fit", "crop", "tile"]).optional() })
  .describe("An image added with place_image, by its imageHash.");

// Any other object is passed through so the plugin can explain what is wrong
// with it (its messages list the accepted forms; zod's would only say "invalid").
const otherObject = z.record(z.string(), z.unknown());
/** Colors may also be bound to a color variable or a paint style. */
const paint = z.union([color, z.null(), variableRef, styleRef, otherObject]);
/** Background fills may also be images. */
const fillPaint = z.union([color, z.null(), variableRef, styleRef, imageRef, otherObject]);
/** Spacing and radii may be bound to a number variable. */
const num = z.union([z.number(), variableRef, otherObject]);

const size = z
  .union([z.number(), z.enum(["fill", "hug"])])
  .describe(
    'Pixels, "fill" (stretch inside an auto-layout parent) or "hug" (fit content). Auto-layout frames and text hug by default.',
  );

const shadow = z
  .looseObject({
    x: z.number().optional(),
    y: z.number().optional(),
    blur: z.number().optional(),
    spread: z.number().optional(),
    color: color.optional(),
    inner: z.boolean().optional(),
  })
  .describe('Drop shadow; defaults {"x":0,"y":4,"blur":12,"spread":0,"color":"#0000001F"}. inner: true for an inner shadow.');

const weight = z
  .union([z.number(), z.string()])
  .describe('100–900 (400 regular, 500 medium, 600 semibold, 700 bold) or a style name such as "Semi Bold".');

const textCase = z.enum(["none", "upper", "lower", "title"]);

const span = z.looseObject({
  text: z.string(),
  font: z.string().optional(),
  weight: weight.optional(),
  italic: z.boolean().optional(),
  size: z.number().optional(),
  color: paint.optional(),
  decoration: z.enum(["none", "underline", "strikethrough"]).optional(),
  textCase: textCase.optional(),
});

/** Props shared by build_design specs and update_nodes. Which apply depends on the node type. */
const props = {
  name: z.string().optional().describe('Layer name; name meaningful layers ("Header", "Primary button").'),
  width: size.optional(),
  height: size.optional(),
  x: z.number().optional().describe("Position in a parent without auto layout, or with absolute: true."),
  y: z.number().optional(),
  absolute: z.boolean().optional().describe("Take the node out of its auto-layout flow and place it at x/y."),
  constraints: z
    .looseObject({
      horizontal: z.enum(["left", "right", "center", "stretch", "scale"]).optional(),
      vertical: z.enum(["top", "bottom", "center", "stretch", "scale"]).optional(),
    })
    .optional()
    .describe(
      'How an absolute child (or a child of a layout "none" frame) follows its parent when that is resized, e.g. {"horizontal":"stretch","vertical":"bottom"} for a bar along the bottom edge. Default left/top.',
    ),
  opacity: z.number().optional().describe("0 to 1."),
  visible: z.boolean().optional(),

  // frame, component, rect, ellipse, line
  fill: fillPaint
    .optional()
    .describe("Background: color, variable, style, image, or null for none. Top-level frames default to white, nested frames to none."),
  stroke: paint.optional().describe("Border color (inside, 1px unless strokeWeight)."),
  strokeWeight: num.optional().describe("Border width. Svg icons: line weight at the final size, e.g. 1.5."),
  radius: z
    .union([num, z.array(num)])
    .optional()
    .describe("Corner radius, or [topLeft, topRight, bottomRight, bottomLeft]."),
  shadow: z.union([shadow, z.array(shadow), z.null()]).optional(),
  effectStyle: z.string().optional().describe("Effect style (shadows) by name, id or key, instead of shadow."),

  // frame, component
  layout: z
    .enum(["vertical", "horizontal", "grid", "none"])
    .optional()
    .describe('Frames: auto layout direction, default "vertical". "grid" needs columns; children fill cells in order. "none" places children by x/y and needs width and height.'),
  columns: z
    .union([z.number(), z.array(z.union([z.number(), z.string()]))])
    .optional()
    .describe('Grid: how many equal columns (3), or their sizes: pixels, "fill" or "hug", e.g. [240, "fill"].'),
  rows: z
    .union([z.number(), z.array(z.union([z.number(), z.string()]))])
    .optional()
    .describe("Grid: the same for rows. Leave out to add rows as needed."),
  columnSpan: z.number().optional().describe('Child of a grid: columns it covers. Give it width "fill" to fill its cells.'),
  rowSpan: z.number().optional().describe("Child of a grid: rows it covers."),
  gap: num.optional().describe("Frames: space between children."),
  padding: z
    .union([num, z.array(num)])
    .optional()
    .describe("Frames: all sides, [vertical, horizontal] or [top, right, bottom, left]."),
  align: z
    .enum(["start", "center", "end", "space-between", "left", "right", "justified"])
    .optional()
    .describe("Frames: start/center/end/space-between along the layout direction. Text: left/center/right/justified."),
  crossAlign: z.enum(["start", "center", "end", "baseline"]).optional().describe("Frames: alignment across the layout direction."),
  wrap: z.boolean().optional().describe("Horizontal frames: wrap children onto new rows."),
  rowGap: num.optional().describe("Space between wrapped or grid rows (grid default: gap)."),
  clip: z.boolean().optional().describe("Frames: clip content. Default true at the top level, false when nested."),

  // text
  text: z.string().optional().describe("Text: the characters (\\n for line breaks)."),
  spans: z
    .array(span)
    .optional()
    .describe('Text, instead of text: runs with their own style, e.g. [{"text":"No account? "},{"text":"Sign up","weight":600,"color":"#4F46E5"}].'),
  font: z.string().optional().describe('Text: font family, default "Inter". Must be installed.'),
  weight: weight.optional(),
  italic: z.boolean().optional(),
  size: z.number().optional().describe("Text: font size, default 16."),
  color: paint.optional().describe("Text: color (default black). Svg: recolors every shape; a variable or style keeps icons on the design system."),
  lineHeight: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Text: pixels (24), a multiplier up to 3 (1.5), "150%" or "auto".'),
  letterSpacing: z.union([z.number(), z.string()]).optional().describe('Text: pixels (0.5) or "-2%".'),
  decoration: z.enum(["none", "underline", "strikethrough"]).optional(),
  textCase: textCase.optional(),
  textStyle: z
    .string()
    .optional()
    .describe("Text: a text style by name, id or key. It sets font, size, line height, letter spacing and case, so leave those out."),

  // instance
  variant: z
    .record(z.string(), z.string())
    .optional()
    .describe('Instance: variant choices, e.g. {"Size":"Large","State":"Hover"}.'),
  props: z
    .record(z.string(), z.union([z.string(), z.boolean()]))
    .optional()
    .describe('Instance: component properties by name, e.g. {"Label":"Save","Show icon":false}.'),
  texts: z
    .record(z.string(), z.string())
    .optional()
    .describe('Instance: set text layers by layer name, e.g. {"Title":"Hello"}, for components without text properties.'),
};

export const nodeSpecSchema = z
  .looseObject({
    type: z
      .enum(["frame", "component", "text", "rect", "ellipse", "line", "svg", "instance"])
      .describe(
        '"component" is a frame that becomes a main component. "line" is a divider (width "fill", height 1, colored by fill). "instance" places a component (see get_components).',
      ),
    ...props,
    component: z.string().optional().describe("Instance: component or component set by name, id, or library key."),
    svg: z.string().optional().describe("Svg: the SVG markup. width/height scale it, keeping the aspect ratio."),
    icon: z.string().optional().describe('Svg, instead of svg: a Lucide icon by name, e.g. {"type":"svg","icon":"search","width":20,"color":"#475569"}. Look names up with find_icons.'),
    children: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe("Frames: child nodes, each with the same shape as this spec."),
  })
  .describe("The root node to create, with its children.");

export const updatePropsSchema = z
  .looseObject(props)
  .describe("Props to change, in the build_design format. Only the given props change.");
