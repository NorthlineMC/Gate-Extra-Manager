# Gate Manager UI Refactor Specification

**Direction:** Restrained, high-density infrastructure operations panel in the visual language of **GitHub**, **1Panel**, and **Proxmox VE** — crisp `1px` dividers, neutral surfaces, tabular monospace telemetry, and zero decorative chrome.

**System Source Files:**
- `web/src/index.css` — Dark & Light CSS custom properties, `@theme inline` tokens, base typography, tabular monospace & flat scrollbar rules.
- `web/src/components/ui/Primitives.tsx` — Complete UI primitive library (100% backward-compatible with legacy exports + new high-density infrastructure primitives).

This document is the authoritative UI contract for `@frontend-shell`, `@frontend-routing`, and `@frontend-ops`.

---

## 1. Color System & Brand Accent Justification

### Neutral Surfaces + Single Brand Accent
Dark and Light modes share the **exact same token names, hierarchy, radii, and spacing** — switching themes swaps only color values.

**Brand Accent Choice — Muted Steel Blue:**
- **Dark fill (`--accent`):** `#2f74c0` (contrast `4.79:1` against `#ffffff`, passing WCAG AA for 13px button text without neon glare); **Dark text/link (`--accent-fg`):** `#5b9ee3` (contrast `6.11:1` against `#141920`).
- **Light fill & text (`--accent` / `--accent-fg`):** `#0969da` (contrast `5.38:1` against `#ffffff`, crisp against both `#ffffff` and `#f6f8fa`).
- **Why this blue:** Neutral cool-graphite infrastructure panels need a single predictable action cue that never competes with semantic status colors (green = healthy, amber = degraded/warning, red = offline/danger). Low-saturation steel blue maintains high legibility over long operations sessions without looking like a consumer marketing site.

### Token Reference (`web/src/index.css`)

| Category | Token | Dark | Light | Usage |
| --- | --- | --- | --- | --- |
| **Canvas** | `--bg-canvas` | `#0d1117` | `#f6f8fa` | Page canvas behind panels |
| **Surface** | `--bg-surface` | `#141920` | `#ffffff` | Panels, tables, modals, sidebar, topbar |
| **Subtle** | `--bg-subtle` | `#1b212a` | `#f0f3f6` | PanelHeader, table `<th>`, modal header/footer, neutral Badge |
| **Hover** | `--bg-hover` / `--state-hover-bg` | `#212832` | `#eaeef2` | Table row hover, neutral button hover, sidebar hover |
| **Active** | `--bg-active` / `--state-active-bg` | `#28303c` | `#e1e6ec` | Pressed neutral controls |
| **Inset** | `--bg-inset` | `#0b0f14` | `#f6f8fa` | Inputs, selects, textareas, live console viewport, YAML editor |
| **Overlay** | `--bg-overlay` | `rgba(1, 4, 9, 0.58)` | `rgba(31, 35, 40, 0.44)` | Solid modal backdrop (NO `backdrop-blur`) |
| **Borders** | `--border-default` | `#2d343e` | `#d0d7de` | Primary `1px` panel/input/header dividers |
| | `--border-muted` | `#212730` | `#dce2e8` | Table row dividers, inner `KeyValueGrid` hairlines |
| | `--border-strong` | `#444d59` | `#afb8c1` | Interactive control hover borders |
| **Text** | `--text-primary` | `#e6edf3` | `#1f2328` | Titles, table values, active tab/nav |
| | `--text-secondary` | `#8b949e` | `#57606a` | Labels, table headers, secondary metadata |
| | `--text-muted` | `#6e7681` | `#6e7781` | Placeholders, timestamps, `—` empty placeholders |
| | `--text-disabled` | `#525a65` | `#8c959f` | Disabled labels/text |
| **Accent** | `--accent` | `#2f74c0` | `#0969da` | Primary buttons, active tab bar, active switch |
| | `--accent-hover` | `#3881cf` | `#085ec4` | Primary button hover |
| | `--accent-active` | `#2763a6` | `#0750a8` | Primary button active |
| | `--accent-fg` | `#5b9ee3` | `#0969da` | Links, active sidebar text/icon, accent Badge |
| | `--accent-subtle` | `rgba(76,141,214,0.12)` | `rgba(9,105,218,0.08)` | Active nav tint & accent Badge background |
| | `--focus-ring` | `rgba(76,141,214,0.48)` | `rgba(9,105,218,0.36)` | `focus-visible` 2px ring on all interactive controls |
| **Status** | `--status-ok` | `#3fb950` | `#1a7f37` | Online/running dots, healthy ping bars, success alerts |
| | `--status-warn` | `#d29922` | `#9a6700` | Warning/restarting dots, warning alerts |
| | `--status-danger` | `#f85149` | `#cf222e` | Offline/error dots, error alerts, danger buttons |
| | `--status-danger-solid` | `#cf3633` | `#cf222e` | Destructive `ConfirmModal` confirm button only |
| | `--status-neutral` | `#8b949e` | `#57606a` | Stopped/disabled dots |
| **Charts** | `--chart-grid` / `--chart-axis` | `#212730` / `#6e7681` | `#dce2e8` / `#6e7781` | Muted Recharts gridlines & axis ticks |
| | `--chart-series-1` / `-2` | `#5b9ee3` / `#8b949e` | `#0969da` / `#57606a` | Primary & secondary chart series |
| **Shadows** | `--shadow-modal` / `--shadow-popover` | minimal dark | minimal light | Floating modals and popovers ONLY |

### Interaction States
Every interactive element MUST use the shared state tokens:
- **Hover:** `--state-hover-bg` (`--bg-hover`) for neutral surfaces, `--accent-hover` for primary, `--border-strong` for outlined controls.
- **Active:** `--state-active-bg` (`--bg-active`) for neutral surfaces, `--accent-active` for primary.
- **Focus-visible:** `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]`.
- **Disabled:** `disabled:pointer-events-none disabled:opacity-[var(--state-disabled-opacity)]` (`0.48`).

---

## 2. Type Scale, Monospace & Spacing Scale

### Typography
| Role | Spec | Tailwind Class |
| --- | --- | --- |
| **Page title** (`PageHeader`) | `16px`, semibold, `24px` line-height | `text-[16px] font-semibold leading-6 tracking-[-0.01em]` |
| **Section / Panel title** (`SectionHeader`, `PanelHeader`) | `14px`, semibold, `20px` line-height | `text-[14px] font-semibold leading-5` |
| **Body / table cells / inputs / default buttons** | `13px`, normal/medium, `20px` line-height | `text-[13px] leading-5` |
| **Labels / table headers / metadata / small buttons** | `12px`, medium, `16px` line-height | `text-[12px] font-medium leading-4` |
| **Compact tags (`Badge`) / tab counts** | `11px`, medium, `16px` line-height | `text-[11px] font-medium leading-4` |
| **Technical data** (`MonoText` / `.tabular-mono`) | `font-mono tabular-nums` | **REQUIRED** for IPs, ports, bind addresses, PIDs, latency, counts, UUIDs, hashes, YAML, console logs |

### Spacing & Radius Scale
- **Spacing scale:** `4px` (`gap-1`), `8px` (`gap-2`), `12px` (`gap-3` / `p-3`), `16px` (`gap-4` / `p-4`).
- **Page container:** `p-4` (`16px`), vertical stack between sections `space-y-4` (`16px`).
- **Control heights:** Default `32px` (`h-8`), compact `28px` (`h-7`), table-row action `24px` (`h-6`).
- **Border radius:** Strictly `4px` (`rounded-[4px]`) for inputs, selects, badges, inline alerts, `xs`/`sm` buttons, table tags, avatars; `6px` (`rounded-[6px]`) for panels, cards, modals, `md` buttons, switch tracks. `rounded-full` is allowed **ONLY** for `≤8px` status dots and switch knobs.

---

## 3. Component Usage Rules (`web/src/components/ui/Primitives.tsx`)

| Export | Purpose & Rules |
| --- | --- |
| `PageHeader` | Single compact row at the top of every page: `title` (`16px`), optional short `meta`, optional `badge`, and right-aligned `actions`. Keep `meta` concise or omit it; no marketing blurbs. |
| `Toolbar` | Horizontal filter + action bar (`left` for search/filters/plain-text metadata, `right` / `actions` for buttons). Always right-align actions consistently. |
| `Panel` / `PanelHeader` / `PanelBody` | Primary flat container (`rounded-[6px]`, `1px` border). Pass `title`/`actions` for built-in header (`padding="none"` for tables/grids), or compose `<Panel><PanelHeader ... /><DataTable ... /></Panel>`. |
| `SectionHeader` | Flat `14px` section title with `1px` bottom divider to organize content without wrapping everything in nested cards. |
| `KeyValueGrid` | Dense 1px-divided key-value grid (`columns={1..4}`, `mono` per item). Preferred over KPI cards with decorative icons. |
| `DataTable` / `Th` / `Td` | High-density table (`~32px` row height, `12px` `Th`, `13px` `Td` with `mono`/`muted`/`nowrap`/`align`). Hover rows automatically use `--state-hover-bg`. |
| `UnderlineTabs` | GitHub-style horizontal underline tabs (`2px` `--accent` active bar, optional tabular `count`). Use for view/settings switching instead of pill segmented boxes. |
| `FormRow` | Standard form layout: `layout="left"` (`180px` label column + control column, stacks on mobile) or `layout="top"` for narrow modals/wizards. Supports `label`, `hint`, `error`, `required`, `labelWidth`. |
| `Button` | `variant`: `primary`, `secondary`, `outline`, `ghost`, `danger`, `danger-solid`. `size`: `xs` (24px), `sm` (28px), `md` (32px, default), `icon` (32×32). |
| `Input` / `Select` / `Textarea` | `32px` (`h-8`) compact controls on `--bg-inset`, `13px` text, optional `mono`, `label`, `hint`, `error`, `inputSize="sm"`. |
| `Toggle` (`Switch`) | Compact `32×18px` switch (`rounded-[6px]` track + `rounded-full` knob). Use inline in tables or inside `FormRow`. |
| `StatusDot` | **Default way to display status**: `6px` or `8px` dot + concise text (`ok` / `warn` / `danger` / `neutral` / `accent`). |
| `Badge` | Flat `4px` compact tag (`11px`). Use **sparingly** for short categorical labels (version, mode, port role). Never stack 3+ badges in one cell. |
| `InlineAlert` (`Banner`) | Flat `1px` bordered alert on `--bg-surface` with a `3px` semantic left border (`info` / `ok` / `warn` / `danger`). |
| `MonoText` | Inline `font-mono tabular-nums` wrapper for IPs, ports, PIDs, latency, counts, hashes. |
| `Modal` / `ConfirmModal` | Crisp `1px` border + `--shadow-modal` over solid `--bg-overlay` (no blur). Destructive confirmations use `danger` (`danger-solid` confirm CTA). |
| `EmptyState` | Plain muted icon (no colored box) + concise 13px title + optional 12px description + optional action. |
| `PingBars` | 5 vertical latency bars + tabular `ms`. Renders muted bars + `—` for `null`/`undefined`/offline/unknown. |
| `PlayerAvatar` / `Skeleton` | Flat `4px` offline head SVG; flat `--bg-hover` pulse block for loading states. |
| `Card` / `CardHeader` / `CardTitle` | Backward-compatible flat `6px` container aliases (prefer `Panel` + `PanelHeader` for new/refactored views). |

---

## 4. Layout & Interaction Rules

### Page Layout Template
Every standard page follows this exact vertical cadence (`space-y-4`):
```text
PageHeader   (16px title + optional short meta | right-aligned page actions)
InlineAlert  (optional: only when degraded, stopped, unsaved, or warning)
Toolbar      (optional: left filters / search / engine text | right actions)
Panel / DataTable / KeyValueGrid / UnderlineTabs
```

### Button Placement Rule
- **PageHeader & Toolbar:** All action buttons sit on the **right**, ordered secondary → primary from left to right (e.g., `[Refresh] [Validate] [Add Line]`).
- **One primary CTA per view:** At most one `variant="primary"` button in a header/toolbar/modal footer; secondary actions use `secondary` or `outline`; inline table row actions use `ghost` (`size="xs"`).
- **Modal & Form footers:** Right-aligned `[Cancel (secondary)] [Save / Confirm (primary or danger-solid)]`.
- **Sticky form save bar (Settings / Config):** Single bottom or header bar per tab — never duplicate Save buttons at both top and bottom of short forms.

### Form Layout Rule
- Use `FormRow` with `layout="left"` (`labelWidth="md"`) on desktop settings/configuration pages; use `layout="top"` inside narrow modals (`size="sm"` / `size="md"`) or multi-column grids (`grid-cols-2 gap-3`).
- Controls are `32px` (`h-8`) with `13px` text; labels are `12px` `--text-secondary`; validation errors appear inline directly below the offending field in `12px` `--status-danger`.
- Group related fields inside a single `Panel` separated by `1px` horizontal dividers (`divide-y divide-[var(--border-muted)]`) instead of wrapping every field group in its own card.

### Table Rule
- Wrap tables in `<Panel padding="none">` (with optional `<PanelHeader>`) or `<DataTable bordered>`.
- Row height ~`32px` (`Td` uses `h-8 py-1.5 px-3`); headers use `Th` (`12px`, `--bg-subtle`).
- Align numeric/latency/count columns right (`align="right"`) with `mono`; align action columns right (`align="right" nowrap`) with consistent `xs` `ghost` buttons or icon buttons.
- Use `—` (`--text-muted`) for unavailable/null metrics — never fabricate `0 ms` or empty blanks.

### Status Rule
- **Running / connection / health state:** Always use `StatusDot` (dot + plain text, e.g., `● 运行中`, `● 已停止`, `● 已连接`). Never render status as pill badges.
- **Static metadata (mode, engine, edition):** Prefer plain text (`12px`–`13px`) or `MonoText`. Use `Badge` only when visual scanning genuinely benefits (e.g., port role tag, active version, conflict warning).
- **Four Port Roles:** Whenever ports are shown (Setup, Overview, Listeners, Settings), explicitly label their role:
  1. `Web 管理面板端口`
  2. `Gate 管理 API 端口` (default `127.0.0.1:9090`, loopback-only warning if exposed)
  3. `Minecraft 代理监听端口`
  4. `目标服务器端口`

### Recharts Styling Rule
- **Strokes:** Thin `1.5px` solid lines (`strokeWidth={1.5}`), `dot={false}`, `activeDot={{ r: 3 }}`.
- **Colors:** Use CSS tokens (`var(--chart-series-1)`, `var(--chart-series-2)`, `var(--chart-series-3)`).
- **Area fills:** **NO `<linearGradient>`**! Either use `<LineChart>` or flat fill (`fill="var(--chart-series-1)" fillOpacity={0.10}`).
- **Grid & axes:** `<CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />`, axis ticks `11px` `font-mono` `fill="var(--chart-axis)"`, no axis lines (`axisLine={false} tickLine={false}`).
- **Tooltip:** Flat `rounded-[6px]` `border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-popover)]` with `12px` `font-mono tabular-nums` values.

---

## 5. Do-Not List

- **DO NOT** use CSS gradients (`linear-gradient`, `radial-gradient`, `bg-gradient-*`) anywhere — including charts, buttons, banners, and loading skeletons.
- **DO NOT** use `backdrop-blur-*` / glassmorphism or semi-transparent frosted headers/modals.
- **DO NOT** use neon glow shadows, colored glows, or decorative `shadow-lg`/`shadow-xl` on cards, panels, or buttons (shadows are restricted strictly to `--shadow-modal` and `--shadow-popover`).
- **DO NOT** use `rounded-xl`, `rounded-2xl`, or `rounded-full` (except `≤8px` status dots and switch knobs).
- **DO NOT** use colorful/tinted card backgrounds or rainbow accent palettes (purple/cyan/emerald mixed accents). Stick to neutral surfaces + the single steel-blue `--accent` + semantic status colors only where meaning requires them.
- **DO NOT** wrap icons inside decorative colored rounded squares/circles (e.g., KPI icon badges or empty-state icon boxes).
- **DO NOT** nest cards inside cards — use `1px` dividers (`border-t` / `divide-y`), `SectionHeader`, `KeyValueGrid`, and `DataTable`.
- **DO NOT** display fake metrics (`0 ms`, synthetic telemetry curves, or contradictory runtime/API status). Display `—` when a value is unavailable.
- **DO NOT** truncate the sidebar brand title (`Gate Manager` must render completely at default sidebar width).
