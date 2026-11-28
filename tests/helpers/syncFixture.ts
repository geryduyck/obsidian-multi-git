import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { PullFlow } from '../../src/core/services/PullFlow';
import { SyncService } from '../../src/core/services/SyncService';
import { type ChangesFixture, createChangesFixture, type FixtureOptions } from './changesFixture';
import { type Collaboration, commitFile, createCollaboration, type Sandbox } from './gitFixtures';
import { ManualClock, ManualScheduler } from './manualTime';

export interface SyncFixture extends ChangesFixture {
  /** The bare remote and the two clones. The repository under test is the `reviewer` clone ("me"). */
  collab: Collaboration;
  sync: SyncService;
  pullFlow: PullFlow;
  clock: ManualClock;
  scheduler: ManualScheduler;
  /** The colleague (the `author` clone) commits a file and pushes it to the shared copy. Returns the commit id. */
  colleaguePush(repoPath: string, content: string, message?: string): string;
  /** The commit a branch of the shared copy points to. */
  remoteBranch(branch: string): string;
}

export interface SyncFixtureOptions extends Pick<FixtureOptions, 'blockTimeoutMs' | 'log' | 'inspectTimeoutMs'> {
  stallAfterMs?: number;
}

/** The sync service and the pull flow, wired to a real store that works on `dir` of `sandbox`. */
export async function createSyncFixtureFor(sandbox: Sandbox, dir: string, options: SyncFixtureOptions = {}): Promise<Omit<SyncFixture, 'collab' | 'colleaguePush' | 'remoteBranch'>> {
  const f = await createChangesFixture({ sandbox, existingDir: dir, blockTimeoutMs: options.blockTimeoutMs, log: options.log, inspectTimeoutMs: options.inspectTimeoutMs });
  const clock = new ManualClock();
  const scheduler = new ManualScheduler(clock);
  const sync = new SyncService({
    store: f.store,
    labels: { fetch: 'Fetching', pull: 'Pulling', push: 'Pushing' },
    getRemoteName: () => 'origin',
    beforeWorkingTreeChange: (repo) => {
      f.flushed.push(repo.id);
      return Promise.resolve();
    },
    now: () => clock.now,
    scheduler,
    stallAfterMs: options.stallAfterMs,
  });
  const pullFlow = new PullFlow({ store: f.store, sync, parked: f.parked, getRemoteName: () => 'origin' });
  return { ...f, sync, pullFlow, clock, scheduler };
}

/**
 * A bare remote with two clones (`createCollaboration`); the `reviewer` clone is the repository under test and the
 * `author` clone plays the colleague. The store has read the repository once.
 */
export async function createSyncFixture(options: SyncFixtureOptions = {}): Promise<SyncFixture> {
  const collab = createCollaboration();
  const f = await createSyncFixtureFor(collab.sandbox, collab.reviewer.dir, options);
  await f.store.refreshSelected();
  return {
    ...f,
    collab,
    colleaguePush: (repoPath, content, message = `Colleague changes ${repoPath}`) => {
      const sha = commitFile(collab.sandbox, collab.author.dir, repoPath, content, message);
      collab.sandbox.git(collab.author.dir, 'push', 'origin', 'HEAD');
      return sha;
    },
    remoteBranch: (branch) => collab.sandbox.git(collab.remote, 'rev-parse', `refs/heads/${branch}`),
  };
}

export interface TestServer {
  /** Base address, for example `http://127.0.0.1:41234`. */
  url: string;
  /** Number of requests that arrived. */
  requests: number;
  /** Resolves once a client closed its connection (the git process was killed). */
  clientGone: Promise<void>;
  close(): Promise<void>;
}

/** A tiny local web server. Every request goes to `handler`; the server is closed with `close()` (call it in a `finally`). */
export async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<TestServer> {
  let notifyGone: () => void = () => undefined;
  const clientGone = new Promise<void>((resolve) => {
    notifyGone = resolve;
  });
  const state = { requests: 0 };
  const server: Server = createServer((request, response) => {
    state.requests += 1;
    request.socket.on('close', notifyGone);
    handler(request, response);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get requests() {
      return state.requests;
    },
    clientGone,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** Polls until `condition` holds. Fails after `ms`. */
export async function until(condition: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
