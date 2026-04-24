import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Autopilot',
  description: 'Autonomous prediction market trading engine',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-black min-h-screen text-white antialiased">
        <nav className="sticky top-0 z-40 border-b border-[#1a1a1a] bg-black/90 backdrop-blur-md px-6 py-0 flex items-center h-12">
          <div className="flex items-center gap-1.5 mr-8">
            <span className="h-5 w-5 rounded bg-[#00d26a] flex items-center justify-center">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <path d="M2 7L5 3L8 7" stroke="black" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </span>
            <span className="text-sm font-semibold tracking-tight text-white">Autopilot</span>
          </div>
          <div className="flex items-center gap-1">
            <a href="/" className="px-3 py-1.5 text-sm text-zinc-400 hover:text-white hover:bg-white/5 rounded-md transition-colors">
              Campaigns
            </a>
            <a href="/scanner" className="px-3 py-1.5 text-sm text-zinc-400 hover:text-white hover:bg-white/5 rounded-md transition-colors">
              Scanner
            </a>
          </div>
        </nav>
        <main className="px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
