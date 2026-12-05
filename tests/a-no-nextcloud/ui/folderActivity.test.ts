import { SyncHistoryStore } from '../../../src/data/SyncHistoryStore';
import { SyncStatusModal } from '../../../src/ui/SyncStatusModal';
import type { SyncHistoryEntry } from '../../../src/types';

it('renders a previous note and two folder activities from the same history after restart', async () => {
  const values = new Map<string, string>();
  const adapter = {
    exists: async (path: string) => values.has(path),
    read: async (path: string) => values.get(path),
    write: async (path: string, value: string) => { values.set(path, value); },
    remove: async (path: string) => { values.delete(path); },
    rename: async (from: string, to: string) => { values.set(to, values.get(from)!); values.delete(from); },
  };
  const existing: SyncHistoryEntry = { path: 'Note.md', op: 'uploaded', at: Date.now() - 3_000 };
  values.set('plugin/sync-history.json', JSON.stringify([existing]));
  const store = new SyncHistoryStore(adapter as never, 'plugin');
  await store.load();
  store.record('00 Quick/Empty', 'uploaded', Date.now() - 2_000, undefined, { folderAction: 'created' });
  store.record('20 Workspace/Empty', 'uploaded', Date.now() - 1_000, undefined, { folderAction: 'moved', movedFrom: '00 Quick/Empty' });
  await store.save();

  const reopened = new SyncHistoryStore(adapter as never, 'plugin');
  await reopened.load();
  const texts: string[] = [];
  const node = {
    createDiv: () => node,
    createSpan: ({ text }: { text: string }) => { texts.push(text); },
    addClass: jest.fn(),
    addEventListener: jest.fn(),
  };
  const modal = Object.assign(Object.create(SyncStatusModal.prototype), { contentEl: node });
  modal.addHistorySection(reopened.recent());
  expect(texts).toEqual(expect.arrayContaining([
    'Folder moved · 00 Quick/Empty → 20 Workspace/Empty',
    'Folder created · 00 Quick/Empty',
    'Note.md',
  ]));
  expect(node.addEventListener).toHaveBeenCalledTimes(1); // only the note can be opened
});
