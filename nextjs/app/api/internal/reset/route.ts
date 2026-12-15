import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';
export async function POST() {
  getDb().reset();
  return Response.json({ ok: true });
}
