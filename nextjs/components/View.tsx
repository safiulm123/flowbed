'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { startTransition, useState } from 'react';
import type { Action, Block, Field, Model } from '@/lib/model';
import { useFlash } from './Flash';

const CONFIRM = ['Approve', 'Reject', 'Cancel', 'Pay'];
type Send = (url: string, data: URLSearchParams) => Promise<void>;

function useSend(): Send {
  const router = useRouter();
  const pathname = usePathname();
  const { setFlash } = useFlash();
  return async (url, data) => {
    setFlash(null);
    const res = await fetch(url, { method: 'POST', headers: { 'X-FlowBed-UI': '1' }, body: data });
    const out = await res.json();
    let to = pathname;
    if (out.redirect && (out.ok ? pathname.endsWith('/new') || pathname === '/login' || url === '/logout' : true)) to = out.redirect;
    startTransition(() => {
      if (to !== pathname) router.push(to);
      else router.refresh();
      if (out.message) setFlash({ text: out.message, ok: out.ok, path: to });
    });
  };
}

function Buttons({ actions, send, ask }: { actions: Action[]; send: Send; ask: (a: Action) => void }) {
  return (
    <>
      {actions.map((a) => (
        <form key={a.url} method="post" action={a.url} onSubmit={(e) => {
          e.preventDefault();
          if (CONFIRM.includes(a.label)) ask(a);
          else send(a.url, new URLSearchParams());
        }}>
          <button type="submit">{a.label}</button>
        </form>
      ))}
    </>
  );
}

function Control({ id, f }: { id: string; f: Field }) {
  if (f.type === 'select') {
    return <select id={id} name={f.name}>{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  }
  if (f.type === 'textarea') return <textarea id={id} name={f.name} defaultValue={f.value} />;
  return <input id={id} type={f.type} name={f.name} defaultValue={f.value} />;
}

function Piece({ b, no, send, ask }: { b: Block; no: number; send: Send; ask: (a: Action) => void }) {
  switch (b.t) {
    case 'text': return <p>{b.text}</p>;
    case 'stat': return <p><strong>{`${b.label}: ${b.value}`}</strong></p>;
    case 'links': return <p>{b.links.map(([href, label]) => <Link key={href} href={href} prefetch={false}>{label}</Link>)}</p>;
    case 'details': return <section><dl>{b.items.map(([k, v]) => [<dt key={k + 't'}>{k}</dt>, <dd key={k + 'd'}>{v}</dd>])}</dl></section>;
    case 'actions': return <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}><Buttons actions={b.actions} send={send} ask={ask} /></div>;
    case 'table': return (
      <section>
        <table>
          <caption><h2>{b.caption}</h2></caption>
          <thead><tr>{b.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>
            {b.rows.map((r) => (
              <tr key={r.id + '/' + (r.href ?? '')}>
                <td>{r.id}</td>
                {r.cells.map((c, i) => <td key={i}>{i === 0 && r.href ? <Link href={r.href} prefetch={false}>{c}</Link> : c}</td>)}
                {b.columns[b.columns.length - 1] === 'Actions' && <td><Buttons actions={r.actions} send={send} ask={ask} /></td>}
              </tr>
            ))}
            {b.rows.length === 0 && <tr><td colSpan={b.columns.length}>No records.</td></tr>}
          </tbody>
        </table>
      </section>
    );
    case 'form': return (
      <section>
        <h2>{b.heading}</h2>
        <form method="post" action={b.url} noValidate onSubmit={(e) => {
          e.preventDefault();
          send(b.url, new URLSearchParams(new FormData(e.currentTarget) as any));
        }}>
          {b.fields.map((f) => (
            <div className="field" key={f.name}>
              <label htmlFor={`f${no}-${f.name}`}>{f.label}</label>
              <Control id={`f${no}-${f.name}`} f={f} />
            </div>
          ))}
          <button type="submit">{b.submit}</button>
        </form>
      </section>
    );
  }
}

export function View({ user, nav, model }: { user: { name: string } | null; nav: { href: string; label: string }[]; model: Model }) {
  const send = useSend();
  const { flash } = useFlash();
  const pathname = usePathname();
  const [pending, ask] = useState<Action | null>(null);
  return (
    <>
      <title>{`${model.title} - FlowBed`}</title>
      <header>
        <strong>FlowBed</strong>
        {nav.map((n) => <Link key={n.href} href={n.href} prefetch={false}>{n.label}</Link>)}
        {user && (
          <form method="post" action="/logout" onSubmit={(e) => { e.preventDefault(); send('/logout', new URLSearchParams()); }}>
            <span>{user.name}</span><button type="submit">Log out</button>
          </form>
        )}
      </header>
      <main>
        <h1>{model.title}</h1>
        {flash && flash.path === pathname && (
          <p className={flash.ok ? 'msg' : 'msg error'} role={flash.ok ? 'status' : 'alert'}>{flash.text}</p>
        )}
        {/* The key remounts a block when its data changes, so form defaults stay current. */}
        {model.blocks.map((b, i) => <Piece key={pathname + i + JSON.stringify(b)} b={b} no={i + 1} send={send} ask={ask} />)}
      </main>
      {pending && (
        <div className="modal" role="dialog" aria-modal="true" aria-label={`${pending.label}?`}>
          <div>
            <p>{pending.label}?</p>
            <button type="button" onClick={() => { const a = pending; ask(null); send(a.url, new URLSearchParams()); }}>Confirm</button>
            <button type="button" onClick={() => ask(null)}>Back</button>
          </div>
        </div>
      )}
    </>
  );
}
