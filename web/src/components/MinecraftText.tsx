import React, { useEffect, useMemo, useState } from 'react';
import { parseMinecraftMotd, type MotdSegment } from '@gate-manager/shared';
import { cn } from '../lib/cn';

const OBFUSCATED_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&*?';

function scrambleText(text: string, seed: number): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ') {
      out += ' ';
    } else {
      const idx = (seed + i * 17 + ch.charCodeAt(0)) % OBFUSCATED_CHARS.length;
      out += OBFUSCATED_CHARS[idx];
    }
  }
  return out;
}

export const MinecraftText: React.FC<{
  text: string;
  maxLines?: number;
  animateObfuscated?: boolean;
  className?: string;
}> = ({ text, maxLines, animateObfuscated = true, className }) => {
  const lines = useMemo(() => {
    const parsed = parseMinecraftMotd(text || '');
    return maxLines ? parsed.slice(0, maxLines) : parsed;
  }, [text, maxLines]);

  const hasObfuscated = useMemo(
    () => lines.some((line) => line.some((seg) => seg.obfuscated)),
    [lines],
  );

  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!hasObfuscated || !animateObfuscated) return;
    const id = window.setInterval(() => {
      setTick((t) => (t + 1) % 997);
    }, 85);
    return () => window.clearInterval(id);
  }, [hasObfuscated, animateObfuscated]);

  const renderSegment = (seg: MotdSegment, idx: number) => {
    const decoration: string[] = [];
    if (seg.underlined) decoration.push('underline');
    if (seg.strikethrough) decoration.push('line-through');

    const content = seg.obfuscated && animateObfuscated ? scrambleText(seg.text, tick + idx * 7) : seg.text;

    return (
      <span
        key={idx}
        style={{
          color: seg.color,
          fontWeight: seg.bold ? 700 : 400,
          fontStyle: seg.italic ? 'italic' : 'normal',
          textDecoration: decoration.length > 0 ? decoration.join(' ') : undefined,
        }}
      >
        {content}
      </span>
    );
  };

  return (
    <div className={cn('mc-motd-preview whitespace-pre-wrap break-words', className)}>
      {lines.map((line, lineIdx) => (
        <div key={lineIdx} className="min-h-[1.35em]">
          {line.length > 0 ? line.map(renderSegment) : '\u00A0'}
        </div>
      ))}
    </div>
  );
};
