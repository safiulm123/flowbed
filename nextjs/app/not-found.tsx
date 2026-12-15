import { cookies } from 'next/headers';
import { View } from '@/components/View';
import { getDb } from '@/lib/db';
import { MSG } from '@/lib/logic';
import { nav } from '@/lib/pages';
import { COOKIE, userFor } from '@/lib/session';

export default async function NotFound() {
  const u = userFor(getDb(), (await cookies()).get(COOKIE)?.value);
  return <View user={u ? { name: u.name } : null} nav={u ? nav(u) : []}
    model={{ title: 'Not found', blocks: [{ t: 'text', text: MSG.not_found }] }} />;
}
