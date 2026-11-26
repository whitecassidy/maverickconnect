import type { Metadata, Viewport } from 'next'

export const metadata: Metadata = {
  title: 'Maverick Connect IQ — live leaderboard',
  description: 'Projector-ready live scores and coordinator scoring for Maverick Connect IQ.'
}

export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4f2ec' },
    { media: '(prefers-color-scheme: dark)', color: '#171d1a' },
  ],
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  )
}
