import { ApiError } from '@/server/api/errors';
import { authenticate } from '@/server/auth';
import { siteUrl } from '@/server/site';
import { decideVersionRequest, versionRequestPath } from '@/server/version-requests';

export const dynamic = 'force-dynamic';

function to(path: string): Response {
  return new Response(null, { status: 303, headers: { Location: `${siteUrl()}${path}` } });
}

/**
 * An admin's decision on a version request (`../page.tsx`): merge the added paper into the other, as them, or
 * reject it, which leaves it its own page. A plain form post that ends back on the request's page, which then says
 * how it was decided, or what went wrong.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const page = versionRequestPath(id);
  const decision = String((await req.formData()).get('decision') ?? '');
  if (decision !== 'merged' && decision !== 'rejected') return to(page);
  try {
    const principal = await authenticate(req);
    if (!principal?.isAdmin) return to(page);
    await decideVersionRequest(id, decision, { kind: 'account', accountId: principal.account.id, isAdmin: true });
  } catch (err) {
    if (err instanceof ApiError) return to(`${page}?${new URLSearchParams({ problem: err.message })}`);
    throw err;
  }
  return to(page);
}
