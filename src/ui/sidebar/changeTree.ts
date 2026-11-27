import type { FileChange } from '../../core/repo/types';

export interface FolderNode {
  kind: 'folder';
  /** Name shown in the tree. A chain of folders with a single folder inside is joined: `clients/acme/notes`. */
  name: string;
  /** Path of the (innermost) folder, relative to the repository. Unique, so it is used as a key. */
  path: string;
  children: TreeNode[];
}

export interface FileNode {
  kind: 'file';
  name: string;
  file: FileChange;
}

export type TreeNode = FolderNode | FileNode;

/** Splits `notes/ideas/plan.md` into the folder (`notes/ideas`) and the file name (`plan.md`). */
export function splitPath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? { dir: '', name: path } : { dir: path.slice(0, slash), name: path.slice(slash + 1) };
}

const byName = (a: TreeNode, b: TreeNode): number => {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
};

/**
 * Builds the folder tree of a list of files: folders first, then files, both in alphabetical order.
 * A folder whose only content is one other folder is joined with it, so deep paths stay short.
 */
export function buildTree(files: readonly FileChange[]): TreeNode[] {
  const root: FolderNode = { kind: 'folder', name: '', path: '', children: [] };
  const folders = new Map<string, FolderNode>([['', root]]);

  for (const file of files) {
    const { dir, name } = splitPath(file.path);
    let parent = root;
    let path = '';
    for (const part of dir === '' ? [] : dir.split('/')) {
      path = path === '' ? part : `${path}/${part}`;
      let folder = folders.get(path);
      if (!folder) {
        folder = { kind: 'folder', name: part, path, children: [] };
        folders.set(path, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }
    parent.children.push({ kind: 'file', name, file });
  }

  const finish = (nodes: TreeNode[]): TreeNode[] => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      let current = node;
      let only = current.children.length === 1 ? current.children[0] : undefined;
      while (only?.kind === 'folder') {
        current = { kind: 'folder', name: `${current.name}/${only.name}`, path: only.path, children: only.children };
        only = current.children.length === 1 ? current.children[0] : undefined;
      }
      node.name = current.name;
      node.path = current.path;
      node.children = current.children;
      node.children = finish(node.children);
    }
    return nodes.sort(byName);
  };
  return finish(root.children);
}

export interface TreeRow {
  node: TreeNode;
  depth: number;
}

/** The rows of a tree in display order. The children of a folder in `collapsed` (by path) are left out. */
export function flattenTree(nodes: readonly TreeNode[], collapsed: ReadonlySet<string>, depth = 0): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const node of nodes) {
    rows.push({ node, depth });
    if (node.kind === 'folder' && !collapsed.has(node.path)) rows.push(...flattenTree(node.children, collapsed, depth + 1));
  }
  return rows;
}
