import { MAX_HASH_SIZE } from '../../../src/util/limits';
import { sha256 } from '../../../src/util/hash';
import { buildEngine, callProcessRemote, makeLocalAdapter, makeSummary, remoteOf, toBuf } from '../support/engineHarness';

const PATH = 'Setup/attachments/manifest.json';
const BODY = '{"version":"0.2.0-rc.24"}';
const LIMIT_MB = 1;
const LIMIT_BYTES = 1024 * 1024;

test.each([
  { verify: false, size: BODY.length, maxFileSizeMB: 0, reads: 0 },
  { verify: true, size: BODY.length, maxFileSizeMB: 0, reads: 1 },
  { verify: true, size: MAX_HASH_SIZE, maxFileSizeMB: 0, reads: 1 },
  { verify: true, size: MAX_HASH_SIZE + 1, maxFileSizeMB: 0, reads: 0 },
  { verify: true, size: LIMIT_BYTES + 1, maxFileSizeMB: LIMIT_MB, reads: 0 },
])('matching stat: verify=$verify size=$size limit=$maxFileSizeMB reads=$reads', async ({
  verify, size, maxFileSizeMB, reads,
}) => {
  const local = makeLocalAdapter({ [PATH]: BODY });
  local.stat.mockResolvedValue({ mtime: 1_000, size });
  const checksum = await sha256(toBuf(BODY));
  const upload = jest.fn();
  const downloadFile = jest.fn();
  const { engine, stateDB } = await buildEngine(local, { downloadFile }, { maxFileSizeMB }, { upload });
  stateDB.setFile({
    path: PATH, localHash: checksum, localMtime: 1_000, localSize: size,
    remoteId: checksum, idType: 'sha256', size, mtime: 1_000, remoteFileId: 'f1', isConflicted: false,
  });

  await callProcessRemote(engine, remoteOf(PATH, BODY, { checksum, size }), makeSummary(), verify);

  expect(local.readBinary).toHaveBeenCalledTimes(reads);
  expect(upload).not.toHaveBeenCalled();
  expect(downloadFile).not.toHaveBeenCalled();
});
