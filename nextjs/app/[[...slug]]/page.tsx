import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { View } from '@/components/View';
import { getDb } from '@/lib/db';
import type { Model } from '@/lib/model';
import { nav, page } from '@/lib/pages';
import { COOKIE, userFor } from '@/lib/session';

export const dynamic = 'force-dynamic';

const LOGIN: Model = { title: 'Log in', blocks: [{ t: 'form', heading: 'Your account', url: '/login', submit: 'Log in', fields: [
  { name: 'email', label: 'Email', type: 'email', value: '', options: [] },
  { name: 'password', label: 'Password', type: 'password', value: '', options: [] }] }] };

export default async function Page({ params }: { params: Promise<{ slug?: string[] }> }) {
  const path = '/' + ((await params).slug ?? []).join('/');
  if (path === '/login') return <View user={null} nav={[]} model={LOGIN} />;
  const db = getDb();
  const u = userFor(db, (await cookies()).get(COOKIE)?.value);
  if (!u) redirect('/login');
  const model = page(db, u, path);
  if (!model) notFound();
  return <View user={{ name: u.name }} nav={nav(u)} model={model} />;
}
