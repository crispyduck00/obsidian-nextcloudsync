import { FolderMoveDav } from '../../../../src/network/dav/folderMove';
import { installBrowserLikeDOMParser } from '../../support/browserLikeDOMParser';

const source = 'Quick/Project';
const destination = 'Workspace/Project';
const lockToken = 'opaquelocktoken:source-1';
const ordinary = '<nc:is-mount-root>false</nc:is-mount-root>';
const mountRoot = '<nc:is-mount-root>true</nc:is-mount-root>';
const groupMount = `${mountRoot}<nc:mount-type>group</nc:mount-type>`;

function collection(path: string, properties: string): string {
  return `<d:response><d:href>${path}</d:href><d:propstat><d:prop>
    <d:resourcetype><d:collection/></d:resourcetype><oc:fileid>42</oc:fileid>
    <oc:permissions>RGDNVCK</oc:permissions>${properties}
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
}

function response(status: number, text = '', headers: Record<string, string> = {}) {
  return { status, text, headers, json: {}, arrayBuffer: new ArrayBuffer(0) };
}

function fixture(quick: string, workspace: string, child = '') {
  let locked = false;
  const send = jest.fn(async (path: string, method: string, headers: Record<string, string>) => {
    if (method === 'LOCK') {
      locked = true;
      return response(200, '', { 'Lock-Token': `<${lockToken}>` });
    }
    if (method === 'UNLOCK') return response(204);
    if (method === 'MOVE') {
      // A peer filled the destination after the preflight. This server protects it
      // only if the client keeps the no-overwrite condition on the actual MOVE.
      return response(headers.Overwrite === 'F' ? 412 : 204);
    }
    if (method !== 'PROPFIND') throw new Error(`Unexpected request: ${method} ${path}`);
    const sourceProperties = ordinary + (locked ? `<d:lockdiscovery><d:activelock>
      <d:locktoken><d:href>${lockToken}</d:href></d:locktoken>
      </d:activelock></d:lockdiscovery>` : '');
    const entries = path === source ? collection(source, sourceProperties) + child
      : collection(path, path === 'Quick' ? quick : workspace);
    return response(207, `<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"
      xmlns:nc="http://nextcloud.org/ns">${entries}</d:multistatus>`);
  });
  const dav = new FolderMoveDav({ send, relativePath: path => path, url: path => `https://nc.invalid/${path}` });
  const move = () => dav.move(source, destination, '42', async () => true, () => false);
  return { move, send };
}

describe('folder MOVE mount boundaries', () => {
  let parser: ReturnType<typeof installBrowserLikeDOMParser>;
  beforeAll(() => { parser = installBrowserLikeDOMParser(); });
  afterAll(() => parser.restore());

  it.each(['external', 'shared', 'federated'])('protects a separate %s mount before locking', async type => {
    const { move, send } = fixture(ordinary, `${mountRoot}<nc:mount-type>${type}</nc:mount-type>`);
    await expect(move()).rejects.toMatchObject({ issue: 'protected' });
    expect(send.mock.calls.every(([, method]) => method === 'PROPFIND')).toBe(true);
  });

  it.each(['', mountRoot])('protects a separate source ancestor with incomplete mount metadata (%s)', async metadata => {
    const { move, send } = fixture(metadata, groupMount);
    await expect(move()).rejects.toMatchObject({ issue: 'protected' });
    expect(send.mock.calls.every(([, method]) => method === 'PROPFIND')).toBe(true);
  });

  it('protects an actual nested mount within the moved tree', async () => {
    const { move, send } = fixture(ordinary, groupMount, collection(`${source}/NestedMount`, groupMount));
    await expect(move()).rejects.toMatchObject({ issue: 'protected' });
    expect(send.mock.calls.every(([, method]) => method === 'PROPFIND')).toBe(true);
  });

  it('keeps the no-overwrite condition and releases the lock after a late Team Folder collision', async () => {
    const { move, send } = fixture(ordinary, groupMount);
    await expect(move()).rejects.toMatchObject({ status: 412, method: 'MOVE' });
    expect(send.mock.calls.filter(([, method]) => method !== 'PROPFIND')).toEqual([
      [source, 'LOCK', expect.anything(), expect.any(String)],
      [source, 'MOVE', expect.objectContaining({ Overwrite: 'F', If: `(<${lockToken}>)` })],
      [source, 'UNLOCK', { 'Lock-Token': `<${lockToken}>` }],
    ]);
  });
});
