import 'dotenv/config';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { getDb, getPool } from '@/db';
import { accounts } from '@/db/schema';
import { decideVersionRequest, pendingVersionRequests } from '@/server/version-requests';

const USAGE = `List the "Add as a version" requests the same-paper check wasn't sure of, or decide one
(server/version-requests.ts). Merging adds the paper as a version of the other, as you; rejecting leaves it its own page.

  npm run versions:decide                                   # list pending requests
  npm run versions:decide -- --merge <request id> --as <admin handle>
  npm run versions:decide -- --reject <request id> --as <admin handle>`;

async function list() {
  const rows = await pendingVersionRequests();
  if (rows.length === 0) console.log('No version requests are waiting.');
  for (const row of rows) {
    console.log(
      [
        `${row.id}  ${row.createdAt.toISOString().slice(0, 16)}  by @${row.handle}`,
        `  add:   ${row.identifier}, ${row.added}`,
        `  into:  ${row.into}`,
        `  check: ${row.probability === null ? 'no answer' : row.probability.toFixed(2)}`,
        '',
      ].join('\n'),
    );
  }
}

async function main() {
  const { values } = parseArgs({
    options: { merge: { type: 'string' }, reject: { type: 'string' }, as: { type: 'string' } },
  });
  const id = values.merge ?? values.reject;
  if (!id) {
    await list();
    return;
  }
  if (!values.as || (values.merge && values.reject)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const [admin] = await getDb()
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.handle, values.as.toLowerCase()));
  if (!admin) throw new Error(`no account with the handle ${values.as}`);
  const decided = await decideVersionRequest(id, values.merge ? 'merged' : 'rejected', {
    kind: 'account',
    accountId: admin.id,
    isAdmin: true,
  });
  console.log(`${decided.status}: ${decided.identifier}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
