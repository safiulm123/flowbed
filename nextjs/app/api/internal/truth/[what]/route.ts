import { ACTIVE } from '@/lib/bugs';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';
export async function GET(req: Request, { params }: { params: Promise<{ what: string }> }) {
  if (new URL(req.url).searchParams.get('token') !== (process.env.FLOWBED_TRUTH_TOKEN || 'flowbed-truth')) {
    return new Response('Forbidden', { status: 403 });
  }
  const { what } = await params;
  if (what === 'bugs') return Response.json({ bugs: ACTIVE });
  if (what !== 'state') return new Response('Not found', { status: 404 });
  return new Response(getDb().truth(), { headers: { 'Content-Type': 'application/json' } });
}
