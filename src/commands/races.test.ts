import { describe, expect, it } from 'vitest';
import { racesCommand } from './races.js';

describe('races command registration', () => {
  it('keeps every command and option description within Discord limits', () => {
    const check = (entry: { name: string; description: string; options?: readonly unknown[] }, path: string) => {
      expect(entry.description.length, `${path} description`).toBeGreaterThanOrEqual(1);
      expect(entry.description.length, `${path} description`).toBeLessThanOrEqual(100);
      for (const option of entry.options ?? []) {
        const child = option as Parameters<typeof check>[0];
        check(child, `${path}/${child.name}`);
      }
    };
    check(racesCommand, '/races');
  });
});
