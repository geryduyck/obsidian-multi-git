import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { PLUGIN_ID } from '../../src/constants';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function readJson(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(ROOT, name), 'utf8')) as Record<string, unknown>;
}

const manifest = readJson('manifest.json');
const versions = readJson('versions.json');
const packageJson = readJson('package.json');

/** Every string value of a (possibly nested) object, which is how `overrides` is shaped. */
function stringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringValues);
  return [];
}

describe('plugin metadata', () => {
  it('declares a desktop-only plugin (it runs git)', () => {
    expect(manifest.isDesktopOnly).toBe(true);
  });

  it('maps the manifest version to the manifest minAppVersion in versions.json', () => {
    expect(versions[manifest.version as string]).toBe(manifest.minAppVersion);
  });

  it('keeps manifest.json and package.json on the same version', () => {
    expect(manifest.version).toBe(packageJson.version);
  });

  it('uses the manifest id as PLUGIN_ID, which prefixes every command id', () => {
    expect(PLUGIN_ID).toBe(manifest.id);
    expect(PLUGIN_ID).toBe('multi-git');
  });

  it('uses the same id for the folder name in .obsidian/plugins that the dev copy writes to', async () => {
    const { PLUGIN_FOLDER } = await import('../../scripts/dev-copy.mjs');

    expect(PLUGIN_FOLDER).toBe(manifest.id);
  });
});

describe('package.json', () => {
  it('pins every dependency to an exact version: no ^ and no ~', () => {
    const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'];
    const ranges = sections.flatMap((section) => stringValues(packageJson[section]));

    expect(ranges.length).toBeGreaterThan(10);
    for (const range of ranges) {
      expect(range).not.toMatch(/[\^~]/);
      // An exact version, or an override that points at a direct dependency ("$name").
      expect(range).toMatch(/^(?:\d+\.\d+\.\d+(?:-[\w.]+)?|\$[@\w/.-]+)$/);
    }
  });

  it('states the minimum Node version in engines, and CLAUDE.md says the same', () => {
    const engines = packageJson.engines as { node: string };
    const match = /^>=(\d+\.\d+\.\d+)$/.exec(engines.node);
    expect(match).not.toBeNull();

    const claude = readFileSync(resolve(ROOT, 'CLAUDE.md'), 'utf8');
    expect(claude).toContain(`Node ${match?.[1] ?? ''} or later`);
    expect(claude).not.toMatch(/Node 22 or later/);
  });
});
