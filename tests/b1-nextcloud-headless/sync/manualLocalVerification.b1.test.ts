import { Platform } from 'obsidian';
import { makeDevice, restartDevice } from '../support/engineDevice';
import { describeLive } from '../support/env';
import { decodeBuf, textBuf } from '../support/helpers';
import { cleanupWorkspace } from '../support/isolation';
import { recordRequests } from '../support/requestRecorder';
import { ensureParentDirs, setupWorkspace } from '../support/workspace';

const manifest = 'Setup/attachments/obsidian-config/plugins/fast-nextcloud-sync/manifest.json';
const script = manifest.replace(/manifest\.json$/, 'main.js');
const styles = manifest.replace(/manifest\.json$/, 'styles.css');
// Android file managers may preserve the stored ZIP timestamp when extracting over existing files.
const mtime = Date.UTC(2026, 11, 5);
const rc23 = '{"version":"0.2.0-rc.23"}\n';
const rc24 = '{"version":"0.2.0-rc.24"}\n';

describeLive('Sync now after an external copy', getEnv => {
  it('rechecks equal-size manifests at the same mtime and skips identical assets', async () => {
    const env = getEnv();
    const { ws, client } = await setupWorkspace(env);
    const mobile = jest.replaceProperty(Platform, 'isMobile', true);
    const requests = recordRequests();
    try {
      await ensureParentDirs(env, ws, manifest);
      await client.uploadFile(manifest, textBuf(rc23), mtime);
      await client.uploadFile(script, textBuf('rc23 script'), mtime);
      await client.uploadFile(styles, textBuf('.sample {}'), mtime);
      const oldId = (await client.statFile(manifest))?.fileId;

      const device = makeDevice(env, ws.remoteBase, 'setup-copy');
      await device.sync();
      expect(device.vault.readLocal(manifest)).toBe(rc23);
      const before = await device.vault.adapter.stat(manifest);
      expect(before).toMatchObject({ mtime, size: textBuf(rc23).byteLength });
      expect(device.stateDB.getFile(manifest)).toMatchObject({ localMtime: mtime, localSize: before?.size });

      await device.vault.adapter.writeBinary(manifest, textBuf(rc24), { mtime });
      await device.vault.adapter.writeBinary(script, textBuf('rc24 script with a different size'), { mtime });
      await device.vault.adapter.writeBinary(styles, textBuf('.sample {}'), { mtime });
      const restarted = await restartDevice(env, ws.remoteBase, device);
      expect(await restarted.vault.adapter.stat(manifest)).toMatchObject({ mtime, size: before?.size });

      requests.clear();
      await restarted.engine.syncManual({ manual: true, verifyLocalContent: true });
      const writes = requests.requests.filter(r => ['PUT', 'DELETE', 'MOVE'].includes(r.method));
      expect(decodeBuf(await client.downloadFile(manifest))).toBe(rc24);
      expect(decodeBuf(await client.downloadFile(script))).toBe('rc24 script with a different size');
      expect((await client.statFile(manifest))?.fileId).toBe(oldId);
      expect(writes.map(r => [r.method, r.url.split('/').pop()]).sort()).toEqual([['PUT', 'main.js'], ['PUT', 'manifest.json']]);

      requests.clear();
      await restarted.engine.syncManual({ manual: true, verifyLocalContent: true });
      expect(requests.requests.some(r => ['PUT', 'DELETE', 'MOVE'].includes(r.method))).toBe(false);
    } finally {
      requests.restore();
      mobile.restore();
      await cleanupWorkspace(client, ws);
    }
  }, 120_000);

  it('resolves a concurrent server edit with the configured conflict strategy', async () => {
    const env = getEnv();
    const { ws, client } = await setupWorkspace(env);
    try {
      await ensureParentDirs(env, ws, manifest);
      await client.uploadFile(manifest, textBuf(rc23), mtime);
      const device = makeDevice(env, ws.remoteBase, 'setup-conflict', { otherFileStrategy: 'local-win' });
      await device.sync();
      expect(device.vault.readLocal(manifest)).toBe(rc23);
      await device.vault.adapter.writeBinary(manifest, textBuf(rc24), { mtime });
      await client.uploadFile(manifest, textBuf('{"version":"0.2.0-rc.99"}\n'), mtime + 60_000);

      await device.engine.syncManual({ manual: true, verifyLocalContent: true });

      expect(device.engine.getLastSessionSummary()?.errorCount).toBe(0);
      expect(device.vault.readLocal(manifest)).toBe(rc24);
      expect(decodeBuf(await client.downloadFile(manifest))).toBe(rc24);
    } finally {
      await cleanupWorkspace(client, ws);
    }
  }, 120_000);
});
