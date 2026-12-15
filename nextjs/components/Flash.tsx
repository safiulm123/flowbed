'use client';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';

type Flash = { text: string; ok: boolean; path: string } | null;
const Context = createContext<{ flash: Flash; setFlash: (f: Flash) => void }>({ flash: null, setFlash: () => {} });
export const useFlash = () => useContext(Context);

export function FlashProvider({ children }: { children: React.ReactNode }) {
  const [flash, setFlash] = useState<Flash>(null);
  const pathname = usePathname();
  // A message belongs to the page it was produced for.
  useEffect(() => setFlash((f) => (f && f.path !== pathname ? null : f)), [pathname]);
  useEffect(() => document.body.setAttribute('data-ready', 'true'), []);
  return <Context.Provider value={{ flash, setFlash }}>{children}</Context.Provider>;
}
