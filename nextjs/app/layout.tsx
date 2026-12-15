import fs from 'node:fs';
import path from 'node:path';
import { FlashProvider } from '@/components/Flash';
import { SPEC } from '@/lib/bugs';

export default function Layout({ children }: { children: React.ReactNode }) {
  const css = fs.readFileSync(path.join(SPEC, 'style.css'), 'utf8');
  return (
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="data:," />
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <FlashProvider>{children}</FlashProvider>
      </body>
    </html>
  );
}
