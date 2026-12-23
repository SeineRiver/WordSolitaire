import type { Metadata, Viewport } from 'next';

export const viewport: Viewport = { viewportFit: 'cover' };

export const metadata: Metadata = {
  title: 'Solitaire Associations',
  description: 'A calm word-matching solitaire game.',
  manifest: '/manifest.webmanifest',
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
