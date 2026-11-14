import { describe, expect, it } from 'vitest';
import { formatBytes, splitPath } from '../web/view-helpers.js';

describe('file helpers of the export window', () => {
  it('formats file sizes in the locale of the interface', () => {
    expect(formatBytes(820)).toBe('820 B');
    expect(formatBytes(12_400)).toBe('12.4 KB');
    expect(formatBytes(3_140_000, 'de-DE')).toBe('3,1 MB');
    expect(formatBytes(250_000_000)).toBe('250 MB');
    expect(formatBytes(1_500_000_000)).toBe('1.5 GB');
  });

  it('splits Windows and POSIX paths into folder and file name', () => {
    expect(splitPath('C:\\Game\\audio\\theme.loop.ogg')).toEqual({ folder: 'C:\\Game\\audio', name: 'theme.loop.ogg' });
    expect(splitPath('/home/me/game/theme.adaptive.json')).toEqual({ folder: '/home/me/game', name: 'theme.adaptive.json' });
    expect(splitPath('C:\\data/exports\\mixed.wav')).toEqual({ folder: 'C:\\data/exports', name: 'mixed.wav' });
    expect(splitPath('theme.wav')).toEqual({ folder: '', name: 'theme.wav' });
  });
});
