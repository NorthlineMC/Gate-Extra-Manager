import { describe, expect, it } from 'vitest';
import {
  convertAmpersandToSection,
  convertSectionToAmpersand,
  parseMinecraftMotd,
  stripMinecraftFormatting,
} from '../index.js';

describe('parseMinecraftMotd', () => {
  it('parses legacy § and & colors, styles, resets, and newlines', () => {
    const lines = parseMinecraftMotd('§b§lGate §r&aOnline\n§cLine 2 §k123');
    expect(lines).toHaveLength(2);

    expect(lines[0]).toEqual([
      {
        text: 'Gate ',
        color: '#55FFFF',
        bold: true,
        italic: false,
        underlined: false,
        strikethrough: false,
        obfuscated: false,
      },
      {
        text: 'Online',
        color: '#55FF55',
        bold: false,
        italic: false,
        underlined: false,
        strikethrough: false,
        obfuscated: false,
      },
    ]);

    expect(lines[1]).toEqual([
      {
        text: 'Line 2 ',
        color: '#FF5555',
        bold: false,
        italic: false,
        underlined: false,
        strikethrough: false,
        obfuscated: false,
      },
      {
        text: '123',
        color: '#FF5555',
        bold: false,
        italic: false,
        underlined: false,
        strikethrough: false,
        obfuscated: true,
      },
    ]);
  });

  it('parses 24-bit hex colors (&#RRGGBB, §#RRGGBB, §x§R§R§G§G§B§B)', () => {
    const lines = parseMinecraftMotd('&#10B981Emerald §#06B6D4Cyan §x§F§F§0§0§A§APink');
    expect(lines).toHaveLength(1);
    expect(lines[0].map((s) => [s.text, s.color])).toEqual([
      ['Emerald ', '#10B981'],
      ['Cyan ', '#06B6D4'],
      ['Pink', '#FF00AA'],
    ]);
  });

  it('parses Minecraft JSON Text Components with style inheritance', () => {
    const json = JSON.stringify({
      text: 'Gate ',
      color: '#10B981',
      bold: true,
      extra: [
        { text: 'Network', color: 'white', bold: false },
        '\n',
        { text: 'Ready', italic: true },
      ],
    });
    const lines = parseMinecraftMotd(json);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual([
      {
        text: 'Gate ',
        color: '#10B981',
        bold: true,
        italic: false,
        underlined: false,
        strikethrough: false,
        obfuscated: false,
      },
      {
        text: 'Network',
        color: '#FFFFFF',
        bold: false,
        italic: false,
        underlined: false,
        strikethrough: false,
        obfuscated: false,
      },
    ]);
    expect(lines[1][0]).toMatchObject({
      text: 'Ready',
      color: '#10B981',
      bold: true,
      italic: true,
    });
  });

  it('strips and converts formatting codes cleanly', () => {
    expect(stripMinecraftFormatting('&#10B981§lGate §7| §f1.21.4')).toBe('Gate | 1.21.4');
    expect(convertAmpersandToSection('&#10B981&lGate &7OK')).toBe('§#10B981§lGate §7OK');
    expect(convertSectionToAmpersand('§#10B981§lGate §7OK')).toBe('&#10B981&lGate &7OK');
  });
});
