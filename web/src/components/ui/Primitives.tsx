import React, { useEffect } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  X,
} from 'lucide-react';
import { cn } from '../../lib/cn';

export { cn };

/* ============================================================================
 * PageHeader — Single compact row: title + optional short meta + right actions
 * ============================================================================ */

export interface PageHeaderProps {
  title: React.ReactNode;
  meta?: React.ReactNode;
  subtitle?: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  bordered?: boolean;
  className?: string;
}

export function PageHeader({
  title,
  meta,
  subtitle,
  description,
  badge,
  actions,
  bordered = true,
  className,
}: PageHeaderProps) {
  const secondaryText = meta ?? subtitle ?? description;
  return (
    <header
      className={cn(
        'flex flex-wrap items-center justify-between gap-3',
        bordered && 'border-b border-[var(--border-default)] pb-3 mb-4',
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="m-0 truncate text-[16px] font-semibold leading-6 tracking-[-0.01em] text-[var(--text-primary)]">
            {title}
          </h1>
          {badge && <span className="shrink-0">{badge}</span>}
        </div>
        {secondaryText && (
          <span className="truncate text-[12px] leading-5 text-[var(--text-secondary)]">
            {secondaryText}
          </span>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}

/* ============================================================================
 * Toolbar — Compact horizontal bar with consistent right-aligned actions
 * ============================================================================ */

export interface ToolbarProps extends React.HTMLAttributes<HTMLDivElement> {
  left?: React.ReactNode;
  right?: React.ReactNode;
  actions?: React.ReactNode;
  bordered?: boolean;
}

export function Toolbar({
  left,
  right,
  actions,
  bordered = false,
  className,
  children,
  ...props
}: ToolbarProps) {
  const rightSlot = right ?? actions;
  const hasSlots = left !== undefined || rightSlot !== undefined;

  return (
    <div
      className={cn(
        'flex min-h-8 flex-wrap items-center justify-between gap-2',
        bordered && 'border-b border-[var(--border-default)] pb-2.5',
        className,
      )}
      {...props}
    >
      {hasSlots ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">{left}</div>
          {rightSlot !== undefined && (
            <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
              {rightSlot}
            </div>
          )}
        </>
      ) : (
        children
      )}
    </div>
  );
}

/* ============================================================================
 * Panel, PanelHeader, PanelBody, Card, CardHeader, CardTitle, SectionHeader
 * ============================================================================ */

const PADDING_MAP = {
  none: '',
  sm: 'p-3',
  md: 'p-4',
} as const;

export interface PanelHeaderProps {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

export function PanelHeader({
  title,
  subtitle,
  meta,
  actions,
  action,
  className,
  children,
}: PanelHeaderProps) {
  const rightSlot = actions ?? action;
  const sub = subtitle ?? meta;

  if (children !== undefined && title === undefined && rightSlot === undefined) {
    return (
      <div
        className={cn(
          'flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2',
          className,
        )}
      >
        {children}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2',
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {title !== undefined && (
          <h3 className="m-0 truncate text-[14px] font-semibold leading-5 text-[var(--text-primary)]">
            {title}
          </h3>
        )}
        {sub !== undefined && (
          <span className="truncate text-[12px] leading-4 text-[var(--text-secondary)]">
            {sub}
          </span>
        )}
        {children}
      </div>
      {rightSlot !== undefined && (
        <div className="flex shrink-0 items-center gap-2">{rightSlot}</div>
      )}
    </div>
  );
}

export interface PanelProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  padding?: 'none' | 'sm' | 'md';
  bodyClassName?: string;
}

export function Panel({
  title,
  subtitle,
  meta,
  actions,
  padding,
  className,
  bodyClassName,
  children,
  ...props
}: PanelProps) {
  const hasHeader =
    title !== undefined ||
    subtitle !== undefined ||
    meta !== undefined ||
    actions !== undefined;

  const resolvedPadding = padding ?? (hasHeader ? 'md' : 'none');

  return (
    <div
      className={cn(
        'overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)]',
        className,
      )}
      {...props}
    >
      {hasHeader && (
        <PanelHeader
          title={title}
          subtitle={subtitle}
          meta={meta}
          actions={actions}
        />
      )}
      {hasHeader || resolvedPadding !== 'none' || bodyClassName ? (
        <div className={cn(PADDING_MAP[resolvedPadding], bodyClassName)}>
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

export interface PanelBodyProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md';
}

export function PanelBody({
  padding = 'md',
  className,
  children,
  ...props
}: PanelBodyProps) {
  return (
    <div className={cn(PADDING_MAP[padding], className)} {...props}>
      {children}
    </div>
  );
}

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  padding?: 'none' | 'sm' | 'md';
}

export const Card: React.FC<CardProps> = ({
  className,
  elevated,
  padding = 'none',
  ...props
}) => (
  <div
    className={cn(
      'rounded-[6px] border border-[var(--border-default)]',
      elevated ? 'bg-[var(--bg-subtle)]' : 'bg-[var(--bg-surface)]',
      PADDING_MAP[padding],
      className,
    )}
    {...props}
  />
);

export const CardHeader: React.FC<{
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  action?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}> = ({ title, subtitle, action, actions, className, children }) => {
  const rightSlot = action ?? actions;

  if (children !== undefined && title === undefined && rightSlot === undefined) {
    return (
      <div
        className={cn(
          'flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2',
          className,
        )}
      >
        {children}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2',
        className,
      )}
    >
      <div className="min-w-0">
        {title !== undefined && (
          <h3 className="m-0 truncate text-[14px] font-semibold leading-5 text-[var(--text-primary)]">
            {title}
          </h3>
        )}
        {subtitle !== undefined && (
          <p className="m-0 mt-0.5 text-[12px] leading-4 text-[var(--text-secondary)]">
            {subtitle}
          </p>
        )}
        {children}
      </div>
      {rightSlot && <div className="flex shrink-0 items-center gap-2">{rightSlot}</div>}
    </div>
  );
};

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement>> = ({
  className,
  children,
  ...props
}) => (
  <h3
    className={cn(
      'm-0 text-[14px] font-semibold leading-5 text-[var(--text-primary)]',
      className,
    )}
    {...props}
  >
    {children}
  </h3>
);

export interface SectionHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  description?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  action?: React.ReactNode;
  bordered?: boolean;
  className?: string;
}

export function SectionHeader({
  title,
  subtitle,
  description,
  meta,
  actions,
  action,
  bordered = true,
  className,
}: SectionHeaderProps) {
  const sub = subtitle ?? description ?? meta;
  const rightSlot = actions ?? action;
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-2',
        bordered && 'border-b border-[var(--border-default)] pb-2',
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="m-0 text-[14px] font-semibold leading-5 text-[var(--text-primary)]">
          {title}
        </h2>
        {sub && (
          <p className="m-0 mt-0.5 text-[12px] leading-4 text-[var(--text-secondary)]">
            {sub}
          </p>
        )}
      </div>
      {rightSlot && (
        <div className="flex shrink-0 items-center gap-2">{rightSlot}</div>
      )}
    </div>
  );
}

/* ============================================================================
 * StatusDot — Primary indicator for running / online / stopped states
 * ============================================================================ */

export type StatusTone = 'ok' | 'warn' | 'danger' | 'neutral' | 'accent';

export interface StatusDotProps {
  status?: StatusTone;
  tone?: StatusTone;
  label?: React.ReactNode;
  children?: React.ReactNode;
  size?: 'sm' | 'md';
  pulse?: boolean;
  mono?: boolean;
  className?: string;
}

const DOT_COLORS: Record<StatusTone, string> = {
  ok: 'bg-[var(--status-ok)]',
  warn: 'bg-[var(--status-warn)]',
  danger: 'bg-[var(--status-danger)]',
  neutral: 'bg-[var(--status-neutral)]',
  accent: 'bg-[var(--accent)]',
};

export function StatusDot({
  status,
  tone,
  label,
  children,
  size = 'md',
  pulse = false,
  mono = false,
  className,
}: StatusDotProps) {
  const resolved: StatusTone = status ?? tone ?? 'neutral';
  const text = label ?? children;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-medium leading-4',
        resolved === 'neutral'
          ? 'text-[var(--text-secondary)]'
          : 'text-[var(--text-primary)]',
        mono && 'font-mono tabular-nums',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-block shrink-0 rounded-full',
          size === 'sm' ? 'h-1.5 w-1.5' : 'h-2 w-2',
          DOT_COLORS[resolved],
          pulse && 'animate-ops-pulse',
        )}
      />
      {text !== undefined && text !== null && <span>{text}</span>}
    </span>
  );
}

/* ============================================================================
 * Badge — Flat 4px compact tag (used sparingly; NEVER rounded-full pills)
 * ============================================================================ */

export type BadgeVariant =
  | 'default'
  | 'neutral'
  | 'accent'
  | 'info'
  | 'ok'
  | 'success'
  | 'warn'
  | 'warning'
  | 'danger'
  | 'error'
  // Legacy variant names kept for full compile/runtime compatibility
  | 'emerald'
  | 'cyan'
  | 'violet'
  | 'amber'
  | 'red'
  | 'blue';

const BADGE_STYLES: Record<BadgeVariant, string> = {
  default:
    'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  neutral:
    'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  accent:
    'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-fg)]',
  info:
    'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-fg)]',
  ok: 'border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]',
  success:
    'border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]',
  warn: 'border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn)]',
  warning:
    'border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn)]',
  danger:
    'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  error:
    'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  // Restrained mappings for legacy names (no neon / rainbow drift)
  emerald:
    'border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]',
  cyan:
    'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-fg)]',
  blue:
    'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-fg)]',
  violet:
    'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]',
  amber:
    'border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn)]',
  red: 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};

const BADGE_DOT_COLORS: Record<BadgeVariant, string> = {
  default: 'bg-[var(--status-neutral)]',
  neutral: 'bg-[var(--status-neutral)]',
  accent: 'bg-[var(--accent)]',
  info: 'bg-[var(--accent)]',
  ok: 'bg-[var(--status-ok)]',
  success: 'bg-[var(--status-ok)]',
  warn: 'bg-[var(--status-warn)]',
  warning: 'bg-[var(--status-warn)]',
  danger: 'bg-[var(--status-danger)]',
  error: 'bg-[var(--status-danger)]',
  emerald: 'bg-[var(--status-ok)]',
  cyan: 'bg-[var(--accent)]',
  blue: 'bg-[var(--accent)]',
  violet: 'bg-[var(--status-neutral)]',
  amber: 'bg-[var(--status-warn)]',
  red: 'bg-[var(--status-danger)]',
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  dot?: boolean;
  pulse?: boolean;
  mono?: boolean;
  children: React.ReactNode;
}

export const Badge: React.FC<BadgeProps> = ({
  variant = 'neutral',
  dot = false,
  pulse = false,
  mono = false,
  className,
  children,
  ...props
}) => (
  <span
    className={cn(
      'inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
      BADGE_STYLES[variant],
      mono && 'font-mono tabular-nums',
      className,
    )}
    {...props}
  >
    {dot && (
      <span
        aria-hidden="true"
        className={cn(
          'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
          BADGE_DOT_COLORS[variant],
          pulse && 'animate-ops-pulse',
        )}
      />
    )}
    {children}
  </span>
);

/* ============================================================================
 * MonoText — Tabular monospace text for IPs, ports, PIDs, latency, counts
 * ============================================================================ */

export interface MonoTextProps extends React.HTMLAttributes<HTMLSpanElement> {
  muted?: boolean;
  size?: 'xs' | 'sm' | 'md';
}

const MONO_SIZES = {
  xs: 'text-[11px] leading-4',
  sm: 'text-[12px] leading-4',
  md: 'text-[13px] leading-5',
} as const;

export function MonoText({
  muted = false,
  size = 'sm',
  className,
  children,
  ...props
}: MonoTextProps) {
  return (
    <span
      className={cn(
        'font-mono tabular-nums',
        MONO_SIZES[size],
        muted ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]',
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

/* ============================================================================
 * Button — Flat, crisp 4px–6px radius, token-defined hover/active/focus states
 * ============================================================================ */

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'outline'
  | 'ghost'
  | 'danger'
  | 'danger-solid';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'border-[var(--accent)] bg-[var(--accent)] text-[var(--text-on-accent)] hover:border-[var(--accent-hover)] hover:bg-[var(--accent-hover)] active:border-[var(--accent-active)] active:bg-[var(--accent-active)]',
  secondary:
    'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--state-hover-bg)] active:bg-[var(--state-active-bg)]',
  outline:
    'border-[var(--border-default)] bg-transparent text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--state-hover-bg)] active:bg-[var(--state-active-bg)]',
  ghost:
    'border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] active:bg-[var(--state-active-bg)]',
  danger:
    'border-[var(--status-danger-border)] bg-[var(--bg-surface)] text-[var(--status-danger)] hover:border-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] active:bg-[var(--status-danger-bg)]',
  'danger-solid':
    'border-[var(--status-danger-solid)] bg-[var(--status-danger-solid)] text-white hover:border-[var(--status-danger-solid-hover)] hover:bg-[var(--status-danger-solid-hover)] active:bg-[var(--status-danger-solid-hover)]',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-6 rounded-[4px] px-2 text-[12px] gap-1',
  sm: 'h-7 rounded-[4px] px-2.5 text-[12px] gap-1.5',
  md: 'h-8 rounded-[6px] px-3 text-[13px] gap-1.5',
  icon: 'h-8 w-8 rounded-[6px] p-0',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = 'secondary',
      size = 'md',
      loading = false,
      disabled,
      leftIcon,
      rightIcon,
      className,
      type = 'button',
      children,
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={cn(
          'inline-flex shrink-0 cursor-pointer items-center justify-center border font-medium whitespace-nowrap select-none transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-0',
          'disabled:pointer-events-none disabled:opacity-[var(--state-disabled-opacity)]',
          BUTTON_VARIANTS[variant],
          BUTTON_SIZES[size],
          className,
        )}
        {...props}
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : leftIcon ? (
          <span className="inline-flex shrink-0">{leftIcon}</span>
        ) : null}
        {children}
        {!loading && rightIcon ? (
          <span className="inline-flex shrink-0">{rightIcon}</span>
        ) : null}
      </button>
    );
  },
);

/* ============================================================================
 * KeyValueGrid — Dense 1px-divided Proxmox / 1Panel style summary strip
 * ============================================================================ */

export interface KeyValueItem {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  mono?: boolean;
  span?: 1 | 2;
}

export interface KeyValueGridProps {
  items: KeyValueItem[];
  columns?: 1 | 2 | 3 | 4;
  bordered?: boolean;
  dense?: boolean;
  className?: string;
}

const KV_COLS: Record<1 | 2 | 3 | 4, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid-cols-2 lg:grid-cols-4',
};

export function KeyValueGrid({
  items,
  columns = 2,
  bordered = true,
  dense = false,
  className,
}: KeyValueGridProps) {
  return (
    <dl
      className={cn(
        'm-0 grid gap-px bg-[var(--border-muted)]',
        KV_COLS[columns],
        bordered &&
          'overflow-hidden rounded-[6px] border border-[var(--border-default)]',
        className,
      )}
    >
      {items.map((item, idx) => (
        <div
          key={idx}
          className={cn(
            'min-w-0 bg-[var(--bg-surface)]',
            dense ? 'px-3 py-2' : 'px-3.5 py-2.5',
            item.span === 2 && 'sm:col-span-2',
          )}
        >
          <dt className="truncate text-[12px] font-medium leading-4 text-[var(--text-secondary)]">
            {item.label}
          </dt>
          <dd
            className={cn(
              'm-0 mt-1 break-words text-[13px] font-medium leading-5 text-[var(--text-primary)]',
              item.mono && 'font-mono tabular-nums',
            )}
          >
            {item.value}
          </dd>
          {item.hint && (
            <div className="mt-0.5 text-[12px] leading-4 text-[var(--text-muted)]">
              {item.hint}
            </div>
          )}
        </div>
      ))}
    </dl>
  );
}

/* ============================================================================
 * DataTable, Th, Td — Compact ~32px row high-density infrastructure table
 * ============================================================================ */

export interface DataTableProps extends React.HTMLAttributes<HTMLDivElement> {
  bordered?: boolean;
  tableClassName?: string;
}

export function DataTable({
  bordered = false,
  tableClassName,
  className,
  children,
  ...props
}: DataTableProps) {
  return (
    <div
      className={cn(
        'w-full overflow-x-auto',
        bordered &&
          'rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)]',
        className,
      )}
      {...props}
    >
      <table
        className={cn(
          'w-full border-collapse text-left text-[13px] [&_tbody_tr:last-child_td]:border-b-0 [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-[var(--state-hover-bg)]',
          tableClassName,
        )}
      >
        {children}
      </table>
    </div>
  );
}

export interface ThProps extends React.ThHTMLAttributes<HTMLTableCellElement> {
  align?: 'left' | 'center' | 'right';
}

export function Th({
  align = 'left',
  className,
  children,
  ...props
}: ThProps) {
  return (
    <th
      className={cn(
        'h-8 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[12px] font-medium leading-4 whitespace-nowrap select-none text-[var(--text-secondary)]',
        align === 'center' && 'text-center',
        align === 'right' && 'text-right',
        className,
      )}
      {...props}
    >
      {children}
    </th>
  );
}

export interface TdProps extends React.TdHTMLAttributes<HTMLTableCellElement> {
  mono?: boolean;
  muted?: boolean;
  nowrap?: boolean;
  align?: 'left' | 'center' | 'right';
}

export function Td({
  mono = false,
  muted = false,
  nowrap = false,
  align = 'left',
  className,
  children,
  ...props
}: TdProps) {
  return (
    <td
      className={cn(
        'h-8 border-b border-[var(--border-muted)] px-3 py-1.5 align-middle text-[13px] leading-5',
        muted ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]',
        mono && 'font-mono tabular-nums',
        nowrap && 'whitespace-nowrap',
        align === 'center' && 'text-center',
        align === 'right' && 'text-right',
        className,
      )}
      {...props}
    >
      {children}
    </td>
  );
}

/* ============================================================================
 * UnderlineTabs — GitHub-style horizontal underline navigation
 * ============================================================================ */

export interface UnderlineTabItem {
  id: string;
  label: React.ReactNode;
  count?: number | string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

export interface UnderlineTabsProps {
  tabs: UnderlineTabItem[];
  activeId: string;
  onChange: (id: string) => void;
  className?: string;
}

export function UnderlineTabs({
  tabs,
  activeId,
  onChange,
  className,
}: UnderlineTabsProps) {
  return (
    <div
      role="tablist"
      className={cn(
        'flex items-center gap-1 overflow-x-auto border-b border-[var(--border-default)]',
        className,
      )}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeId;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
            className={cn(
              'relative inline-flex h-9 items-center gap-1.5 px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]',
              'disabled:pointer-events-none disabled:opacity-[var(--state-disabled-opacity)]',
              isActive
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            {tab.icon && <span className="inline-flex shrink-0">{tab.icon}</span>}
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span className="inline-flex items-center rounded-[4px] border border-[var(--border-muted)] bg-[var(--bg-subtle)] px-1.5 py-0 font-mono text-[11px] leading-4 tabular-nums text-[var(--text-secondary)]">
                {tab.count}
              </span>
            )}
            {isActive && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[var(--accent)]"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ============================================================================
 * FormRow & Form Controls (Input, Textarea, Select, Toggle / Switch)
 * ============================================================================ */

export interface FormRowProps {
  label: React.ReactNode;
  htmlFor?: string;
  description?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  layout?: 'left' | 'top';
  labelWidth?: 'sm' | 'md' | 'lg';
  className?: string;
  children: React.ReactNode;
}

const LABEL_WIDTH_GRID = {
  sm: 'sm:grid-cols-[140px_minmax(0,1fr)]',
  md: 'sm:grid-cols-[180px_minmax(0,1fr)]',
  lg: 'sm:grid-cols-[220px_minmax(0,1fr)]',
} as const;

export function FormRow({
  label,
  htmlFor,
  description,
  hint,
  error,
  required = false,
  layout = 'left',
  labelWidth = 'md',
  className,
  children,
}: FormRowProps) {
  const helper = hint ?? description;

  if (layout === 'top') {
    return (
      <div className={cn('flex flex-col gap-1', className)}>
        <label
          htmlFor={htmlFor}
          className="text-[12px] font-medium leading-4 text-[var(--text-secondary)]"
        >
          {label}
          {required && (
            <span className="ml-0.5 text-[var(--status-danger)]" aria-hidden="true">
              *
            </span>
          )}
        </label>
        <div className="min-w-0">{children}</div>
        {error ? (
          <p className="m-0 text-[12px] leading-4 text-[var(--status-danger)]">
            {error}
          </p>
        ) : helper ? (
          <p className="m-0 text-[12px] leading-4 text-[var(--text-muted)]">
            {helper}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-1.5 sm:items-start sm:gap-4',
        LABEL_WIDTH_GRID[labelWidth],
        className,
      )}
    >
      <div className="min-w-0 sm:pt-1.5">
        <label
          htmlFor={htmlFor}
          className="block text-[12px] font-medium leading-4 text-[var(--text-secondary)]"
        >
          {label}
          {required && (
            <span className="ml-0.5 text-[var(--status-danger)]" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {description && !hint && (
          <p className="m-0 mt-0.5 text-[12px] leading-4 text-[var(--text-muted)]">
            {description}
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-1">
        {children}
        {error ? (
          <p className="m-0 text-[12px] leading-4 text-[var(--status-danger)]">
            {error}
          </p>
        ) : hint ? (
          <p className="m-0 text-[12px] leading-4 text-[var(--text-muted)]">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  );
}

const FIELD_BASE =
  'rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-inset)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-[var(--state-disabled-opacity)]';

function FieldWrapper({
  label,
  hint,
  error,
  htmlFor,
  className,
  children,
}: {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}) {
  if (!label && !hint && !error) {
    return <>{children}</>;
  }
  return (
    <div className={cn('space-y-1', className)}>
      {label && (
        <label
          htmlFor={htmlFor}
          className="block text-[12px] font-medium leading-4 text-[var(--text-secondary)]"
        >
          {label}
        </label>
      )}
      {children}
      {error ? (
        <p className="m-0 text-[12px] leading-4 text-[var(--status-danger)]">
          {error}
        </p>
      ) : hint ? (
        <p className="m-0 text-[12px] leading-4 text-[var(--text-muted)]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  mono?: boolean;
  inputSize?: 'sm' | 'md';
  wrapperClassName?: string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  function Input(
    {
      label,
      hint,
      error,
      mono = false,
      inputSize = 'md',
      wrapperClassName,
      className,
      id,
      ...props
    },
    ref,
  ) {
    return (
      <FieldWrapper
        label={label}
        hint={hint}
        error={error}
        htmlFor={id}
        className={wrapperClassName}
      >
        <input
          ref={ref}
          id={id}
          aria-invalid={error ? true : undefined}
          className={cn(
            FIELD_BASE,
            'w-full',
            inputSize === 'sm' ? 'h-7 px-2 text-[12px]' : 'h-8 px-2.5 text-[13px]',
            mono && 'font-mono tabular-nums',
            error && 'border-[var(--status-danger)] focus:border-[var(--status-danger)]',
            className,
          )}
          {...props}
        />
      </FieldWrapper>
    );
  },
);
Input.displayName = 'Input';

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  mono?: boolean;
  wrapperClassName?: string;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea(
    {
      label,
      hint,
      error,
      mono = false,
      wrapperClassName,
      className,
      id,
      ...props
    },
    ref,
  ) {
    return (
      <FieldWrapper
        label={label}
        hint={hint}
        error={error}
        htmlFor={id}
        className={wrapperClassName}
      >
        <textarea
          ref={ref}
          id={id}
          aria-invalid={error ? true : undefined}
          className={cn(
            FIELD_BASE,
            'w-full resize-y px-2.5 py-2 leading-5',
            mono && 'font-mono tabular-nums text-[12px]',
            error && 'border-[var(--status-danger)] focus:border-[var(--status-danger)]',
            className,
          )}
          {...props}
        />
      </FieldWrapper>
    );
  },
);
Textarea.displayName = 'Textarea';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  mono?: boolean;
  inputSize?: 'sm' | 'md';
  options?: SelectOption[];
  fullWidth?: boolean;
  wrapperClassName?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  function Select(
    {
      label,
      hint,
      error,
      mono = false,
      inputSize = 'md',
      options,
      fullWidth,
      wrapperClassName,
      className,
      id,
      children,
      ...props
    },
    ref,
  ) {
    const stretch = fullWidth ?? Boolean(label || hint || error);
    return (
      <FieldWrapper
        label={label}
        hint={hint}
        error={error}
        htmlFor={id}
        className={wrapperClassName}
      >
        <select
          ref={ref}
          id={id}
          aria-invalid={error ? true : undefined}
          className={cn(
            FIELD_BASE,
            stretch && 'w-full',
            inputSize === 'sm' ? 'h-7 px-2 text-[12px]' : 'h-8 px-2.5 text-[13px]',
            mono && 'font-mono tabular-nums',
            error && 'border-[var(--status-danger)] focus:border-[var(--status-danger)]',
            className,
          )}
          {...props}
        >
          {options
            ? options.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  disabled={opt.disabled}
                >
                  {opt.label}
                </option>
              ))
            : children}
        </select>
      </FieldWrapper>
    );
  },
);
Select.displayName = 'Select';

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: React.ReactNode;
  description?: React.ReactNode;
  id?: string;
  className?: string;
}

export const Toggle: React.FC<ToggleProps> = ({
  checked,
  onChange,
  disabled = false,
  label,
  description,
  id,
  className,
}) => {
  const switchControl = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={cn(
        'relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-[6px] border p-[2px] transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        'disabled:pointer-events-none disabled:opacity-[var(--state-disabled-opacity)]',
        checked
          ? 'border-[var(--accent)] bg-[var(--accent)]'
          : 'border-[var(--border-default)] bg-[var(--bg-hover)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-block h-[12px] w-[12px] shrink-0 rounded-full bg-white transition-transform',
          checked ? 'translate-x-[14px]' : 'translate-x-0',
        )}
      />
    </button>
  );

  if (!label && !description) {
    return (
      <span className={cn('inline-flex items-center', className)}>
        {switchControl}
      </span>
    );
  }

  return (
    <div
      className={cn(
        'flex items-start justify-between gap-4',
        disabled && 'opacity-[var(--state-disabled-opacity)]',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        {label && (
          <label
            htmlFor={id}
            onClick={() => !id && !disabled && onChange(!checked)}
            className={cn(
              'block text-[13px] font-medium leading-5 text-[var(--text-primary)]',
              !disabled && 'cursor-pointer',
            )}
          >
            {label}
          </label>
        )}
        {description && (
          <p className="m-0 mt-0.5 text-[12px] leading-4 text-[var(--text-secondary)]">
            {description}
          </p>
        )}
      </div>
      <div className="shrink-0 pt-0.5">{switchControl}</div>
    </div>
  );
};

export type SwitchProps = ToggleProps;
export const Switch = Toggle;

/* ============================================================================
 * InlineAlert & Banner — Flat left-border alert (no tinted hero blocks)
 * ============================================================================ */

export type InlineAlertVariant =
  | 'info'
  | 'ok'
  | 'success'
  | 'warn'
  | 'warning'
  | 'danger'
  | 'error'
  | 'lite';

export type BannerVariant = InlineAlertVariant;

export interface InlineAlertProps {
  variant?: InlineAlertVariant;
  title?: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  onDismiss?: () => void;
  compact?: boolean;
  className?: string;
}

export type BannerProps = InlineAlertProps;

const ALERT_STYLES: Record<
  InlineAlertVariant,
  { border: string; iconColor: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  info: {
    border: 'border-l-[var(--accent)]',
    iconColor: 'text-[var(--accent-fg)]',
    Icon: Info,
  },
  lite: {
    border: 'border-l-[var(--accent)]',
    iconColor: 'text-[var(--accent-fg)]',
    Icon: Info,
  },
  ok: {
    border: 'border-l-[var(--status-ok)]',
    iconColor: 'text-[var(--status-ok)]',
    Icon: CheckCircle2,
  },
  success: {
    border: 'border-l-[var(--status-ok)]',
    iconColor: 'text-[var(--status-ok)]',
    Icon: CheckCircle2,
  },
  warn: {
    border: 'border-l-[var(--status-warn)]',
    iconColor: 'text-[var(--status-warn)]',
    Icon: AlertTriangle,
  },
  warning: {
    border: 'border-l-[var(--status-warn)]',
    iconColor: 'text-[var(--status-warn)]',
    Icon: AlertTriangle,
  },
  danger: {
    border: 'border-l-[var(--status-danger)]',
    iconColor: 'text-[var(--status-danger)]',
    Icon: AlertCircle,
  },
  error: {
    border: 'border-l-[var(--status-danger)]',
    iconColor: 'text-[var(--status-danger)]',
    Icon: AlertCircle,
  },
};

export function InlineAlert({
  variant = 'info',
  title,
  description,
  children,
  action,
  onDismiss,
  compact = false,
  className,
}: InlineAlertProps) {
  const { border, iconColor, Icon } = ALERT_STYLES[variant];
  return (
    <div
      role={variant === 'danger' || variant === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex flex-wrap items-start justify-between gap-3 rounded-[4px] border border-[var(--border-default)] border-l-[3px] bg-[var(--bg-surface)]',
        compact ? 'px-3 py-2' : 'px-3.5 py-2.5',
        border,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', iconColor)} />
        <div className="min-w-0 flex-1 text-[12px] leading-5">
          {title && (
            <div className="font-semibold text-[var(--text-primary)]">{title}</div>
          )}
          {description && (
            <div className="text-[var(--text-secondary)]">{description}</div>
          )}
          {children && (
            <div className="text-[var(--text-secondary)]">{children}</div>
          )}
        </div>
      </div>
      {(action || onDismiss) && (
        <div className="flex shrink-0 items-center gap-2 self-center">
          {action}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss"
              className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export const Banner: React.FC<BannerProps> = (props) => <InlineAlert {...props} />;

/* ============================================================================
 * Modal & ConfirmModal — Solid overlay (NO backdrop-blur), crisp 1px border
 * ============================================================================ */

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  description?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

const MODAL_WIDTHS = {
  sm: 'max-w-[420px]',
  md: 'max-w-[540px]',
  lg: 'max-w-[680px]',
  xl: 'max-w-[860px]',
} as const;

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  description,
  size = 'md',
  children,
  footer,
  className,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const sub = subtitle ?? description;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          'flex max-h-[88vh] w-full flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-modal)]',
          MODAL_WIDTHS[size],
          className,
        )}
      >
        {(title !== undefined || sub !== undefined) && (
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-3">
            <div className="min-w-0">
              {title !== undefined && (
                <h2 className="m-0 text-[14px] font-semibold leading-5 text-[var(--text-primary)]">
                  {title}
                </h2>
              )}
              {sub !== undefined && (
                <p className="m-0 mt-0.5 text-[12px] leading-4 text-[var(--text-secondary)]">
                  {sub}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--state-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-2.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

export interface ConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: React.ReactNode;
  description?: React.ReactNode;
  message?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  variant?: 'primary' | 'danger';
  loading?: boolean;
  children?: React.ReactNode;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  onClose,
  onConfirm,
  title,
  description,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  variant,
  loading = false,
  children,
}) => {
  const isDanger = variant === 'danger' || danger;
  const body = description ?? message;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={isDanger ? 'danger-solid' : 'primary'}
            onClick={() => void onConfirm()}
            loading={loading}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {body && (
        <p className="m-0 text-[13px] leading-5 text-[var(--text-secondary)]">
          {body}
        </p>
      )}
      {children}
    </Modal>
  );
};

/* ============================================================================
 * EmptyState, PingBars, PlayerAvatar, Skeleton
 * ============================================================================ */

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
}) => (
  <div
    className={cn(
      'flex flex-col items-center justify-center text-center',
      compact ? 'px-4 py-6' : 'px-6 py-10',
      className,
    )}
  >
    {icon && (
      <div className="mb-2 text-[var(--text-muted)] [&_svg]:h-5 [&_svg]:w-5">
        {icon}
      </div>
    )}
    <p className="m-0 text-[13px] font-medium text-[var(--text-primary)]">{title}</p>
    {description && (
      <p className="m-0 mt-1 max-w-md text-[12px] leading-5 text-[var(--text-secondary)]">
        {description}
      </p>
    )}
    {action && <div className="mt-3 flex items-center gap-2">{action}</div>}
  </div>
);

export interface PingBarsProps {
  latencyMs: number | null | undefined;
  status?: 'online' | 'degraded' | 'offline' | 'unknown';
  showLabel?: boolean;
  className?: string;
}

const BAR_HEIGHTS = ['h-1', 'h-1.5', 'h-2', 'h-2.5', 'h-3'] as const;

export const PingBars: React.FC<PingBarsProps> = ({
  latencyMs,
  status,
  showLabel = true,
  className,
}) => {
  const hasValidLatency =
    status !== 'offline' &&
    status !== 'unknown' &&
    typeof latencyMs === 'number' &&
    Number.isFinite(latencyMs) &&
    latencyMs >= 0;

  let activeBars = 0;
  let activeBarColor = 'bg-[var(--border-default)]';

  if (hasValidLatency) {
    if (latencyMs < 50) {
      activeBars = 5;
      activeBarColor = 'bg-[var(--status-ok)]';
    } else if (latencyMs < 100) {
      activeBars = 4;
      activeBarColor = 'bg-[var(--status-ok)]';
    } else if (latencyMs < 160) {
      activeBars = 3;
      activeBarColor = 'bg-[var(--status-warn)]';
    } else if (latencyMs < 250) {
      activeBars = 2;
      activeBarColor = 'bg-[var(--status-warn)]';
    } else {
      activeBars = 1;
      activeBarColor = 'bg-[var(--status-danger)]';
    }
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[12px] tabular-nums',
        className,
      )}
      title={hasValidLatency ? `${Math.round(latencyMs)} ms` : '—'}
    >
      <span className="inline-flex h-3 items-end gap-[2px]" aria-hidden="true">
        {BAR_HEIGHTS.map((heightCls, idx) => (
          <span
            key={idx}
            className={cn(
              'w-[3px] rounded-[1px]',
              heightCls,
              idx < activeBars ? activeBarColor : 'bg-[var(--border-default)]',
            )}
          />
        ))}
      </span>
      {showLabel && (
        <span
          className={
            hasValidLatency
              ? 'text-[var(--text-primary)]'
              : 'text-[var(--text-muted)]'
          }
        >
          {hasValidLatency ? `${Math.round(latencyMs)} ms` : '—'}
        </span>
      )}
    </span>
  );
};

/**
 * Deterministic crisp Minecraft-style geometric head SVG (100% offline).
 */
export interface PlayerAvatarProps {
  username: string;
  edition?: 'java' | 'bedrock';
  size?: number;
  className?: string;
}

export const PlayerAvatar: React.FC<PlayerAvatarProps> = ({
  username,
  edition = 'java',
  size = 24,
  className,
}) => {
  let hash = 0;
  for (let i = 0; i < username.length; i++) {
    hash = (hash * 31 + username.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(hash) % 360;
  const hue2 = (hue + 38) % 360;
  const skinBase = `hsl(${hue}, 46%, 44%)`;
  const hairColor = `hsl(${hue2}, 48%, 28%)`;
  const eyeColor = edition === 'bedrock' ? '#5b9ee3' : '#141920';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 8 8"
      className={cn(
        'pixelated shrink-0 rounded-[4px] border border-[var(--border-default)]',
        className,
      )}
      aria-hidden="true"
    >
      <rect width="8" height="8" fill={skinBase} />
      <rect x="0" y="0" width="8" height="2" fill={hairColor} />
      <rect x="0" y="2" width="1" height="2" fill={hairColor} />
      <rect x="7" y="2" width="1" height="2" fill={hairColor} />
      <rect x="1" y="4" width="1" height="1" fill="#FFFFFF" />
      <rect x="2" y="4" width="1" height="1" fill={eyeColor} />
      <rect x="5" y="4" width="1" height="1" fill={eyeColor} />
      <rect x="6" y="4" width="1" height="1" fill="#FFFFFF" />
      <rect x="3" y="5" width="2" height="1" fill="rgba(0,0,0,0.22)" />
      <rect x="2" y="6" width="4" height="1" fill="rgba(0,0,0,0.32)" />
    </svg>
  );
};

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  width?: string | number;
  height?: string | number;
}

export function Skeleton({
  width,
  height,
  className,
  style,
  ...props
}: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-ops-pulse rounded-[4px] bg-[var(--bg-hover)]',
        className,
      )}
      style={{ width, height, ...style }}
      {...props}
    />
  );
}
