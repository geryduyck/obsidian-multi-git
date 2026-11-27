import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PluginManifest } from 'obsidian';

/** The real manifest.json of the plugin, so tests construct the plugin exactly as Obsidian would. */
export function readManifest(): PluginManifest {
  const file = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'manifest.json');
  return JSON.parse(readFileSync(file, 'utf8')) as PluginManifest;
}
