import type { Metadata, Viewport } from 'next';

export const viewport: Viewport = { viewportFit: 'cover' };

export const metadata: Metadata = {
  title: 'Solitaire Associations',
  description: 'A calm word-matching solitaire game.',
  manifest: '/manifest.webmanifest',
  icons: { icon: [{ url: '/icon.svg', type: 'image/svg+xml' }, { url: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { url: '/icon-512.png', sizes: '512x512', type: 'image/png' }], apple: '/apple-touch-icon.png' },
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'Solitaire' },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="stylesheet" href="/game.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}
