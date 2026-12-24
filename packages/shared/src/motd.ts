import { MINECRAFT_COLORS, MINECRAFT_NAMED_COLORS } from './constants.js';

export interface MotdStyle {
  color: string;
  bold: boolean;
  italic: boolean;
  underlined: boolean;
  strikethrough: boolean;
  obfuscated: boolean;
}

export interface MotdSegment extends MotdStyle {
  text: string;
}

const DEFAULT_STYLE: MotdStyle = {
  color: '#AAAAAA',
  bold: false,
  italic: false,
  underlined: false,
  strikethrough: false,
  obfuscated: false,
};

interface JsonTextComponent {
  text?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underlined?: boolean;
  strikethrough?: boolean;
  obfuscated?: boolean;
  extra?: Array<string | JsonTextComponent>;
}

function resolveColorValue(color?: string): string | null {
  if (!color) return null;
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const named = MINECRAFT_NAMED_COLORS[trimmed.toLowerCase()];
  if (named) return named;
  return null;
}

function appendStyledText(
  lines: MotdSegment[][],
  text: string,
  style: MotdStyle,
): void {
  const parts = text.split('\n');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      lines.push([]);
    }
    const chunk = parts[i];
    if (chunk.length > 0) {
      const currentLine = lines[lines.length - 1];
      const prev = currentLine[currentLine.length - 1];
      if (
        prev &&
        prev.color === style.color &&
        prev.bold === style.bold &&
        prev.italic === style.italic &&
        prev.underlined === style.underlined &&
        prev.strikethrough === style.strikethrough &&
        prev.obfuscated === style.obfuscated
      ) {
        prev.text += chunk;
      } else {
        currentLine.push({ ...style, text: chunk });
      }
    }
  }
}

function parseLegacyString(
  input: string,
  lines: MotdSegment[][],
  initialStyle: MotdStyle,
): void {
  const style: MotdStyle = { ...initialStyle };
  let buffer = '';

  const flush = () => {
    if (buffer.length > 0) {
      appendStyledText(lines, buffer, style);
      buffer = '';
    }
  };

  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if ((ch === '§' || ch === '&') && i + 1 < input.length) {
      const next = input[i + 1];

      // Hex syntax: &#RRGGBB or §#RRGGBB
      if (next === '#' && i + 8 <= input.length) {
        const hexCandidate = input.slice(i + 2, i + 8);
        if (/^[0-9a-fA-F]{6}$/.test(hexCandidate)) {
          flush();
          style.color = `#${hexCandidate.toUpperCase()}`;
          style.bold = false;
          style.italic = false;
          style.underlined = false;
          style.strikethrough = false;
          style.obfuscated = false;
          i += 8;
          continue;
        }
      }

      // Spigot/Bungee hex syntax: §x§R§R§G§G§B§B
      if ((next === 'x' || next === 'X') && i + 14 <= input.length) {
        const slice = input.slice(i + 2, i + 14);
        const match =
          /^[§&]([0-9a-fA-F])[§&]([0-9a-fA-F])[§&]([0-9a-fA-F])[§&]([0-9a-fA-F])[§&]([0-9a-fA-F])[§&]([0-9a-fA-F])$/.exec(
            slice,
          );
        if (match) {
          flush();
          style.color = `#${match.slice(1).join('').toUpperCase()}`;
          style.bold = false;
          style.italic = false;
          style.underlined = false;
          style.strikethrough = false;
          style.obfuscated = false;
          i += 14;
          continue;
        }
      }

      const code = next.toLowerCase();
      if (MINECRAFT_COLORS[code]) {
        flush();
        style.color = MINECRAFT_COLORS[code].hex;
        style.bold = false;
        style.italic = false;
        style.underlined = false;
        style.strikethrough = false;
        style.obfuscated = false;
        i += 2;
        continue;
      }

      if (code === 'k' || code === 'l' || code === 'm' || code === 'n' || code === 'o' || code === 'r') {
        flush();
        if (code === 'k') style.obfuscated = true;
        else if (code === 'l') style.bold = true;
        else if (code === 'm') style.strikethrough = true;
        else if (code === 'n') style.underlined = true;
        else if (code === 'o') style.italic = true;
        else if (code === 'r') Object.assign(style, DEFAULT_STYLE);
        i += 2;
        continue;
      }
    }

    buffer += ch;
    i += 1;
  }

  flush();
}

function walkJsonComponent(
  node: string | JsonTextComponent,
  parentStyle: MotdStyle,
  lines: MotdSegment[][],
): void {
  if (typeof node === 'string') {
    parseLegacyString(node, lines, parentStyle);
    return;
  }

  const currentStyle: MotdStyle = {
    color: resolveColorValue(node.color) ?? parentStyle.color,
    bold: node.bold ?? parentStyle.bold,
    italic: node.italic ?? parentStyle.italic,
    underlined: node.underlined ?? parentStyle.underlined,
    strikethrough: node.strikethrough ?? parentStyle.strikethrough,
    obfuscated: node.obfuscated ?? parentStyle.obfuscated,
  };

  if (typeof node.text === 'string' && node.text.length > 0) {
    parseLegacyString(node.text, lines, currentStyle);
  }

  if (Array.isArray(node.extra)) {
    for (const child of node.extra) {
      walkJsonComponent(child, currentStyle, lines);
    }
  }
}

/**
 * Parse a Minecraft MOTD string (legacy §/& codes, &#RRGGBB / §#RRGGBB / §x hex,
 * or JSON Text Component) into an array of lines containing styled segments.
 */
export function parseMinecraftMotd(input: string): MotdSegment[][] {
  if (!input) return [[]];

  const normalized = input.replace(/\r\n/g, '\n');
  const trimmed = normalized.trim();
  const lines: MotdSegment[][] = [[]];

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as JsonTextComponent;
      if (parsed && typeof parsed === 'object' && ('text' in parsed || 'extra' in parsed)) {
        walkJsonComponent(parsed, DEFAULT_STYLE, lines);
        return lines;
      }
    } catch {
      // Fall through to legacy parser if not valid JSON
    }
  }

  parseLegacyString(normalized, lines, DEFAULT_STYLE);
  return lines;
}

/**
 * Strip Minecraft formatting codes (legacy §/& + hex) and flatten JSON text components.
 */
export function stripMinecraftFormatting(input: string): string {
  return parseMinecraftMotd(input)
    .map((line) => line.map((seg) => seg.text).join(''))
    .join('\n');
}

/**
 * Convert `&` Minecraft formatting codes (including `&#RRGGBB`) to `§`.
 */
export function convertAmpersandToSection(input: string): string {
  return input
    .replace(/&#([0-9a-fA-F]{6})/g, '§#$1')
    .replace(/&([0-9a-fA-Fk-oK-OrRxX])/g, '§$1');
}

/**
 * Convert `§` Minecraft formatting codes (including `§#RRGGBB`) to `&`.
 */
export function convertSectionToAmpersand(input: string): string {
  return input
    .replace(/§#([0-9a-fA-F]{6})/g, '&#$1')
    .replace(/§([0-9a-fA-Fk-oK-OrRxX])/g, '&$1');
}
