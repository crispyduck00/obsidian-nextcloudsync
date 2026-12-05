import { FolderMoveBlockedError, NetworkError, type FileVersion } from '../../../src/types';
import { makeClient, authHeaderOf } from '../support/clientFactory';
import { makeDevice, restartDevice, type Device } from '../support/engineDevice';
import { describeLive, requireUser2, type LiveEnv } from '../support/env';
import { bytesBuf, decodeBuf, textBuf } from '../support/helpers';
import { recordRequests } from '../support/requestRecorder';

// Opt in with an isolated vault containing two real, writable Team Folder mounts.
// Only unique leaves are created/deleted; the fixture's mounts are never moved or cleaned up.
const vaultRoot = process.env.NEXTCLOUD_TEST_MOVE_VAULT;
const teamA = process.env.NEXTCLOUD_TEST_MOVE_TEAM_A ?? '20 Workspace';
const teamB = process.env.NEXTCLOUD_TEST_MOVE_TEAM_B ?? '30 Personal';
const quick = '00 Quick';
const NC_NS = 'http://nextcloud.org/ns';
const MUTATIONS = new Set(['PUT', 'MOVE', 'DELETE', 'MKCOL']);

function safePath(path: string): boolean {
  return path.length > 0 && path.split('/').every(part => part && part !== '.' && part !== '..');
}

function uniqueLeaf(): string {
  return `e2e-team-move-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

async function assertTeamRoot(env: LiveEnv, path: string): Promise<void> {
  const fullPath = `${vaultRoot!}/${path}`.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(`${env.serverUrl.replace(/\/$/, '')}/${fullPath}`, {
    method: 'PROPFIND',
    headers: { Authorization: authHeaderOf(env), Depth: '0', 'Content-Type': 'application/xml' },
    body: '<d:propfind xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns"><d:prop>'
      + '<nc:is-mount-root/><nc:mount-type/></d:prop></d:propfind>',
  });
  expect(response.status).toBe(207);
  const xml = new DOMParser().parseFromString(await response.text(), 'text/xml');
  expect(xml.getElementsByTagNameNS(NC_NS, 'is-mount-root')[0]?.textContent).toBe('true');
  expect(xml.getElementsByTagNameNS(NC_NS, 'mount-type')[0]?.textContent).toBe('group');
}

async function fixture(env: LiveEnv) {
  expect([vaultRoot!, teamA, teamB].every(safePath)).toBe(true);
  expect(teamA).not.toBe(teamB);
  expect([teamA, teamB]).not.toContain(quick);
  await assertTeamRoot(env, teamA);
  await assertTeamRoot(env, teamB);
  const writer = makeClient(env, vaultRoot!);
  await writer.connect();
  await writer.createDirectory(quick);
  return writer;
}

async function moveLocally(device: Device, source: string, destination: string): Promise<void> {
  async function moveEntries(from: string, to: string): Promise<void> {
    const entries = await device.vault.adapter.list(from);
    device.vault.seedFolder(to);
    for (const file of entries.files) await device.vault.adapter.rename(file, to + file.slice(from.length));
    for (const folder of entries.folders) await moveEntries(folder, to + folder.slice(from.length));
  }
  await moveEntries(source, destination);
  device.vault.deleteLocalTree(source);
  device.engine.rememberFolderRename(source, destination);
}

describeLive('Ordinary moves across real Team Folder mounts', getEnv => {
  const liveIt = vaultRoot ? it : it.skip;

  liveIt('moves a folder Quick → Team A → Team B → Quick with stable identities, binary bytes and peer convergence', async () => {
    const env = getEnv();
    const writer = await fixture(env);
    const leaf = uniqueLeaf();
    const route = [quick, teamA, teamB, quick].map(parent => `${parent}/${leaf}`);
    const cleanupPaths = [...new Set(route)];
    const attachment = bytesBuf(2053);
    try {
      await writer.uploadFile(`${route[0]}/Project.md`, textBuf('# Project\nA planned draft.\n'));
      await writer.uploadFile(`${route[0]}/Nested/attachment.bin`, attachment);
      await writer.createDirectory(`${route[0]}/Empty`);
      const folderId = (await writer.statFolderMovePath(route[0]))?.directoryId;
      const noteId = (await writer.statFile(`${route[0]}/Project.md`))?.fileId;
      const binaryId = (await writer.statFile(`${route[0]}/Nested/attachment.bin`))?.fileId;
      expect([folderId, noteId, binaryId]).toEqual([expect.any(String), expect.any(String), expect.any(String)]);
      let sharedVersion: FileVersion | undefined;
      const device = makeDevice(env, vaultRoot!, `${leaf}-writer`);
      const peer = makeDevice(env, vaultRoot!, `${leaf}-peer`);
      await device.sync();
      await peer.sync();
      for (let i = 1; i < route.length; i++) {
        const from = route[i - 1], to = route[i];
        await moveLocally(device, from, to);
        await device.sync();
        expect(device.engine.getStatusReport().pendingFolderMoves).toEqual([]);
        expect(await writer.statFolderMovePath(from)).toBeNull();
        expect((await writer.statFolderMovePath(to))?.directoryId).toBe(folderId);
        expect((await writer.statFile(`${to}/Project.md`))?.fileId).toBe(noteId);
        expect((await writer.statFile(`${to}/Nested/attachment.bin`))?.fileId).toBe(binaryId);
        expect(new Uint8Array(await writer.downloadFile(`${to}/Nested/attachment.bin`))).toEqual(new Uint8Array(attachment));
        expect((await writer.getDirectories(to)).some(dir => dir.path === `${to}/Empty`)).toBe(true);
        if (i === 1) {
          // Team Folder versions have a different storage backend from personal-file versions.
          // Verify Team A → Team B history using a version created inside Team A.
          await writer.uploadFile(`${to}/Project.md`, textBuf('# Project\nEarlier shared draft.\n'));
          await new Promise(resolve => setTimeout(resolve, 1100));
          await writer.uploadFile(`${to}/Project.md`, textBuf('# Project\nA planned draft.\n'));
          const versions = await writer.listVersions(noteId!);
          const bodies = await Promise.all(versions.map(async version =>
            decodeBuf(await writer.getVersionContent(version, noteId!))));
          expect(bodies).toContain('# Project\nEarlier shared draft.\n');
          sharedVersion = versions[bodies.indexOf('# Project\nEarlier shared draft.\n')];
          await device.sync();
        } else if (i === 2) {
          expect(decodeBuf(await writer.getVersionContent(sharedVersion!, noteId!))).toBe('# Project\nEarlier shared draft.\n');
        }
        await peer.sync();
        expect(peer.vault.readLocal(`${to}/Project.md`)).toBe('# Project\nA planned draft.\n');
        expect(peer.vault.readLocal(`${from}/Project.md`)).toBeNull();
        expect(peer.vault.folderExists(`${to}/Empty`)).toBe(true);
        expect(new Uint8Array(await peer.vault.adapter.readBinary(`${to}/Nested/attachment.bin`))).toEqual(new Uint8Array(attachment));
      }
      // Another actor can obtain a lock at the destination: FNS released its cross-storage MOVE lock.
      const token = await writer.lockFile(route.at(-1)!);
      expect(token).not.toBe('');
      await writer.unlockFile(route.at(-1)!, token);
    } finally {
      for (const path of cleanupPaths) await writer.deleteFile(path, '');
    }
  }, 120_000);

  liveIt('moves a single note across the same three storage boundaries without recreating it', async () => {
    const env = getEnv();
    const writer = await fixture(env);
    const leaf = `${uniqueLeaf()}.md`;
    const route = [quick, teamA, teamB, quick].map(parent => `${parent}/${leaf}`);
    try {
      await writer.uploadFile(route[0], textBuf('# A draft\nKeep this note.\n'));
      const fileId = (await writer.statFile(route[0]))?.fileId;
      expect(fileId).toEqual(expect.any(String));
      const device = makeDevice(env, vaultRoot!, `${leaf}-writer`);
      const peer = makeDevice(env, vaultRoot!, `${leaf}-peer`);
      await device.sync();
      await peer.sync();
      for (let i = 1; i < route.length; i++) {
        const from = route[i - 1], to = route[i];
        await device.vault.adapter.rename(from, to);
        await device.engine.renameSingleFile(from, to);
        await device.sync();
        expect(device.engine.getStatusReport().pendingFileRenames).toEqual([]);
        expect(await writer.statFile(from)).toBeNull();
        expect((await writer.statFile(to))?.fileId).toBe(fileId);
        expect(decodeBuf(await writer.downloadFile(to))).toBe('# A draft\nKeep this note.\n');
        await peer.sync();
        expect(peer.vault.readLocal(from)).toBeNull();
        expect(peer.vault.readLocal(to)).toBe('# A draft\nKeep this note.\n');
      }
    } finally {
      for (const path of new Set(route)) await writer.deleteFile(path, '');
    }
  }, 120_000);

  liveIt('shares a private draft through Team A and Team B with another user and removes their synced copy on return to Quick', async () => {
    const env = getEnv();
    const second = requireUser2(env);
    const readerEnv = { ...env, serverUrl: second.serverUrl, username: second.username, appPassword: second.password };
    const writer = await fixture(env);
    const readerClient = await fixture(readerEnv);
    const leaf = uniqueLeaf();
    const route = [quick, teamA, teamB, quick].map(parent => `${parent}/${leaf}`);
    const body = 'Private draft → shared work → private again.\n';
    try {
      await writer.uploadFile(`${route[0]}/note.md`, textBuf(body));
      const fileId = (await writer.statFile(`${route[0]}/note.md`))?.fileId;
      expect(fileId).toEqual(expect.any(String));
      const device = makeDevice(env, vaultRoot!, `${leaf}-owner`);
      const reader = makeDevice(readerEnv, vaultRoot!, `${leaf}-other-user`);
      await device.sync();
      await reader.sync();
      expect(reader.vault.readLocal(`${route[0]}/note.md`)).toBeNull();
      expect(await readerClient.statFile(`${route[0]}/note.md`)).toBeNull();
      for (let i = 1; i < route.length; i++) {
        const from = route[i - 1], to = route[i];
        await moveLocally(device, from, to);
        await device.sync();
        expect(device.engine.getStatusReport().pendingFolderMoves).toEqual([]);
        expect((await writer.statFile(`${to}/note.md`))?.fileId).toBe(fileId);
        // Exercise a full manual rescan; transport notification/discovery has separate coverage.
        reader.stateDB.setRemoteRootEtag(null);
        const requests = recordRequests();
        try {
          await reader.sync();
          expect(requests.requests.filter(request => MUTATIONS.has(request.method))).toEqual([]);
        } finally {
          requests.restore();
        }
        expect(reader.vault.readLocal(`${from}/note.md`)).toBeNull();
        if (i < route.length - 1) {
          expect((await readerClient.statFile(`${to}/note.md`))?.fileId).toBe(fileId);
          expect(reader.vault.readLocal(`${to}/note.md`)).toBe(body);
        } else {
          expect(await readerClient.statFile(`${to}/note.md`)).toBeNull();
          expect(reader.vault.readLocal(`${to}/note.md`)).toBeNull();
          expect(reader.vault.readLocal(`${teamA}/${leaf}/note.md`)).toBeNull();
          expect(reader.vault.readLocal(`${teamB}/${leaf}/note.md`)).toBeNull();
        }
      }
      expect(decodeBuf(await writer.downloadFile(`${route.at(-1)!}/note.md`))).toBe(body);
    } finally {
      for (const path of new Set(route)) await writer.deleteFile(path, '');
    }
  }, 120_000);

  liveIt('recognizes a committed cross-storage folder MOVE after a lost response and restart without replay', async () => {
    const env = getEnv();
    const writer = await fixture(env);
    const leaf = uniqueLeaf();
    const from = `${quick}/${leaf}`, to = `${teamA}/${leaf}`;
    try {
      await writer.uploadFile(`${from}/note.md`, textBuf('preserve the committed move'));
      const folderId = (await writer.statFolderMovePath(from))?.directoryId;
      const fileId = (await writer.statFile(`${from}/note.md`))?.fileId;
      const device = makeDevice(env, vaultRoot!, `${leaf}-lost-response`, { recordActivity: true });
      await device.sync();
      await moveLocally(device, from, to);
      const move = device.client.moveTrackedFolder.bind(device.client);
      jest.spyOn(device.client, 'moveTrackedFolder').mockImplementationOnce(async (...args) => {
        await move(...args);
        throw new NetworkError(0, '', 'MOVE');
      });
      await device.sync();
      expect(await writer.statFolderMovePath(from)).toBeNull();
      expect((await writer.statFolderMovePath(to))?.directoryId).toBe(folderId);
      expect(device.stateDB.getPendingFolderMoves()).toHaveLength(1);
      expect(device.engine.getStatusReport().history.filter(e => e.folderAction === 'moved')).toEqual([]);
      const restarted = await restartDevice(env, vaultRoot!, device);
      const replay = jest.spyOn(restarted.client, 'moveTrackedFolder');
      await restarted.sync();
      expect(replay).not.toHaveBeenCalled();
      expect(restarted.engine.getStatusReport().pendingFolderMoves).toEqual([]);
      expect((await writer.statFile(`${to}/note.md`))?.fileId).toBe(fileId);
      await restarted.sync();
      expect(restarted.engine.getStatusReport().history.filter(e => e.folderAction === 'moved')).toEqual([
        expect.objectContaining({ movedFrom: from, path: to }),
      ]);
      expect(restarted.vault.readLocal(`${to}/note.md`)).toBe('preserve the committed move');
    } finally {
      await writer.deleteFile(from, '');
      await writer.deleteFile(to, '');
    }
  });

  liveIt('holds a colliding destination across mounts and leaves the original and the local draft intact', async () => {
    const env = getEnv();
    const writer = await fixture(env);
    const leaf = uniqueLeaf();
    const from = `${quick}/${leaf}`, to = `${teamB}/${leaf}`;
    try {
      await writer.uploadFile(`${from}/note.md`, textBuf('original server revision'));
      const originalId = (await writer.statFile(`${from}/note.md`))?.fileId;
      const device = makeDevice(env, vaultRoot!, `${leaf}-collision`);
      await device.sync();
      await moveLocally(device, from, to);
      device.vault.seedLocal(`${to}/note.md`, 'my unuploaded draft');
      await writer.uploadFile(`${to}/note.md`, textBuf('another server folder'));
      const requests = recordRequests();
      try {
        await device.sync();
        expect(device.engine.getStatusReport().pendingFolderMoves).toEqual([
          expect.objectContaining({ source: from, destination: to, issue: 'conflict' }),
        ]);
        expect(requests.requests.filter(request => MUTATIONS.has(request.method))).toEqual([]);
      } finally {
        requests.restore();
      }
      expect((await writer.statFile(`${from}/note.md`))?.fileId).toBe(originalId);
      expect(decodeBuf(await writer.downloadFile(`${from}/note.md`))).toBe('original server revision');
      expect(decodeBuf(await writer.downloadFile(`${to}/note.md`))).toBe('another server folder');
      expect(device.vault.readLocal(`${to}/note.md`)).toBe('my unuploaded draft');
    } finally {
      await writer.deleteFile(from, '');
      await writer.deleteFile(to, '');
    }
  });

  liveIt('continues to reject moving a Team Folder mount itself before attempting any mutation', async () => {
    const env = getEnv();
    const writer = await fixture(env);
    const originalId = (await writer.statFolderMovePath(teamA))?.directoryId;
    expect(originalId).toEqual(expect.any(String));
    const originalFetch = globalThis.fetch;
    const attemptedMutations: string[] = [];
    // A failed guard must not actually move a fixture mount, even on this disposable server.
    const guard = jest.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
      const method = (args[1]?.method ?? 'GET').toUpperCase();
      if (MUTATIONS.has(method) || method === 'LOCK' || method === 'UNLOCK') {
        attemptedMutations.push(method);
        throw new Error('Unexpected attempt to mutate a fixture mount');
      }
      return originalFetch(...args);
    });
    try {
      await expect(writer.moveTrackedFolder(teamA, `${quick}/${uniqueLeaf()}`, originalId!, async () => true, () => false))
        .rejects.toEqual(expect.objectContaining<Partial<FolderMoveBlockedError>>({ issue: 'protected' }));
      expect(attemptedMutations).toEqual([]);
    } finally {
      guard.mockRestore();
    }
    expect((await writer.statFolderMovePath(teamA))?.directoryId).toBe(originalId);
  });
});
