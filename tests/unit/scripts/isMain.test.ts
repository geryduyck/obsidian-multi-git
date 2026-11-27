import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isMainModule } from '../../../scripts/lib/is-main.mjs';
import { createSandbox, type Sandbox } from '../../helpers/gitFixtures';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function link(sandbox: Sandbox, target: string, name = 'link'): string {
  const path = sandbox.path(name);
  symlinkSync(target, path);
  return path;
}

function runNode(args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('isMainModule', () => {
  it('is true for the script node was started with, also when that path goes through a symbolic link', () => {
    const sandbox = createSandbox('mgit-main-');
    const script = sandbox.writeFile(sandbox.path('real'), 'tool.mjs', 'export {};\n');
    const viaLink = join(link(sandbox, sandbox.path('real')), 'tool.mjs');

    expect(isMainModule(pathToFileURL(script).href, script)).toBe(true);
    expect(isMainModule(pathToFileURL(script).href, viaLink)).toBe(true);
  });

  it('is false for another script, for no script and for a path that does not exist', () => {
    const sandbox = createSandbox('mgit-main-');
    const one = sandbox.writeFile(sandbox.root, 'one.mjs', 'export {};\n');
    const two = sandbox.writeFile(sandbox.root, 'two.mjs', 'export {};\n');

    expect(isMainModule(pathToFileURL(one).href, two)).toBe(false);
    expect(isMainModule(pathToFileURL(one).href, undefined)).toBe(false);
    expect(isMainModule(pathToFileURL(one).href, '')).toBe(false);
    expect(isMainModule(pathToFileURL(one).href, sandbox.path('missing.mjs'))).toBe(false);
  });
});

describe('scripts started through a symbolic link still do their work', () => {
  it('check-safety.mjs detects a violation (and does not exit 0 silently)', () => {
    const sandbox = createSandbox('mgit-link-');
    const project = sandbox.path('project');
    sandbox.writeFile(project, 'src/main.ts', "console.log('x');\n");
    const repoLink = link(sandbox, ROOT);

    const result = runNode([join(repoLink, 'scripts', 'check-safety.mjs'), '--root', project], sandbox.root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('src/main.ts:1: [console]');
  });

  it('check-safety.mjs also says OK for a clean project when started through a link', () => {
    const sandbox = createSandbox('mgit-link-');
    const project = sandbox.path('project');
    sandbox.writeFile(project, 'src/main.ts', 'export {};\n');

    const result = runNode([join(link(sandbox, ROOT), 'scripts', 'check-safety.mjs'), '--root', project], sandbox.root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('check-safety: OK');
  });

  it('build-css.mjs writes styles.css', () => {
    const sandbox = createSandbox('mgit-link-');
    const project = sandbox.path('project');
    cpSync(join(ROOT, 'scripts'), join(project, 'scripts'), { recursive: true });
    sandbox.writeFile(project, 'src/style/index.css', '@import url("./base/a.css");\n');
    sandbox.writeFile(project, 'src/style/base/a.css', '.mgit-a { display: block; }\n');
    const projectLink = link(sandbox, project);

    const result = runNode([join(projectLink, 'scripts', 'build-css.mjs')], sandbox.root);

    expect(result.status).toBe(0);
    expect(readFileSync(join(project, 'styles.css'), 'utf8')).toContain('.mgit-a');
  });

  it('esbuild.config.mjs builds main.js', () => {
    const sandbox = createSandbox('mgit-link-');
    const project = sandbox.path('project');
    cpSync(join(ROOT, 'scripts'), join(project, 'scripts'), { recursive: true });
    cpSync(join(ROOT, 'esbuild.config.mjs'), join(project, 'esbuild.config.mjs'));
    symlinkSync(join(ROOT, 'node_modules'), join(project, 'node_modules'));
    sandbox.writeFile(project, 'src/main.ts', "export default 'built through a link';\n");
    const projectLink = link(sandbox, project);

    const result = runNode([join(projectLink, 'esbuild.config.mjs'), 'production'], sandbox.root);

    expect(result.status).toBe(0);
    expect(readFileSync(join(project, 'main.js'), 'utf8')).toContain('built through a link');
  });

  it('make-test-vault.mjs creates the vault', () => {
    const sandbox = createSandbox('mgit-link-');
    const vault = sandbox.path('vault');

    const result = runNode([join(link(sandbox, ROOT), 'scripts', 'make-test-vault.mjs'), vault], sandbox.root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Test vault ready: ${vault}`);
    expect(existsSync(join(vault, 'project-alpha', '.git'))).toBe(true);
  });
});
