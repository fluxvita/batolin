// Centralized crisp geometric SVG icon library for batolin ui.
// Pure createElementNS DOM construction only: zero string-to-HTML parsing, 100% CSP safe.
// Consistent 16x16 engineering grid, 1.5px strokes, sharp industrial clarity.

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Compact geometric primitives keyed by icon name.
 * Each shape is `[tag, attrs]`.
 * @type {Record<string, readonly (readonly [string, Record<string, string | number>])[]>}
 */
const SHAPES = {
  // Navigation & layout
  canvas: [
    ["rect", { x: 2, y: 2, width: 5, height: 5, rx: 0.75 }],
    ["rect", { x: 9, y: 2, width: 5, height: 5, rx: 0.75 }],
    ["rect", { x: 2, y: 9, width: 5, height: 5, rx: 0.75 }],
    ["rect", { x: 9, y: 9, width: 5, height: 5, rx: 0.75 }],
  ],
  threads: [
    ["circle", { cx: 4, cy: 3.5, r: 1.5 }],
    ["circle", { cx: 4, cy: 12.5, r: 1.5 }],
    ["circle", { cx: 12, cy: 8, r: 1.5 }],
    ["path", { d: "M4 5v6M5.5 4.2C8.2 5 9.2 6.8 10.5 7.6" }],
  ],
  ops: [
    ["path", { d: "M2.5 4h11M2.5 8h11M2.5 12h11" }],
    ["circle", { cx: 5.5, cy: 4, r: 1.4, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 10.5, cy: 8, r: 1.4, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 6.5, cy: 12, r: 1.4, fill: "currentColor", stroke: "none" }],
  ],
  layers: [
    ["path", { d: "M8 2 14 5.5 8 9 2 5.5Z" }],
    ["path", { d: "m2 8.8 6 3.5 6-3.5M2 11.6l6 3.4 6-3.4" }],
  ],
  fit: [
    ["path", { d: "M2.5 5.5v-3h3M13.5 5.5v-3h-3M2.5 10.5v3h3M13.5 10.5v3h-3" }],
    ["circle", { cx: 8, cy: 8, r: 1.2, fill: "currentColor", stroke: "none" }],
  ],

  // Hosts & actors
  claude: [
    ["path", { d: "M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4" }],
    ["circle", { cx: 8, cy: 8, r: 1.5, fill: "currentColor", stroke: "none" }],
  ],
  codex: [
    ["rect", { x: 2, y: 3, width: 12, height: 10, rx: 1 }],
    ["path", { d: "m5 6.5 2 1.5-2 1.5M8.5 9.5h2.5" }],
  ],
  antigravity: [
    ["path", { d: "M8 2.2 13.5 13H2.5Z" }],
    ["path", { d: "M5.3 9.5h5.4" }],
  ],
  dsh: [
    ["path", { d: "M8 2 13.5 5.2v5.6L8 14 2.5 10.8V5.2Z" }],
    ["path", { d: "m6.1 6.4 2.2 1.6-2.2 1.6M9.1 9.6h1.9" }],
  ],
  transcript: [
    ["rect", { x: 2.2, y: 2.4, width: 11.6, height: 11.2, rx: 1.2 }],
    ["path", { d: "M4.8 5.6h6.4M4.8 8h4.8M4.8 10.4h5.6" }],
  ],
  archive: [
    ["rect", { x: 2, y: 2.6, width: 12, height: 3.2, rx: 0.7 }],
    ["path", { d: "M3.2 5.8v6.8a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.8M6.2 9.1h3.6" }],
  ],
  restore: [["path", { d: "M3.2 7.5a5 5 0 1 1 1.4 3.6M3.2 4v3.5h3.5" }]],
  key: [
    ["circle", { cx: 5.8, cy: 7.5, r: 2.6 }],
    ["path", { d: "M8.2 8.4 13.6 12.2M11 10.4l-1.1 1.5M12.5 11.5l-1.1 1.5" }],
  ],
  source: [["path", { d: "M9 1.8 3.5 9h4.2l-.7 5.2L12.5 7H8.3Z" }]],
  person: [
    ["circle", { cx: 8, cy: 5, r: 2.6 }],
    ["path", { d: "M3 13.5c.6-2.6 2.5-4 5-4s4.4 1.4 5 4" }],
  ],
  hub: [
    ["circle", { cx: 8, cy: 8, r: 2.3 }],
    [
      "path",
      {
        d: "M8 2v3.2M8 10.8V14M2 8h3.2M10.8 8H14M3.8 3.8l2.2 2.2M10 10l2.2 2.2M12.2 3.8 10 6M6 10l-2.2 2.2",
      },
    ],
  ],
  mesh: [
    ["circle", { cx: 3.5, cy: 4, r: 1.5 }],
    ["circle", { cx: 12.5, cy: 4, r: 1.5 }],
    ["circle", { cx: 8, cy: 12.5, r: 1.5 }],
    ["path", { d: "M5 4h6M4.2 5.3 7.2 11.1M11.8 5.3 8.8 11.1" }],
  ],

  // 4D Territory, devices, gates, visibility, quota
  mac: [
    ["rect", { x: 2.5, y: 3, width: 11, height: 7.5, rx: 1 }],
    ["path", { d: "M1.5 12.5h13" }],
  ],
  server: [
    ["rect", { x: 2.5, y: 2.5, width: 11, height: 4.5, rx: 0.8 }],
    ["rect", { x: 2.5, y: 9, width: 11, height: 4.5, rx: 0.8 }],
    ["circle", { cx: 5, cy: 4.75, r: 0.7, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 5, cy: 11.25, r: 0.7, fill: "currentColor", stroke: "none" }],
    ["path", { d: "M8 4.75h3.5M8 11.25h3.5" }],
  ],
  cloud: [
    ["path", { d: "M4.8 12.2h6.8a2.4 2.4 0 0 0 .3-4.8A3.6 3.6 0 0 0 5 6.8a2.7 2.7 0 0 0-.2 5.4Z" }],
  ],
  gate: [
    ["path", { d: "M3 3v10M13 3v10M3 8h3.2M9.8 8H13" }],
    ["rect", { x: 6.2, y: 5.5, width: 3.6, height: 5, rx: 0.6 }],
  ],
  lock: [
    ["rect", { x: 3.5, y: 7.2, width: 9, height: 6.5, rx: 1 }],
    ["path", { d: "M5.5 7.2V5.3a2.5 2.5 0 0 1 5 0v1.9" }],
  ],
  eye: [
    ["path", { d: "M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" }],
    ["circle", { cx: 8, cy: 8, r: 1.7 }],
  ],
  "eye-off": [
    [
      "path",
      {
        d: "M2.5 2.5 13.5 13.5M6.3 4.3A6.5 6.5 0 0 1 8 4c3.8 0 6.2 4 6.2 4a10.6 10.6 0 0 1-2.1 2.4M4 5.8A10.7 10.7 0 0 0 1.8 8s2.4 4 6.2 4c.9 0 1.7-.2 2.4-.5",
      },
    ],
  ],
  fuel: [
    ["rect", { x: 2.5, y: 4.5, width: 9.5, height: 7, rx: 1 }],
    ["path", { d: "M12 6.8h1.5v2.4H12M5 7v2M7.5 7v2" }],
  ],

  // Alerts, task logic & actions
  bell: [
    ["path", { d: "M4 10.5h8l-1-1.5V6.5a3 3 0 1 0-6 0V9Z" }],
    ["path", { d: "M6.5 12.2a1.6 1.6 0 0 0 3 0" }],
  ],
  alert: [
    ["path", { d: "M8 2.2 14.2 13H1.8Z" }],
    ["path", { d: "M8 6.2v3.3" }],
    ["circle", { cx: 8, cy: 11.2, r: 0.75, fill: "currentColor", stroke: "none" }],
  ],
  question: [
    ["path", { d: "M2.5 3.5h11v8H7.2L4 14v-2.5H2.5Z" }],
    ["path", { d: "M6.8 6.4a1.3 1.3 0 0 1 2.5.4c0 .9-1.3 1.1-1.3 2" }],
    ["circle", { cx: 8, cy: 9.9, r: 0.65, fill: "currentColor", stroke: "none" }],
  ],
  permission: [
    ["path", { d: "M8 2 13 4v4c0 3-2.1 5-5 6-2.9-1-5-3-5-6V4Z" }],
    ["path", { d: "M8 5.8v2.6" }],
    ["circle", { cx: 8, cy: 10.2, r: 0.7, fill: "currentColor", stroke: "none" }],
  ],
  hourglass: [
    [
      "path",
      {
        d: "M4 2.2h8M4 13.8h8M5 2.2v2.4c0 1.4 3 2.4 3 3.4s-3 2-3 3.4v2.4M11 2.2v2.4c0 1.4-3 2.4-3 3.4s3 2 3 3.4v2.4",
      },
    ],
  ],
  play: [["path", { d: "M4.5 3.2 12.8 8l-8.3 4.8Z", fill: "currentColor", stroke: "none" }]],
  pause: [
    [
      "rect",
      { x: 4, y: 3.2, width: 2.8, height: 9.6, rx: 0.9, fill: "currentColor", stroke: "none" },
    ],
    [
      "rect",
      { x: 9.2, y: 3.2, width: 2.8, height: 9.6, rx: 0.9, fill: "currentColor", stroke: "none" },
    ],
  ],
  "stop-tree": [
    ["circle", { cx: 4, cy: 4, r: 1.5 }],
    ["path", { d: "M4 5.5v6.5h3.5M10 9.5l3.5 3.5M13.5 9.5 10 13" }],
  ],
  send: [
    ["path", { d: "M2.2 8 13.8 2.6 10.5 13.4 7.7 9.1Z" }],
    ["path", { d: "M13.8 2.6 7.7 9.1" }],
  ],
  reply: [
    ["path", { d: "M6 5 2.5 8 6 11" }],
    ["path", { d: "M2.5 8H10a3.2 3.2 0 0 1 3.2 3.2V13" }],
  ],
  terminal: [["path", { d: "m3 4.5 3.5 3.2L3 11M8 11.5h5" }]],
  copy: [
    ["rect", { x: 5.5, y: 5.5, width: 8, height: 8, rx: 0.8 }],
    ["path", { d: "M10.5 5.5v-2a.8.8 0 0 0-.8-.8H3.3a.8.8 0 0 0-.8.8v6.4a.8.8 0 0 0 .8.8h2.2" }],
  ],
  check: [["path", { d: "m3 8.3 3.3 3.4L13 4.5" }]],
  close: [["path", { d: "m4 4 8 8M12 4l-8 8" }]],
  plus: [["path", { d: "M8 3v10M3 8h10" }]],
  paperclip: [
    [
      "path",
      {
        d: "M11.2 4.8 5.6 10.4a1.6 1.6 0 0 0 2.3 2.3l6-6a2.8 2.8 0 0 0-4-4L3.8 8.8a4 4 0 0 0 5.6 5.6l5-5",
      },
    ],
  ],
  image: [
    ["rect", { x: 2.2, y: 3, width: 11.6, height: 10, rx: 1 }],
    ["circle", { cx: 5.6, cy: 6.2, r: 1 }],
    ["path", { d: "m2.8 11.5 3.2-3 2.2 2 2.4-2.5 2.6 3.5" }],
  ],
  link: [
    [
      "path",
      {
        d: "M6.5 9.5 9.5 6.5M5.2 6.8 3.6 8.4a2.4 2.4 0 0 0 3.4 3.4l1.6-1.6M10.8 9.2l1.6-1.6a2.4 2.4 0 1 0-3.4-3.4L7.4 5.8",
      },
    ],
  ],
  at: [
    ["circle", { cx: 8, cy: 8, r: 2.3 }],
    ["path", { d: "M10.3 8v1.2a1.5 1.5 0 0 0 3 0V8a5.3 5.3 0 1 0-2 4.2" }],
  ],
  slash: [["path", { d: "M10.8 2.5 5.2 13.5" }]],
  filter: [["path", { d: "M2.2 3.2h11.6L9.4 8.2v4.6L6.6 11.4V8.2Z" }]],
  "chevron-left": [["path", { d: "M10 3.5 5.5 8 10 12.5" }]],
  "chevron-right": [["path", { d: "M6 3.5 10.5 8 6 12.5" }]],
  "chevron-down": [["path", { d: "M3.5 6 8 10.5 12.5 6" }]],
  "chevron-up": [["path", { d: "M3.5 10 8 5.5 12.5 10" }]],
  "external-arrow": [["path", { d: "M6 3h7v7M13 3 4 12" }]],
  sleep: [["path", { d: "M11.8 9.8A4.8 4.8 0 0 1 6.2 4.2a4.8 4.8 0 1 0 5.6 5.6Z" }]],
  pulse: [["path", { d: "M1.8 8h2.8l1.6-4 2.6 8 1.8-4h3.6" }]],
  clock: [
    ["circle", { cx: 8, cy: 8, r: 5.6 }],
    ["path", { d: "M8 4.8V8l2.3 1.4" }],
  ],
  history: [
    ["path", { d: "M3.2 7.5a5 5 0 1 1 1.4 3.6M3.2 4v3.5h3.5" }],
    ["path", { d: "M8.2 5.4V8l2 1.2" }],
  ],
  pool: [
    ["rect", { x: 2.2, y: 2.8, width: 8.2, height: 6.2, rx: 0.75 }],
    ["path", { d: "M5 11.4h7.2a1 1 0 0 0 1-1V5.2" }],
  ],
  timeline: [
    ["path", { d: "M2 8h12" }],
    ["circle", { cx: 4, cy: 8, r: 1.5, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 8.5, cy: 8, r: 1.5, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 12.5, cy: 8, r: 1.5, fill: "currentColor", stroke: "none" }],
  ],
  "zoom-in": [
    ["circle", { cx: 7.2, cy: 7.2, r: 4.6 }],
    ["path", { d: "M10.8 10.8 14 14M7.2 5v4.4M5 7.2h4.4" }],
  ],
  "zoom-out": [
    ["circle", { cx: 7.2, cy: 7.2, r: 4.6 }],
    ["path", { d: "M10.8 10.8 14 14M5 7.2h4.4" }],
  ],
  overview: [
    ["rect", { x: 2, y: 2, width: 5, height: 5, rx: 1.2 }],
    ["rect", { x: 9, y: 2, width: 5, height: 5, rx: 1.2 }],
    ["rect", { x: 2, y: 9, width: 5, height: 5, rx: 1.2 }],
    ["rect", { x: 9, y: 9, width: 5, height: 5, rx: 1.2 }],
  ],
  command: [
    [
      "path",
      {
        d: "M4.5 6.2a1.7 1.7 0 1 1 1.7-1.7v7a1.7 1.7 0 1 1-1.7-1.7h7a1.7 1.7 0 1 1-1.7 1.7v-7a1.7 1.7 0 1 1 1.7 1.7h-7Z",
      },
    ],
  ],
  "reset-pos": [["path", { d: "M3.2 8a4.8 4.8 0 1 1 1.4 3.4M3.2 12V8.8h3.2" }]],
  spark: [["path", { d: "M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6Z" }]],
  hand: [
    [
      "path",
      {
        d: "M5.5 8.5V3.8a.9.9 0 0 1 1.8 0V7M7.3 7V2.8a.9.9 0 0 1 1.8 0V7M9.1 7V3.6a.9.9 0 0 1 1.8 0v4.2M10.9 7.5V5.2a.9.9 0 0 1 1.8 0V9.8a4.2 4.2 0 0 1-4.2 4.2H7.6a4 4 0 0 1-3.3-1.8L2.6 9.6a1 1 0 0 1 1.5-1.3l1.4 1.2",
      },
    ],
  ],
  cursor: [["path", { d: "M3.2 2.6 12.6 7.5 8.5 8.8 7 13.2 3.2 2.6Z" }]],
  map: [
    ["rect", { x: 2, y: 2.8, width: 12, height: 10.4, rx: 1.5 }],
    ["rect", { x: 7.5, y: 6.4, width: 4.5, height: 4.4, rx: 0.7 }],
  ],
  shield: [
    ["path", { d: "M8 2 13.4 4.2v3.8c0 3.3-2.2 5.4-5.4 6.2C4.8 13.4 2.6 11.3 2.6 8V4.2Z" }],
    ["path", { d: "m5.8 8.1 1.6 1.6 3-3.2" }],
  ],
  "shield-off": [
    ["path", { d: "M8 2 13.4 4.2v3.8c0 3.3-2.2 5.4-5.4 6.2C4.8 13.4 2.6 11.3 2.6 8V4.2Z" }],
    ["path", { d: "m6 6 4 4M10 6l-4 4" }],
  ],
  power: [
    ["path", { d: "M8 2.2v5.4" }],
    ["path", { d: "M4.8 4.4a5 5 0 1 0 6.4 0" }],
  ],
  airlock: [
    ["circle", { cx: 8, cy: 8, r: 5.5 }],
    ["path", { d: "M8 2.5v11M4.5 8h7" }],
  ],
  stop: [
    [
      "rect",
      { x: 4.2, y: 4.2, width: 7.6, height: 7.6, rx: 1.4, fill: "currentColor", stroke: "none" },
    ],
  ],
  star: [["path", { d: "M8 2.1 9.8 6l4.2.5-3.1 2.9.8 4.2L8 11.5l-3.7 2.1.8-4.2L2 6.5 6.2 6Z" }]],
  "star-solid": [
    [
      "path",
      {
        d: "M8 2.1 9.8 6l4.2.5-3.1 2.9.8 4.2L8 11.5l-3.7 2.1.8-4.2L2 6.5 6.2 6Z",
        fill: "currentColor",
        stroke: "none",
      },
    ],
  ],
  edit: [
    ["path", { d: "M11.2 2.6 13.4 4.8 6.2 12H4V9.8Z" }],
    ["path", { d: "M9.6 4.2 11.8 6.4" }],
  ],
  folder: [
    [
      "path",
      {
        d: "M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z",
      },
    ],
  ],
  "folder-plus": [
    [
      "path",
      {
        d: "M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z",
      },
    ],
    ["path", { d: "M8 7.2v3.6M6.2 9h3.6" }],
  ],
  save: [
    ["path", { d: "M3 2.5h8.2L13.5 4.8V13a.8.8 0 0 1-.8.8H3.8A.8.8 0 0 1 3 13Z" }],
    ["path", { d: "M5.5 2.5v3.5h4.5V2.5M5.5 13.5v-4h5v4" }],
  ],
  trash: [
    [
      "path",
      { d: "M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.6a.9.9 0 0 0 .9.9h4a.9.9 0 0 0 .9-.9l.6-8.6" },
    ],
  ],
  refresh: [["path", { d: "M13 8a5 5 0 1 1-1.4-3.5M13 2.5v2.6h-2.6" }]],
  desk: [
    ["rect", { x: 2.2, y: 3, width: 11.6, height: 10, rx: 1.5 }],
    ["path", { d: "M4.8 9.8h6.4M4.8 6.4h3.2" }],
  ],
  orbit: [
    ["circle", { cx: 8, cy: 8, r: 2.2 }],
    ["ellipse", { cx: 8, cy: 8, rx: 6.2, ry: 3.1, transform: "rotate(-26 8 8)" }],
    ["circle", { cx: 12.6, cy: 5.5, r: 1, fill: "currentColor", stroke: "none" }],
  ],
  chat: [["path", { d: "M2.6 3.5h10.8v7.6H6.8L3.8 13.5v-2.4H2.6Z" }]],
  tool: [
    [
      "path",
      {
        d: "M10.4 2.8a3.2 3.2 0 0 0-3.7 4.4L3 10.9a1.4 1.4 0 1 0 2 2l3.7-3.7a3.2 3.2 0 0 0 4.4-3.7l-1.9 1.9-1.7-1.7Z",
      },
    ],
  ],
  ban: [
    ["circle", { cx: 8, cy: 8, r: 5.5 }],
    ["path", { d: "M4.1 4.1 11.9 11.9" }],
  ],
  "arrow-right": [["path", { d: "M3 8h10M9.5 4.5 13 8l-3.5 3.5" }]],
  "bell-plus": [
    ["path", { d: "M3.8 10.5h7.6l-.9-1.4V6.6a2.8 2.8 0 1 0-5.6 0v2.5Z" }],
    ["path", { d: "M6.3 12.2a1.5 1.5 0 0 0 2.8 0M12.5 2.5v3.6M10.7 4.3h3.6" }],
  ],
  info: [
    ["circle", { cx: 8, cy: 8, r: 5.8 }],
    ["path", { d: "M8 7.4v3.4" }],
    ["circle", { cx: 8, cy: 5.2, r: 0.7, fill: "currentColor", stroke: "none" }],
  ],
  bolt: [["path", { d: "M8.8 2 3.8 8.8h4L7.2 14l5-6.8h-4Z" }]],
  "git-branch": [
    ["circle", { cx: 4.5, cy: 3.5, r: 1.5 }],
    ["circle", { cx: 4.5, cy: 12.5, r: 1.5 }],
    ["circle", { cx: 11.5, cy: 5.5, r: 1.5 }],
    ["path", { d: "M4.5 5v6M11.5 7c0 2.6-2 3.8-7 3.8" }],
  ],
  search: [
    ["circle", { cx: 7.2, cy: 7.2, r: 4.4 }],
    ["path", { d: "m10.5 10.5 3.1 3.1" }],
  ],
  undo: [
    ["path", { d: "M5 5.5 2.5 8 5 10.5" }],
    ["path", { d: "M3 8h6.2a3.3 3.3 0 1 1 0 6.6H7.2" }],
  ],
  film: [
    ["rect", { x: 2.2, y: 3, width: 11.6, height: 10, rx: 1.8 }],
    ["path", { d: "M5.2 3v10M10.8 3v10M2.2 6.3h3M10.8 6.3h3M2.2 9.7h3M10.8 9.7h3" }],
  ],
  globe: [
    ["circle", { cx: 8, cy: 8, r: 5.8 }],
    ["ellipse", { cx: 8, cy: 8, rx: 2.6, ry: 5.8 }],
    ["path", { d: "M2.4 8h11.2" }],
  ],
  handover: [
    ["path", { d: "M2.5 5.5h8.2M8.4 3.2 10.7 5.5 8.4 7.8" }],
    ["path", { d: "M13.5 10.5H5.3M7.6 8.2 5.3 10.5 7.6 12.8" }],
  ],
  "inbox-check": [
    ["rect", { x: 2.2, y: 2.6, width: 11.6, height: 10.8, rx: 2 }],
    ["path", { d: "m5.4 8.2 1.8 1.8 3.6-3.8" }],
  ],
};

/**
 * Creates a crisp geometric SVG icon element (no HTML string parsing).
 * @param {Document} doc
 * @param {string} name
 * @param {{ size?: number, className?: string }} [opts]
 * @returns {SVGSVGElement}
 */
export function iconEl(doc, name, opts = {}) {
  const size = opts.size ?? 14;
  const svg = /** @type {SVGSVGElement} */ (doc.createElementNS(SVG_NS, "svg"));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", opts.className ? `ic ${opts.className}` : "ic");

  const defs = SHAPES[name] ?? SHAPES["pulse"] ?? [];
  for (const [tag, attrs] of defs) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.append(node);
  }
  return svg;
}

/**
 * Maps a batolin host identifier to its icon name.
 * @param {string | null | undefined} host
 * @returns {string}
 */
export function hostIconName(host) {
  if (!host) return "server";
  const h = host.toLowerCase();
  if (h === "dsh" || h.startsWith("dsh-") || h.includes("deepseek")) return "dsh";
  if (h.includes("codex") || h.includes("openai")) return "codex";
  if (h.includes("antigravity") || h.includes("gemini")) return "antigravity";
  if (h.includes("claude") || h.includes("anthropic")) return "claude";
  return "server";
}

/**
 * Maps a device name to a hardware icon (`mac` vs `server`).
 * @param {string | null | undefined} device
 * @returns {string}
 */
export function deviceIconName(device) {
  if (!device) return "mac";
  const d = device.toLowerCase();
  if (d.includes("linux") || d.includes("box") || d.includes("srv") || d.includes("node")) {
    return "server";
  }
  return "mac";
}

/**
 * Appends SVG icon primitives inside an existing SVG group at `(x, y)` scaled to `size`.
 * Used inside the Territory Canvas SVG so SVG nodes share the exact same icon grammar.
 * @param {Document} doc
 * @param {Element} parent
 * @param {string} name
 * @param {number} x
 * @param {number} y
 * @param {number} [size]
 * @param {string} [className]
 */
export function appendSvgIcon(doc, parent, name, x, y, size = 12, className = "svg-ic") {
  const g = doc.createElementNS(SVG_NS, "g");
  const scale = size / 16;
  g.setAttribute("transform", `translate(${x} ${y}) scale(${scale.toFixed(4)})`);
  g.setAttribute("class", className);
  g.setAttribute("fill", "none");
  g.setAttribute("stroke", "currentColor");
  g.setAttribute("stroke-width", "1.65");
  g.setAttribute("stroke-linecap", "round");
  g.setAttribute("stroke-linejoin", "round");
  const defs = SHAPES[name] ?? SHAPES["pulse"] ?? [];
  for (const [tag, attrs] of defs) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    g.append(node);
  }
  parent.append(g);
  return g;
}

/**
 * Shared D2 45-degree lineless flat comet-flame shapes (zero border, coral + lemon + trailing sparks).
 * Used across Canvas seat shoulders, rescue pills, Seat Drawer, and Overlay badges.
 * @param {Document} doc
 * @param {Element} host
 */
function populateRescueFlameNodes(doc, host) {
  const tilted = doc.createElementNS(SVG_NS, "g");
  tilted.setAttribute("transform", "translate(15 18.5) rotate(45) translate(-15 -18.5)");

  const outer = doc.createElementNS(SVG_NS, "path");
  outer.setAttribute(
    "d",
    "M15.2 2.4C18.0 7.0 23.2 11.8 23.2 19.2C23.2 24.7 19.5 28.6 14.8 28.6C10.1 28.6 6.6 24.8 6.6 19.5C6.6 15.2 8.9 12.0 10.7 10.0C10.4 12.2 11.3 13.6 12.3 13.9C11.4 10.1 12.9 5.8 15.2 2.4Z",
  );
  outer.setAttribute("fill", "#FF5A30");

  const core = doc.createElementNS(SVG_NS, "path");
  core.setAttribute(
    "d",
    "M15.0 14.4C16.9 17.0 18.7 19.2 18.7 22.4C18.7 24.9 17.0 26.8 14.8 26.8C12.6 26.8 11.0 25.0 11.0 22.5C11.0 20.3 12.5 18.4 13.4 17.3C13.3 18.5 13.9 19.3 14.5 19.5C14.1 17.8 14.4 16.0 15.0 14.4Z",
  );
  core.setAttribute("fill", "#FFD447");
  tilted.append(outer, core);

  const spark1 = doc.createElementNS(SVG_NS, "circle");
  spark1.setAttribute("cx", "26.5");
  spark1.setAttribute("cy", "7.5");
  spark1.setAttribute("r", "2.5");
  spark1.setAttribute("fill", "#FF8C2B");

  const spark2 = doc.createElementNS(SVG_NS, "circle");
  spark2.setAttribute("cx", "29.8");
  spark2.setAttribute("cy", "4.2");
  spark2.setAttribute("r", "1.45");
  spark2.setAttribute("fill", "#FFD447");

  host.append(tilted, spark1, spark2);
}

/**
 * Creates a standalone lineless flat D2 45° rescue flame `<svg>` for HTML buttons, badges, and drawers.
 * @param {Document} doc
 * @param {{ size?: number, className?: string }} [opts]
 * @returns {SVGSVGElement}
 */
export function rescueFlameEl(doc, opts = {}) {
  const size = opts.size ?? 16;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 34 34");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute(
    "class",
    opts.className ? `rescue-flame-svg ${opts.className}` : "rescue-flame-svg",
  );
  populateRescueFlameNodes(doc, svg);
  return svg;
}

/**
 * Appends the lineless flat D2 45° rescue flame inside an SVG container at `(x, y)` scaled to `size`.
 * @param {Document} doc
 * @param {Element} parent
 * @param {number} x
 * @param {number} y
 * @param {number} [size]
 * @param {string} [className]
 */
export function appendSvgRescueFlame(doc, parent, x, y, size = 26, className = "t-rescue-glyph") {
  const g = doc.createElementNS(SVG_NS, "g");
  const scale = size / 34;
  g.setAttribute("transform", `translate(${x} ${y}) scale(${scale.toFixed(4)})`);
  g.setAttribute("class", className);
  populateRescueFlameNodes(doc, g);
  parent.append(g);
  return g;
}
